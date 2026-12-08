/* ═══════════════════════════════════════════
   Public client config → GET /api/config

   The site has no build step, so a "public env var" can't be baked into the
   HTML. main.js fetches it from here instead. Only values that are safe for
   anyone to see belong in this response.

     PUBLIC_TURNSTILE_SITE_KEY  Cloudflare Turnstile site key. Public by
                                design: it identifies the widget, it does not
                                authorise anything. The secret stays in
                                TURNSTILE_SECRET_KEY and never leaves the server.
   ═══════════════════════════════════════════ */

export function GET() {
  return new Response(
    JSON.stringify({ turnstileSiteKey: process.env.PUBLIC_TURNSTILE_SITE_KEY || null }),
    {
      headers: {
        'Content-Type': 'application/json',
        /* Browsers re-check every 5 minutes; Vercel's edge caches for an
           hour. A changed key reaches visitors within the hour. */
        'Cache-Control': 'public, max-age=300, s-maxage=3600'
      }
    }
  );
}
