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
  /* Each form's hidden rendered_at records when it rendered; submissions
     send `elapsed` = now − rendered_at (both on this device's clock). The
     handler treats a missing or under-3-second value as a bot. */
  var LOADED_AT = Date.now();
  [].forEach.call(document.querySelectorAll('input[name="rendered_at"]'), function (i) {
    i.value = String(LOADED_AT);
  });
  var EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  /* ── Cloudflare Turnstile ─────────────────────────────
     The site key comes from /api/config (no build step to inject it). With
     no key configured nothing loads and forms work as before. Widgets use
     interaction-only appearance: invisible unless Cloudflare needs a click. */
  var ts = { ready: false, ids: [] };
  var tsToken = function (form) {
    if (!ts.ready || form._tsId == null) return '';
    return window.turnstile.getResponse(form._tsId) || '';
  };
  /* A token can take a moment after page load; wait for it (up to ~8s)
     rather than failing a fast but genuine submission. */
  var waitForToken = function (form) {
    return new Promise(function (resolve) {
      if (!ts.ready) return resolve('');
      var tries = 0;
      (function poll() {
        var t = tsToken(form);
        if (t || ++tries > 40) return resolve(t);
        setTimeout(poll, 200);
      })();
    });
  };
  var tsReset = function (form) {
    if (ts.ready && form._tsId != null) {
      try { window.turnstile.reset(form._tsId); } catch (e) { /* widget gone */ }
    }
  };
  fetch('/api/config').then(function (r) { return r.ok ? r.json() : {}; }).then(function (cfg) {
    if (!cfg || !cfg.turnstileSiteKey) return;
    window.__tsOnload = function () {
      [].forEach.call(document.querySelectorAll('[data-turnstile]'), function (el) {
        var form = el.closest('form');
        if (!form) return;
        form._tsId = window.turnstile.render(el, {
          sitekey: cfg.turnstileSiteKey,
          appearance: 'interaction-only',
          action: form.classList.contains('signup__form') ? 'newsletter' : 'booking',
          'before-interactive-callback': function () { el.classList.add('is-shown'); },
          'after-interactive-callback': function () { el.classList.remove('is-shown'); }
        });
      });
      ts.ready = true;
    };
    var s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__tsOnload';
    s.async = true; s.defer = true;
    document.head.appendChild(s);
  }).catch(function () { /* no config → no widget; the server decides */ });

  var collect = function (form) {
    var out = {};
    new FormData(form).forEach(function (v, k) { out[k] = v; });
    out.page = window.location.pathname;
    out.elapsed = Date.now() - (Number(out.rendered_at) || LOADED_AT);
    delete out.rendered_at;
    /* Turnstile's own hidden input; sent under a clearer name below. */
    delete out['cf-turnstile-response'];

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
      if (r.ok) return r;
      /* Show the handler's own message when it gives one (bad email,
         failed verification…); otherwise the caller's generic text. */
      return r.json().catch(function () { return {}; }).then(function (j) {
        var err = new Error('HTTP ' + r.status);
        err.userMessage = j && j.message;
        throw err;
      });
    });
  };
  var GENERIC_ERR = 'Something went wrong. Please email kentaxell@gmail.com.';

  /* Attach the Turnstile token (waiting briefly if it isn't ready), send,
     then reset the widget: tokens are single-use, success or not. */
  var submitLead = function (form, data) {
    return waitForToken(form).then(function (token) {
      if (token) data.turnstileToken = token;
      var p = send(data);
      p.then(function () { tsReset(form); }, function () { tsReset(form); });
      return p;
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
    submitLead(form, data).then(function () {
      lock(false);
      input.value = '';
      say.clear();
      if (!confirmed('You are <strong>on the list</strong>',
          'Thank you for subscribing. The next behind-the-scenes note from Kent will land in your inbox.')) {
        say('Thank you — you are on the list.', true);
      }
    }, function (err) {
      lock(false);
      say((err && err.userMessage) || GENERIC_ERR, false);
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

    submitLead(form, data).then(function () {
      lock(false);
      form.reset();
      say.clear();
      if (!confirmed('Enquiry <strong>received</strong>',
          'Thank you, ' + first + '. Kent will reply personally within one business day. Keep an eye on your inbox, and your spam folder just in case.')) {
        say('Enquiry received — Kent will reply within one business day.', true);
      }
    }, function (err) {
      lock(false);
      say((err && err.userMessage) || GENERIC_ERR, false);
    });
  });

  /* ── phone: compact country display ─────────────────────────
     Options read "Philippines (+63)" so type-to-select works by country
     name; collapsed, .cc__show shows "PH +63" instead (see styles.css). */
  var cc = document.getElementById('bPhoneCC');
  var ccShow = document.getElementById('bPhoneCCShow');
  if (cc && ccShow) {
    var syncCC = function () {
      var o = cc.options[cc.selectedIndex];
      if (!o) return;
      ccShow.innerHTML = '';
      var b = document.createElement('b');
      b.textContent = o.getAttribute('data-iso') || '';
      ccShow.appendChild(b);
      ccShow.appendChild(document.createTextNode(' ' + o.value));
    };
    cc.addEventListener('change', syncCC);
    cc.addEventListener('input', syncCC);
    /* 'reset' fires before the form resets, so sync on the next tick. */
    if (cc.form) cc.form.addEventListener('reset', function () { setTimeout(syncCC, 0); });
    syncCC();
  }

  /* ── event date: branded calendar ───────────────────────────
     The native <input type="date"> stays the source of truth: typing works,
     phones keep their own picker, and the value is the usual YYYY-MM-DD.
     On desktop browsers that expose the WebKit picker icon (Chrome, Edge,
     Safari) that icon is replaced by a button opening the calendar below,
     styled to the site. Firefox and touch devices keep the native picker,
     which styles.css darkens with color-scheme. */
  var dateIn = document.getElementById('bDate');
  if (dateIn) (function () {
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    var iso = function (d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
    var parse = function (s) {
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
      return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
    };
    var addDays = function (d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); };
    var addMonths = function (d, n) {
      /* Clamp the day so 31 Jan + 1 month is 28/29 Feb, not 3 Mar. */
      var last = new Date(d.getFullYear(), d.getMonth() + n + 1, 0).getDate();
      return new Date(d.getFullYear(), d.getMonth() + n, Math.min(d.getDate(), last));
    };
    var sameDay = function (a, b) { return a && b && a.getTime() === b.getTime(); };

    var today = new Date(); today.setHours(0, 0, 0, 0);
    dateIn.min = iso(today);                 // no events in the past

    /* Dim "mm/dd/yyyy" like the other fields' placeholders until filled. */
    var syncEmpty = function () { dateIn.classList.toggle('is-empty', !dateIn.value); };
    dateIn.addEventListener('input', syncEmpty);
    dateIn.addEventListener('change', syncEmpty);
    if (dateIn.form) dateIn.form.addEventListener('reset', function () { setTimeout(syncEmpty, 0); });
    syncEmpty();

    var desktop = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    var webkit = window.CSS && CSS.supports && CSS.supports('selector(::-webkit-calendar-picker-indicator)');
    if (!desktop || !webkit) return;

    var CAL = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>';
    var CHEV = function (d) { return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + d + '"/></svg>'; };
    var DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
    var DAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
                  'August', 'September', 'October', 'November', 'December'];

    var wrap = document.createElement('span');
    wrap.className = 'datewrap has-cal';
    dateIn.parentNode.insertBefore(wrap, dateIn);
    wrap.appendChild(dateIn);

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'datebtn';
    btn.setAttribute('aria-label', 'Choose event date from calendar');
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.setAttribute('aria-expanded', 'false');
    btn.innerHTML = CAL;
    wrap.appendChild(btn);

    var pop = document.createElement('div');
    pop.className = 'cal';
    pop.hidden = true;
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Choose event date');
    pop.innerHTML =
      '<div class="cal__head">' +
        '<button type="button" class="cal__nav" data-step="-1" aria-label="Previous month">' + CHEV('M15 18l-6-6 6-6') + '</button>' +
        '<p class="cal__title" aria-live="polite"></p>' +
        '<button type="button" class="cal__nav" data-step="1" aria-label="Next month">' + CHEV('M9 18l6-6-6-6') + '</button>' +
      '</div>' +
      '<table class="cal__grid" role="grid"><thead><tr>' +
        DAYS.map(function (d, i) { return '<th scope="col" abbr="' + DAYS_LONG[i] + '">' + d + '</th>'; }).join('') +
      '</tr></thead><tbody></tbody></table>' +
      '<div class="cal__foot">' +
        '<button type="button" class="cal__link" data-act="clear">Clear</button>' +
        '<button type="button" class="cal__link" data-act="today">Today</button>' +
      '</div>';
    wrap.appendChild(pop);

    var title = pop.querySelector('.cal__title');
    var body = pop.querySelector('tbody');
    var prev = pop.querySelector('[data-step="-1"]');
    var view, focusDate;                     // first of shown month; roving-focus day

    var render = function () {
      var sel = parse(dateIn.value);
      title.textContent = MONTHS[view.getMonth()] + ' ' + view.getFullYear();
      prev.disabled = view.getFullYear() === today.getFullYear() && view.getMonth() <= today.getMonth();

      var start = addDays(view, -view.getDay());
      var html = '';
      for (var r = 0; r < 6; r++) {          // always 6 rows: height never jumps
        html += '<tr>';
        for (var c = 0; c < 7; c++) {
          var d = addDays(start, r * 7 + c);
          var cls = 'cal__day';
          if (d.getMonth() !== view.getMonth()) cls += ' is-out';
          if (sameDay(d, today)) cls += ' is-today';
          if (sameDay(d, sel)) cls += ' is-sel';
          html += '<td><button type="button" class="' + cls + '" data-date="' + iso(d) + '"' +
            ' tabindex="' + (sameDay(d, focusDate) ? '0' : '-1') + '"' +
            ' aria-label="' + DAYS_LONG[d.getDay()] + ', ' + MONTHS[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear() + '"' +
            (sameDay(d, sel) ? ' aria-pressed="true"' : '') +
            (sameDay(d, today) ? ' aria-current="date"' : '') +
            (d < today ? ' disabled' : '') + '>' + d.getDate() + '</button></td>';
        }
        html += '</tr>';
      }
      body.innerHTML = html;
    };

    var focusDay = function () {
      var b = body.querySelector('[data-date="' + iso(focusDate) + '"]');
      if (b) b.focus();
    };

    var moveTo = function (d) {
      if (d < today) d = today;
      focusDate = d;
      if (d.getMonth() !== view.getMonth() || d.getFullYear() !== view.getFullYear()) {
        view = new Date(d.getFullYear(), d.getMonth(), 1);
      }
      render();
      focusDay();
    };

    var onDocDown = function (e) { if (!wrap.contains(e.target)) close(false); };

    var open = function () {
      var sel = parse(dateIn.value);
      focusDate = sel && sel >= today ? sel : today;
      view = new Date(focusDate.getFullYear(), focusDate.getMonth(), 1);
      render();
      pop.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      document.addEventListener('pointerdown', onDocDown, true);
      focusDay();
    };

    var close = function (refocus) {
      if (pop.hidden) return;
      pop.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
      document.removeEventListener('pointerdown', onDocDown, true);
      if (refocus) btn.focus();
    };

    var setValue = function (v) {
      dateIn.value = v;
      /* Let anything listening (and syncEmpty) see it as a user change. */
      dateIn.dispatchEvent(new Event('input', { bubbles: true }));
      dateIn.dispatchEvent(new Event('change', { bubbles: true }));
    };

    btn.addEventListener('click', function () { if (pop.hidden) open(); else close(true); });

    pop.addEventListener('click', function (e) {
      var t = e.target.closest('button');
      if (!t || t.disabled) return;
      if (t.hasAttribute('data-step')) {
        view = new Date(view.getFullYear(), view.getMonth() + Number(t.getAttribute('data-step')), 1);
        var d = addMonths(focusDate, Number(t.getAttribute('data-step')));
        focusDate = d < today ? today : d;
        render();                            // focus stays on the arrow
      } else if (t.hasAttribute('data-date')) {
        setValue(t.getAttribute('data-date'));
        close(true);
      } else if (t.getAttribute('data-act') === 'today') {
        setValue(iso(today));
        close(true);
      } else if (t.getAttribute('data-act') === 'clear') {
        setValue('');
        close(true);
      }
    });

    pop.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); return; }
      if (!e.target.hasAttribute('data-date')) return;
      var d = focusDate, step = null;
      switch (e.key) {
        case 'ArrowLeft':  step = addDays(d, -1); break;
        case 'ArrowRight': step = addDays(d, 1); break;
        case 'ArrowUp':    step = addDays(d, -7); break;
        case 'ArrowDown':  step = addDays(d, 7); break;
        case 'Home':       step = addDays(d, -d.getDay()); break;
        case 'End':        step = addDays(d, 6 - d.getDay()); break;
        case 'PageUp':     step = addMonths(d, e.shiftKey ? -12 : -1); break;
        case 'PageDown':   step = addMonths(d, e.shiftKey ? 12 : 1); break;
      }
      if (step) { e.preventDefault(); moveTo(step); }
    });

    /* Tabbing out of the calendar closes it. */
    pop.addEventListener('focusout', function (e) {
      if (e.relatedTarget && !wrap.contains(e.relatedTarget)) close(false);
    });
  })();

  /* ── gallery lightbox ───────────────────────────────────────
     The gallery links point at the image files, so without JS (or without
     <dialog>) a click still opens the photo. With them, it opens here:
     arrows / ← → keys / swipe to move, Esc / ✕ / backdrop click to close. */
  var lb = document.getElementById('lightbox');
  var shots = [].slice.call(document.querySelectorAll('.grid6__open'));
  if (lb && shots.length && typeof lb.showModal === 'function') (function () {
    var cap = lb.querySelector('.lightbox__cap');
    /* Created here rather than in the HTML so the page never carries an
       <img> without a src. */
    var img = document.createElement('img');
    img.className = 'lightbox__img';
    img.alt = '';
    cap.parentNode.insertBefore(img, cap);
    var count = lb.querySelector('.lightbox__count');
    var idx = 0;

    var show = function (i) {
      idx = (i + shots.length) % shots.length;       // wraps both ways
      var thumb = shots[idx].querySelector('img');
      img.classList.remove('is-in');
      img.src = shots[idx].getAttribute('href');
      img.alt = thumb ? thumb.alt : '';
      cap.textContent = thumb ? thumb.alt : '';
      count.textContent = (idx + 1) + ' / ' + shots.length;
      void img.offsetWidth;                          // restart the fade-in
      img.classList.add('is-in');
      /* Warm the neighbours so stepping through feels instant. */
      [idx + 1, idx - 1].forEach(function (j) {
        new Image().src = shots[(j + shots.length) % shots.length].getAttribute('href');
      });
    };

    shots.forEach(function (a, i) {
      a.addEventListener('click', function (e) {
        e.preventDefault();
        show(i);
        lb.showModal();
      });
    });

    lb.querySelector('.lightbox__nav--prev').addEventListener('click', function () { show(idx - 1); });
    lb.querySelector('.lightbox__nav--next').addEventListener('click', function () { show(idx + 1); });
    /* Every way out (✕, backdrop, Esc) goes through here, then focus returns
       to the photo last shown so keyboard users land where they left off.
       Deferred a tick: the browser restores focus to the opener as part of
       close(), and the page is inert until the dialog has closed. */
    var closeLb = function () {
      if (!lb.open) return;
      lb.close();
      img.removeAttribute('src');
      var a = shots[idx];
      setTimeout(function () { if (a) a.focus({ preventScroll: true }); }, 0);
    };
    lb.addEventListener('cancel', function (e) { e.preventDefault(); closeLb(); });   // Esc
    lb.querySelector('.lightbox__close').addEventListener('click', closeLb);

    lb.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowLeft') { e.preventDefault(); show(idx - 1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); show(idx + 1); }
    });

    /* A click on the dark area (the <dialog> itself or the figure around the
       photo, not the photo or a button) closes it. */
    lb.addEventListener('click', function (e) {
      if (e.target === lb || e.target.classList.contains('lightbox__fig')) closeLb();
    });

    /* Swipe: a mostly-horizontal drag of 45px or more on the photo. */
    var sx = null, sy = 0;
    img.addEventListener('pointerdown', function (e) { sx = e.clientX; sy = e.clientY; });
    img.addEventListener('pointerup', function (e) {
      if (sx === null) return;
      var dx = e.clientX - sx, dy = e.clientY - sy;
      sx = null;
      if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.5) show(idx + (dx < 0 ? 1 : -1));
    });
    img.addEventListener('pointercancel', function () { sx = null; });
  })();

  /* ── footer year ─────────────────────────── */
  var yr = document.getElementById('yr');
  if (yr) yr.textContent = new Date().getFullYear();

})();
