/* ═══════════════════════════════════════════
   Lead intake → GoHighLevel (LeadConnector API v2)

   Vercel Function, served at /api/lead. Both site forms POST JSON here.
   The token never reaches the browser.

   Environment variables (set in Vercel → Project → Settings → Environment
   Variables, or in a local .env for `vercel dev`). Configure either route,
   or both:

   Webhook route — a GHL workflow with an Inbound Webhook trigger receives
   every submission and creates the contact itself:
     GHL_WEBHOOK_URL  The trigger URL. Keep it out of the repo: anyone who has
                      it can post fake leads.

   API route — the contact is upserted directly, no workflow needed:
     GHL_TOKEN        Private Integration token, scopes: contacts.write,
                      contacts.readonly
     GHL_LOCATION_ID  Sub-account (location) ID

   With both set, the contact is upserted first and the webhook then gets a
   copy (including contactId); a webhook failure is only logged. With only the
   webhook set, a webhook failure fails the request so the visitor is told.

   Spam protection (see "SPAM BLOCKLIST" below, and api/config.mjs):
     TURNSTILE_SECRET_KEY        Cloudflare Turnstile secret. When set, every
                                 submission must carry a valid token.
     PUBLIC_TURNSTILE_SITE_KEY   The matching site key (public by design);
                                 read by api/config.mjs for the browser.

   Order of checks: rate limit + bot checks (silent 200, not forwarded) →
   validation (clear 400) → Turnstile (403) → forward to GHL. The payload
   sent to GHL is unchanged.
   ═══════════════════════════════════════════ */

const GHL_API = 'https://services.leadconnectorhq.com';
const GHL_VERSION = '2021-07-28';

/* Custom fields to create in GHL → Settings → Custom Fields.
   Keys must match exactly; types are what the dashboard should be set to. */
const CUSTOM_FIELDS = [
  ['event_date', 'date'],       // Date
  ['event_type', 'type'],       // Dropdown — options must match the <select>
  ['event_details', 'message']  // Multi-line text
];

const MAX_LEN = 5000;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });

/* GHL rejects anything that is not E.164, and SMS steps then fail silently.
   Bare 10-digit input is assumed US/Canada — adjust if that stops being true. */
const toE164 = (raw) => {
  if (!raw) return undefined;
  const digits = String(raw).replace(/[^\d+]/g, '');
  if (digits.startsWith('+')) return digits.length > 7 ? digits : undefined;
  const d = digits.replace(/\D/g, '');
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d.startsWith('1')) return `+${d}`;
  return d.length > 7 ? `+${d}` : undefined;
};

const clean = (v) =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, MAX_LEN) : undefined;

const splitName = (full) => {
  const parts = (full || '').trim().split(/\s+/).filter(Boolean);
  return { firstName: parts.shift(), lastName: parts.join(' ') || undefined };
};

/* ═══════════════════════════════════════════════════════════════════════
   SPAM BLOCKLIST — edit freely. A match is dropped silently (the sender
   sees the normal success message; nothing reaches GHL).
   ═══════════════════════════════════════════════════════════════════════ */
const BLOCKLIST = {
  /* Tested against the part of the email after "@". */
  emailDomains: [/^team\./i],
  /* Digits only; matches if the submitted phone CONTAINS any of these. */
  phoneDigits: ['5182018296'],
  /* Case-insensitive; matched anywhere in the event details. Note that
     "funding" on its own is broad: it also catches an honest enquiry that
     mentions funding (e.g. a charity gala). Remove it if that happens. */
  phrases: [
    'business funding',
    'funding',
    'working capital',
    'line of credit',
    'merchant cash advance',
    'sba loan'
  ]
};

/* Field length caps (mirrored as maxlength in index.html). Over the cap is
   a clear 400 error, not a silent drop — a real person can fix it. */
const LIMITS = {
  name: 100, email: 254, phone: 24, date: 10,
  type: 100, message: 3000, page: 200, source: 60
};

const MIN_FILL_MS = 3000;                 // form rendered → submitted
const RATE_LIMIT = { max: 5, windowMs: 10 * 60 * 1000 };   // per IP
const TURNSTILE_VERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

const HAS_URL = /(https?:\/\/|www\.)\S/i;
const ALL_URLS = /(https?:\/\/|www\.)\S+/gi;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/* The visitor's IP as Vercel reports it. Used for rate limiting and sent
   to Turnstile; never logged. */
