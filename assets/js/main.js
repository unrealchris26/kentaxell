/* ═══════════════════════════════════════════
   Kent Axell — site behaviour
   ═══════════════════════════════════════════ */
(function () {
  'use strict';

  var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;


  /* ── hero background loop ────────────────── */
  /* The file (~5.3MB) is attached here rather than sitting in the markup as a
     <source>, so the two cases that should never pay for it still don't:
     a reduced-motion preference, and Save-Data / 2G. Phones DO get it — that
     is deliberate — but they get it after the poster has already painted, so
     the hero is never blank while it loads. */
  var heroVideo = document.getElementById('heroVideo');
  if (heroVideo) {
    var conn = navigator.connection || {};
    var thrifty = conn.saveData === true || /(^|-)2g$/.test(conn.effectiveType || '');

    if (!reduced && !thrifty) {
      heroVideo.src = heroVideo.dataset.src;
      heroVideo.load();
      var play = heroVideo.play();
      // Autoplay can still be refused; the poster is already correct if so.
      if (play && play.catch) play.catch(function () {});

      // Nothing to render while the hero is off screen.
      if ('IntersectionObserver' in window) {
        new IntersectionObserver(function (entries) {
          entries.forEach(function (e) {
            if (e.isIntersecting) { var p = heroVideo.play(); if (p && p.catch) p.catch(function () {}); }
            else heroVideo.pause();
          });
        }, { threshold: 0 }).observe(heroVideo);
      }
    }
  }

  /* ── sticky header state ─────────────────── */
  var header = document.getElementById('header');
  var onScroll = function () {
    header.classList.toggle('stuck', window.scrollY > 24);
  };
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });

  /* ── mobile nav ──────────────────────────── */
  var burger = document.getElementById('burger');
  var nav = document.getElementById('nav');

  var setNav = function (open) {
    nav.classList.toggle('open', open);
    burger.setAttribute('aria-expanded', String(open));
    burger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    document.body.style.overflow = open ? 'hidden' : '';
  };

  burger.addEventListener('click', function () {
    setNav(burger.getAttribute('aria-expanded') !== 'true');
  });

  nav.addEventListener('click', function (e) {
    if (e.target.closest('a')) setNav(false);
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && nav.classList.contains('open')) {
      setNav(false);
      burger.focus();
    }
  });

  /* ── scroll reveal ───────────────────────── */
  var items = document.querySelectorAll('.reveal');

  if (reduced || !('IntersectionObserver' in window)) {
    items.forEach(function (el) { el.classList.add('in'); });
  } else {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('in');
        io.unobserve(entry.target);
      });
    }, { rootMargin: '0px 0px -12% 0px', threshold: 0.08 });

    items.forEach(function (el) { io.observe(el); });
  }

  /* ── FAQ: one open at a time ─────────────── */
  var faqs = Array.prototype.slice.call(document.querySelectorAll('.faq details'));
  faqs.forEach(function (d) {
    d.addEventListener('toggle', function () {
      if (!d.open) return;
      faqs.forEach(function (other) { if (other !== d) other.open = false; });
    });
  });

  /* ── testimonial dots (mobile rail) ──────── */
  var rail = document.getElementById('quoteRail');
  var dotWrap = document.getElementById('quoteDots');

  if (rail && dotWrap) {
    var quotes = Array.prototype.slice.call(rail.children);

    quotes.forEach(function (q, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('aria-label', 'Show testimonial ' + (i + 1));
      if (i === 0) b.setAttribute('aria-current', 'true');
      b.addEventListener('click', function () {
        rail.scrollTo({ left: q.offsetLeft - rail.offsetLeft, behavior: reduced ? 'auto' : 'smooth' });
      });
      dotWrap.appendChild(b);
    });

    var dots = Array.prototype.slice.call(dotWrap.children);
    var syncing;
    rail.addEventListener('scroll', function () {
      window.cancelAnimationFrame(syncing);
      syncing = window.requestAnimationFrame(function () {
        var mid = rail.scrollLeft + rail.clientWidth / 2;
        var active = 0;
        var best = Infinity;
        quotes.forEach(function (q, i) {
          var d = Math.abs((q.offsetLeft - rail.offsetLeft) + q.offsetWidth / 2 - mid);
          if (d < best) { best = d; active = i; }
        });
        dots.forEach(function (b, i) {
          if (i === active) b.setAttribute('aria-current', 'true');
          else b.removeAttribute('aria-current');
        });
      });
    }, { passive: true });
  }

  /* ── forms ────────────────────────────────────────
     Both POST JSON to the serverless handler, which talks to GoHighLevel.
     See api/lead.mjs (a Vercel Function). Change ENDPOINT if you host elsewhere. */
  var ENDPOINT = '/api/lead';
  /* Sent with every submission as `elapsed`. The handler treats a missing or
     implausibly small value as a bot (see botReason in api/lead.mjs). */
  var LOADED_AT = Date.now();
  var EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  var collect = function (form) {
    var out = {};
    new FormData(form).forEach(function (v, k) { out[k] = v; });
    out.page = window.location.pathname;
    out.elapsed = Date.now() - LOADED_AT;

    /* The phone field is a country-code <select> plus a national number.
       Join them into one E.164 value, because that is what the handler and
       GoHighLevel expect — GHL rejects anything else and SMS then fails
       silently. If someone types a full international number starting with
       '+', trust that instead: their country may not be in the list. */
    if ('phoneNumber' in out || 'phoneCountry' in out) {
      var raw = String(out.phoneNumber || '').trim();
      if (raw.charAt(0) === '+') {
        out.phone = raw.replace(/[^\d+]/g, '');
      } else {
        var digits = raw.replace(/\D/g, '');
        out.phone = digits ? (out.phoneCountry || '+1') + digits : '';
      }
      delete out.phoneNumber;
      delete out.phoneCountry;
    }
    return out;
  };

  var send = function (payload) {
    return fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r;
    });
  };

  /* Success confirmation as a modal. Returns false when it cannot be shown
     (no <dialog> support, or the markup is missing) so the caller can fall
     back to the inline message instead of saying nothing. */
  var dialog = document.getElementById('confirmDialog');
  var confirmed = function (titleHtml, text) {
    if (!dialog || typeof dialog.showModal !== 'function') return false;
    document.getElementById('confirmTitle').innerHTML = titleHtml;
    document.getElementById('confirmText').textContent = text;
    if (!dialog.open) dialog.showModal();
    return true;
  };
  if (dialog) {
    dialog.addEventListener('click', function (e) {
      /* data-close buttons, or a click on the backdrop (which targets the
         <dialog> itself, outside its padded content box). */
      if (e.target.closest('[data-close]')) return dialog.close();
      if (e.target === dialog) {
        var r = dialog.getBoundingClientRect();
        var inside = e.clientX >= r.left && e.clientX <= r.right &&
                     e.clientY >= r.top && e.clientY <= r.bottom;
        if (!inside) dialog.close();
      }
    });
  }

  var wireForm = function (formSel, msgId, onValid) {
    var form = document.querySelector(formSel);
    var msg = document.getElementById(msgId);
    if (!form || !msg) return;

    var busy = false;

    var say = function (text, ok) {
      msg.textContent = text;
      msg.style.color = ok ? '' : '#E7A5A5';
      msg.classList.add('show');
      if (ok) window.setTimeout(function () { msg.classList.remove('show'); }, 5000);
    };
    /* Hide the inline line, e.g. "Sending…" once the dialog takes over. */
    say.clear = function () { msg.classList.remove('show'); };

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (busy) return;

      var btn = form.querySelector('button[type="submit"]');
      var lock = function (state) {
        busy = state;
        if (btn) btn.disabled = state;
        form.setAttribute('aria-busy', state ? 'true' : 'false');
      };

      onValid(form, say, lock);
    });
  };

  /* newsletter */
  wireForm('.signup__form', 'signupMsg', function (form, say, lock) {
    var input = form.querySelector('input[type="email"]');
    if (!EMAIL.test(input.value.trim())) return say('Please enter a valid email address.', false);

    var data = collect(form);
    data.source = 'Website — newsletter';

    lock(true);
    say('Adding you…', true);

    /* Success and failure are separate handlers (not .then().catch()), so a
       problem while showing the confirmation can never be reported to the
       visitor as a failed submission when the lead was in fact received. */
    send(data).then(function () {
      lock(false);
      input.value = '';
      say.clear();
      if (!confirmed('You are <strong>on the list</strong>',
          'Thank you for subscribing. The next behind-the-scenes note from Kent will land in your inbox.')) {
        say('Thank you — you are on the list.', true);
      }
    }, function () {
      lock(false);
      say('Something went wrong. Please email kentaxell@gmail.com.', false);
    });
  });

  /* booking enquiry */
  wireForm('.book__form', 'bookMsg', function (form, say, lock) {
    var name = form.querySelector('#bName');
    var email = form.querySelector('#bEmail');

    if (!name.value.trim()) { name.focus(); return say('Please add your name.', false); }
    if (!EMAIL.test(email.value.trim())) { email.focus(); return say('Please enter a valid email address.', false); }

    var data = collect(form);
    data.source = 'Website — booking enquiry';

    lock(true);
    say('Sending…', true);

    var first = name.value.trim().split(/\s+/)[0];

    send(data).then(function () {
      lock(false);
      form.reset();
      say.clear();
      if (!confirmed('Enquiry <strong>received</strong>',
          'Thank you, ' + first + '. Kent will reply personally within one business day. Keep an eye on your inbox, and your spam folder just in case.')) {
        say('Enquiry received — Kent will reply within one business day.', true);
      }
    }, function () {
      lock(false);
      say('Something went wrong. Please email kentaxell@gmail.com.', false);
    });
  });

  /* ── footer year ─────────────────────────── */
  var yr = document.getElementById('yr');
  if (yr) yr.textContent = new Date().getFullYear();

})();