const clientIp = (req) =>
  (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() ||
  req.headers.get('x-real-ip') || '';

/* ── Rate limit (best effort) ─────────────────────────────────────────────
   In-memory, so it only sees requests handled by the same warm function
   instance: it resets on cold starts and is not shared between instances.
   It stops one client hammering the form, not a distributed flood — for
   that, add a Vercel Firewall rate-limit rule on /api/lead.            */
const hits = new Map();
const rateLimited = (ip) => {
  if (!ip) return false;
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < RATE_LIMIT.windowMs);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) {                 // keep memory bounded
    for (const [k, v] of hits) if (now - v[v.length - 1] > RATE_LIMIT.windowMs) hits.delete(k);
  }
  return recent.length > RATE_LIMIT.max;
};

/* ── Silent bot checks ────────────────────────────────────────────────────
   Each returns a reason, or null. A flagged request gets the same 200 a
   real one does, so a bot never learns which check caught it; the reason
   is logged (Vercel → Logs, search "lead: dropped").                    */
const botReason = (req, d) => {
  /* Honeypot. `company` is the previous field name, still checked in case
     a visitor has an old copy of the page open. */
  if (clean(d.company_website) || clean(d.company)) return 'honeypot';

  /* Browsers always send Origin on a fetch POST, and it is this site. A
     missing or foreign Origin means a script posting directly. Comparing to
     Host (not a fixed domain) keeps preview deploys and localhost working. */
  const origin = req.headers.get('origin');
  let originHost = null;
  try { originHost = origin && new URL(origin).host; } catch { /* bad header */ }
  if (!originHost || originHost !== req.headers.get('host')) return 'origin';

  /* Fill time. main.js records when the form rendered (hidden rendered_at)
     and sends `elapsed` = submit − render, both on the visitor's clock, so
     a wrong clock on their device can't skew it. Missing = the script
     never ran (a direct POST). */
  const elapsed = Number(d.elapsed);
  if (!Number.isFinite(elapsed)) return 'no-js';
  if (elapsed < MIN_FILL_MS) return 'too-fast';

  /* Link spam. A real name never contains a URL or markup; a real enquiry
     rarely carries more than a couple of links. */
  const name = clean(d.name) || '';
  if (HAS_URL.test(name) || /[<>]/.test(name)) return 'name';
  if (((clean(d.message) || '').match(ALL_URLS) || []).length > 2) return 'links';

  /* Blocklist. */
  const domain = String(d.email || '').split('@')[1] || '';
  if (BLOCKLIST.emailDomains.some((re) => re.test(domain.trim()))) return 'blocked-email-domain';
  const phone = String(d.phone || '').replace(/\D/g, '');
  if (phone && BLOCKLIST.phoneDigits.some((p) => phone.includes(p))) return 'blocked-phone';
  const details = String(d.message || '').toLowerCase();
  if (BLOCKLIST.phrases.some((p) => details.includes(p.toLowerCase()))) return 'blocked-phrase';

  return null;
};

/* ── Validation a real person can fix: returns a message, or null ──────── */
const invalid = (d, isNewsletter) => {
  for (const [field, max] of Object.entries(LIMITS)) {
    const v = d[field];
    if (v != null && String(v).length > max) return `That ${field === 'message' ? 'message' : field} is too long.`;
  }
  const email = clean(d.email);
  if (!email || !EMAIL_RE.test(email)) return 'Please enter a valid email address.';
  if (!isNewsletter && !clean(d.name)) return 'Please add your name.';
  if (clean(d.date) && !/^\d{4}-\d{2}-\d{2}$/.test(clean(d.date))) return 'Please choose a valid event date.';
  return null;
};

/* ── Cloudflare Turnstile ─────────────────────────────────────────────────
   Returns true / false. Fails closed: if Cloudflare can't be reached the
   submission is refused (the visitor is asked to try again), rather than
   letting everything through during an outage. */
const turnstileOk = async (secret, token, ip) => {
  if (!token || typeof token !== 'string' || token.length > 2048) return false;
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (ip) body.append('remoteip', ip);
    const r = await fetch(TURNSTILE_VERIFY, { method: 'POST', body });
    const out = await r.json();
    if (!out.success) console.warn('lead: turnstile rejected', (out['error-codes'] || []).join(','));
    return out.success === true;
  } catch (err) {
    console.error('lead: turnstile unreachable', err && err.message);
    return false;
  }
};

/* Web-standard handler: Vercel routes POST /api/lead here; any other method
   gets an automatic 405. */
export async function POST(req) {
  const { GHL_TOKEN, GHL_LOCATION_ID, GHL_WEBHOOK_URL, TURNSTILE_SECRET_KEY } = process.env;
  const useApi = Boolean(GHL_TOKEN && GHL_LOCATION_ID);
  if (!useApi && !GHL_WEBHOOK_URL) {
    console.error('lead: set GHL_WEBHOOK_URL, or GHL_TOKEN and GHL_LOCATION_ID');
    return json({ error: 'not configured' }, 500);
  }

  let d;
  try {
    d = await req.json();
  } catch {
    return json({ error: 'invalid json' }, 400);
  }

  if (!d || typeof d !== 'object') return json({ error: 'invalid json' }, 400);

  const isNewsletter = d.source === 'Website — newsletter';
  const ip = clientIp(req);

  /* 1. Silent drops: looks like a bot → fake success, nothing forwarded.
        Logged with the reason and form type only — no personal data. */
  const bot = rateLimited(ip) ? 'rate-limit' : botReason(req, d);
  if (bot) {
    console.warn('lead: dropped', bot, isNewsletter ? 'newsletter' : 'booking');
    return json({ ok: true });
  }

  /* 2. Mistakes a real person can fix → a clear error message. */
  const problem = invalid(d, isNewsletter);
  if (problem) return json({ error: 'invalid', message: problem }, 400);

  /* 3. Turnstile. Only enforced once TURNSTILE_SECRET_KEY is set, so
        deploying this before the keys exist doesn't break the forms; set
        the secret and PUBLIC_TURNSTILE_SITE_KEY together. */
  if (TURNSTILE_SECRET_KEY) {
    if (!(await turnstileOk(TURNSTILE_SECRET_KEY, d.turnstileToken, ip))) {
      console.warn('lead: rejected turnstile', isNewsletter ? 'newsletter' : 'booking');
      return json({
        error: 'verification',
        message: 'We could not verify this submission. Please wait a moment and try again, or refresh the page.'
      }, 403);
    }
  } else {
    console.warn('lead: TURNSTILE_SECRET_KEY not set — Turnstile check skipped');
  }

  const email = clean(d.email);
  const { firstName, lastName } = splitName(clean(d.name));

  /* ── Marketing consent ────────────────────────────────────────────────
     A booking enquiry is NOT consent to marketing. The only two things that
     grant it are:
       1. submitting the newsletter form, whose sole purpose is marketing, or
       2. ticking the separate optional box on the booking form.
     Anything else gets the enquiry tags alone and must not be marketed to.
     Never infer consent from the presence of an email address.            */
  const marketingConsent = isNewsletter || d.marketingConsent === 'yes';

  const customFields = CUSTOM_FIELDS
    .map(([key, from]) => ({ key, field_value: clean(d[from]) }))
    .filter((f) => f.field_value);

  const tags = isNewsletter
    ? ['newsletter', 'website']
    : ['booking-enquiry', 'website'];

  /* Tag rather than a custom field so no dashboard setup is needed — an
     undefined custom-field key makes the whole upsert fail. Use this tag as
     the segment your marketing sends to; never send to 'website'. */
  if (marketingConsent) tags.push('marketing-consent');

  const payload = {
    locationId: GHL_LOCATION_ID,
    email,
    firstName,
    lastName,
    phone: toE164(clean(d.phone)),
    source: clean(d.source) || 'Website',
    tags,
    customFields
  };

  let contactId;
  if (useApi) {
    const res = await fetch(`${GHL_API}/contacts/upsert`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${GHL_TOKEN}`,
        Version: GHL_VERSION,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify(payload)
    });

    if (!res.ok) {
      /* Log the body — GHL returns the offending field name, which is the
         only way to tell a bad custom-field key from a bad token. */
      console.error('lead: GHL upsert failed', res.status, await res.text());
      return json({ error: 'upstream' }, 502);
    }

    const contact = await res.json().catch(() => ({}));
    contactId = contact?.contact?.id;
  }

  if (GHL_WEBHOOK_URL) {
    const now = new Date().toISOString();
    /* Flat, already-cleaned fields so the workflow can map each one directly
       in its Create/Update Contact step. */
    const hook = {
      email,
      firstName,
      lastName,
      fullName: clean(d.name),
      phone: payload.phone,
      source: payload.source,
      formType: isNewsletter ? 'newsletter' : 'booking',
      tags: tags.join(','),
      eventDate: clean(d.date),
      eventType: clean(d.type),
      eventDetails: clean(d.message),
      page: clean(d.page),
      contactId,
      /* Consent evidence: you must be able to show WHAT was consented to
         and WHEN. Persist these fields wherever the webhook lands. */
      marketingConsent,
      consentRecordedAt: now,
      receivedAt: now
    };

    let ok = false;
    try {
      const r = await fetch(GHL_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(hook)
      });
      ok = r.ok;
      if (!ok) console.error('lead: webhook failed', r.status, await r.text());
    } catch (err) {
      console.error('lead: webhook failed', err);
    }

    /* Webhook-only: it is the sole record of the lead, so a failure must
       reach the visitor. With the API route the contact already exists. */
    if (!ok && !useApi) return json({ error: 'upstream' }, 502);
  }

  return json({ ok: true });
}
