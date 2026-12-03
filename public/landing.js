/* Mappingg landing-page behaviour. Loaded by components/landing/LandingClient.tsx
 * after three.js. Wrapped in an IIFE so re-injection never clashes with globals.
 * "Live map" points at the in-app /map route. Buyer/developer/agent accounts are
 * real (MongoDB + JWT via /api/auth/*): buyers land on /map, developers/agents on /dashboard. */
(function () {
  'use strict';

  // This script re-runs on every client-side navigation back to the landing
  // page (see LandingClient.tsx). The DOM is rebuilt each time, so we first tear
  // down the previous run's window/document listeners and the globe animation
  // loop, then re-wire everything against the fresh DOM. `on()` registers a
  // listener and its removal; `__cleanups` is drained by `__mpgCleanup`.
  if (window.__mpgCleanup) { try { window.__mpgCleanup(); } catch (e) { /* ignore */ } }
  const __cleanups = [];
  const on = (target, evt, handler, opts) => {
    target.addEventListener(evt, handler, opts);
    __cleanups.push(() => target.removeEventListener(evt, handler, opts));
  };
  window.__mpgCleanup = () => {
    __cleanups.forEach(fn => { try { fn(); } catch (e) { /* ignore */ } });
    window.__mpgCleanup = null;
  };

  const byId = id => document.getElementById(id);
  function toast(msg, icon) {
    const t = byId('toast'); if (!t) return;
    t.innerHTML = `<i class="fas ${icon || 'fa-circle-check'}"></i><span>${msg}</span>`; t.classList.add('show');
    clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.remove('show'), 3000);
  }

  /* ---------- Featured project card: inline YouTube video (display-only card) ---------- */
  // Plays muted as soon as the card scrolls into view, like the map card.
  document.querySelectorAll('.pv-yt[data-yt]').forEach(box => {
    const play = () => {
      if (box.dataset.playing) return; box.dataset.playing = '1';
      box.innerHTML = '<iframe src="https://www.youtube-nocookie.com/embed/' + encodeURIComponent(box.dataset.yt) +
        '?autoplay=1&mute=1&controls=0&disablekb=1&playsinline=1&rel=0&loop=1&playlist=' + encodeURIComponent(box.dataset.yt) +
        '" title="Project video" tabindex="-1" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe>';
    };
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver(es => { if (es.some(x => x.isIntersecting)) { io.disconnect(); play(); } }, { threshold: 0.6 });
      io.observe(box);
      __cleanups.push(() => io.disconnect());
    } else play();
  });

  /* ---------- Featured project card: one line per text row ---------- */
  // Shrinks the name, developer, location and status pills a little until each
  // fits on one line beside the logo; a row still too long wraps, so nothing is cut.
  const fitPvHead = () => document.querySelectorAll('.pv-head').forEach(head => {
    const shrink = (el, min) => {
      el.classList.remove('pv-fit-wrap'); el.style.fontSize = '';
      let size = parseFloat(getComputedStyle(el).fontSize) || 12;
      while (el.scrollWidth > el.clientWidth + 1 && size > min) { size -= 0.5; el.style.fontSize = size + 'px'; }
      if (el.scrollWidth > el.clientWidth + 1) el.classList.add('pv-fit-wrap');
    };
    head.querySelectorAll('.pv-title').forEach(el => shrink(el, 11));
    head.querySelectorAll('.pv-meta').forEach(el => shrink(el, 10));
    head.querySelectorAll('.pv-pills').forEach(el => shrink(el, 8));
  });
  fitPvHead();
  if (document.fonts && document.fonts.status !== 'loaded') document.fonts.ready.then(fitPvHead);
  let pvFitTimer;
  on(window, 'resize', () => { clearTimeout(pvFitTimer); pvFitTimer = setTimeout(fitPvHead, 150); });

  /* ---------- Nav ---------- */
  const menuBtn = byId('menuBtn'), mobileMenu = byId('mobileMenu');
  const setMenu = open => { mobileMenu.classList.toggle('is-open', open); menuBtn.setAttribute('aria-expanded', open); menuBtn.innerHTML = open ? '<i class="fas fa-times"></i>' : '<i class="fas fa-bars"></i>'; };
  if (menuBtn && mobileMenu) {
    menuBtn.addEventListener('click', e => { e.stopPropagation(); setMenu(!mobileMenu.classList.contains('is-open')); });
    mobileMenu.querySelectorAll('a').forEach(a => a.addEventListener('click', () => setMenu(false)));
    document.addEventListener('click', e => { if (!mobileMenu.contains(e.target)) setMenu(false); });
  }
  const nav = byId('nav');
  const spy = ['home', 'live-map', 'how', 'features', 'faq'].map(id => byId(id));
  const links = document.querySelectorAll('.nav-menu a, .mobile-menu > a');
  const onScroll = () => {
    if (nav) nav.classList.toggle('scrolled', scrollY > 20);
    let cur = 'home'; spy.forEach(s => { if (s && scrollY >= s.offsetTop - 220) cur = s.id; });
    links.forEach(l => l.classList.toggle('active', l.getAttribute('href') === '#' + cur));
  };
  on(window, 'scroll', onScroll, { passive: true }); onScroll();
  const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('is-visible'); io.unobserve(e.target); } }), { threshold: .12, rootMargin: '0px 0px -40px 0px' });
  document.querySelectorAll('.reveal').forEach(el => io.observe(el));

  /* ---------- Live map trial: 3 free taps, then sign-in ---------- */
  const LIVE_MAP_URL = '/map';
  const FREE_TAPS = 3, TAP_KEY = 'mappingg_free_taps';
  const liveFrame = byId('liveFrame'), liveBrowser = byId('liveBrowser'), mapLock = byId('mapLock');
  if (liveBrowser && liveFrame) {
    // The embedded map is a same-origin page, so it shares this page's main
    // thread: booting Leaflet + every pin during the initial load delayed the
    // hero's first paint. Load it once it is near the viewport AND this page has
    // finished loading and gone idle (with a short deadline).
    // It is also held back until the visitor first interacts (pointer, scroll,
    // key, touch): the map is a whole second app (Leaflet + every pin image), and
    // booting it unprompted cost seconds of main-thread time on phones. The
    // static map preview (.map-fallback) shows until then.
    const startFrame = () => { if (!liveFrame.src) liveFrame.src = liveFrame.dataset.src; };
    const whenSettled = (fn) => {
      const idle = () => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 1500 }) : fn());
      if (document.readyState === 'complete') idle(); else window.addEventListener('load', idle, { once: true });
    };
    let near = false, engaged = false;
    const maybeStart = () => { if (near && engaged) whenSettled(startFrame); };
    const INTERACT = ['pointerdown', 'pointermove', 'wheel', 'scroll', 'keydown', 'touchstart'];
    const onEngage = () => { engaged = true; INTERACT.forEach(t => window.removeEventListener(t, onEngage)); maybeStart(); };
    INTERACT.forEach(t => on(window, t, onEngage, { passive: true, once: true }));
    new IntersectionObserver((es, obs) => es.forEach(e => { if (e.isIntersecting) { obs.disconnect(); near = true; maybeStart(); } }), { rootMargin: '300px' }).observe(liveBrowser);
    // Until it loads, the hero shows a real map preview (localities + project
    // counts). "Explore the live map" on it starts the live map at once; once
    // the live map has loaded the preview is hidden.
    liveFrame.addEventListener('load', () => { if (liveFrame.src) liveBrowser.classList.add('is-live'); });
    if (byId('mapStart')) byId('mapStart').addEventListener('click', () => { liveBrowser.classList.add('is-starting'); startFrame(); });
    // Preview controls: Map / Satellite swap the tiles (satellite ones load only when asked for);
    // the sample project card can be closed.
    liveBrowser.querySelectorAll('.hm-ov-layers [data-layer]').forEach(b => b.addEventListener('click', () => {
      const sat = b.dataset.layer === 'sat';
      liveBrowser.querySelectorAll('.hm-preview-tiles img').forEach(img => {
        if (!img.dataset.osm) img.dataset.osm = img.src;
        img.src = sat ? img.dataset.sat : img.dataset.osm;
      });
      liveBrowser.querySelectorAll('.hm-ov-layers [data-layer]').forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); });
    }));
    if (byId('hmPcardX')) byId('hmPcardX').addEventListener('click', () => byId('hmPcard').classList.add('hide'));

    // Pins on the hero skyline photo: each one shows its project card in turn
    // (after they've dropped in); hovering a pin pauses the loop.
    const sky = byId('hmSky');
    if (sky) {
      const pins = [...sky.querySelectorAll('.hm-sky-pin')];
      let i = -1, paused = false;
      const next = () => {
        if (paused || document.hidden) return;
        pins.forEach(p => p.classList.remove('on'));
        i = (i + 1) % pins.length;
        pins[i].classList.add('on');
      };
      sky.addEventListener('mouseover', e => { if (e.target.closest('.hm-sky-pin')) { paused = true; pins.forEach(p => p.classList.remove('on')); } });
      sky.addEventListener('mouseout', e => { if (e.target.closest('.hm-sky-pin')) paused = false; });
      setTimeout(() => { next(); setInterval(next, 3500); }, 1600);
    }

    // Hero map preview: it shows Mundhwa's project pins to everyone (server-
    // rendered). "Near me" asks for the visitor's location and swaps in the
    // projects around them; nothing is stored. With no projects near them, the
    // Mundhwa pins stay.
    (function () {
      const box = liveBrowser.querySelector('.hm-preview');
      const layer = box && box.querySelector('.hm-preview-tiles');
      if (!layer) return;
      const note = byId('hmPreviewNote'), T = 256;
      const world = (lat, lng, z) => {
        const n = T * Math.pow(2, z), s = Math.sin(lat * Math.PI / 180);
        return { x: (lng + 180) / 360 * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
      };
      const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      function render(data, precise) {
        const ps = (data && data.projects || []).filter(p => p.lat != null && p.lng != null);
        const c = data && data.at;
        if (!ps.length || !c) return false;
        // The closest zoom that still fits most of the nearby projects in view.
        let z = 14;
        for (; z > 10; z--) {
          const o = world(c.lat, c.lng, z);
          const fit = ps.filter(p => { const q = world(p.lat, p.lng, z); return Math.abs(q.x - o.x) < 250 && Math.abs(q.y - o.y) < 180; }).length;
          if (fit >= Math.min(ps.length, 8)) break;
        }
        const o = world(c.lat, c.lng, z), tx = Math.floor(o.x / T), ty = Math.floor(o.y / T);
        const x0 = tx - (o.x / T - tx < 0.5 ? 2 : 1), y0 = ty - (o.y / T - ty < 0.5 ? 2 : 1);
        const ox = o.x - x0 * T, oy = o.y - y0 * T;
        const sat = !!box.querySelector('[data-layer="sat"].on');
        let html = '';
        for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
          const osm = `https://tile.openstreetmap.org/${z}/${x0 + i}/${y0 + j}.png`;
          const st = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y0 + j}/${x0 + i}`;
          html += `<img src="${sat ? st : osm}" data-osm="${osm}" data-sat="${st}" alt="" width="256" height="256" style="left:${i * T}px;top:${j * T}px" decoding="async">`;
        }
        ps.forEach((p, k) => {
          const q = world(p.lat, p.lng, z), dx = q.x - o.x, dy = q.y - o.y;
          if (Math.abs(dx) > 480 || Math.abs(dy) > 480) return;
          html += `<a class="hm-ppin" href="${esc(p.href)}" data-quickview="${+p.number}" title="${esc(p.title)}" style="left:${Math.round(ox + dx)}px;top:${Math.round(oy + dy)}px;--d:${(k * 0.04).toFixed(2)}s">`
            + `<span>${p.image ? `<img src="${esc(p.image)}" alt="" loading="lazy" decoding="async">` : '<i class="fas fa-building"></i>'}</span><em>${esc(p.title)}</em></a>`;
        });
        if (precise) html += `<span class="hm-me" style="left:${Math.round(ox)}px;top:${Math.round(oy)}px" title="You are here"></span>`;
        layer.innerHTML = html;
        layer.style.left = `calc(50% - ${Math.round(ox)}px)`;
        layer.style.top = `calc(50% - ${Math.round(oy)}px)`;
        const a = data.area, place = (a && (a.locality || a.city)) || c.city || 'you';
        if (note) note.textContent = `${ps.length} project${ps.length === 1 ? '' : 's'} near ${place} · 3 projects free, no sign-up`;
        box.classList.add('is-local');
        return true;
      }
      const load = (q, precise) => fetch(`/api/nearby?${q}&limit=24`, { credentials: 'omit' })
        .then(r => (r.ok ? r.json() : null)).then(d => render(d, precise)).catch(() => false);
      const position = () => new Promise((res, rej) => navigator.geolocation.getCurrentPosition(
        p => res(p.coords), rej, { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 }));
      const usePrecise = () => position().then(cd => load(`lat=${cd.latitude.toFixed(3)}&lng=${cd.longitude.toFixed(3)}`, true));

      const nearBtn = box.querySelector('[data-near]');
      if (nearBtn) nearBtn.addEventListener('click', () => {
        if (!('geolocation' in navigator)) { toast('Your browser can’t share its location', 'fa-circle-info'); return; }
        nearBtn.classList.add('busy');
        usePrecise()
          .then(ok => {
            if (ok) { nearBtn.classList.add('on'); nearBtn.setAttribute('aria-pressed', 'true'); }
            else toast('No projects mapped within 25 km of you yet', 'fa-circle-info');
          })
          .catch(() => toast('Location access is off — allow it in your browser to see projects near you', 'fa-circle-info'))
          .then(() => nearBtn.classList.remove('busy'));
      });
    })();
  }

  // Phones: a "Live Map / Sign Up Free" bar for guests once the hero is scrolled past.
  const sticky = byId('hmSticky'), heroEl = byId('home');
  if (sticky && heroEl && 'IntersectionObserver' in window) {
    const so = new IntersectionObserver(es => es.forEach(e => sticky.classList.toggle('show', !e.isIntersecting)), { rootMargin: '-120px 0px 0px 0px' });
    so.observe(heroEl);
    __cleanups.push(() => so.disconnect());
  }
  // Full-screen button: opens the real /map page. Guests get the same 3 free
  // projects there (?trial=home, counted under TAP_KEY by MapAuthGate), then sign-in.
  const TRIAL_MAP_URL = LIVE_MAP_URL + '?trial=home';
  const openMapFull = () => { window.location.href = getUser() ? LIVE_MAP_URL : TRIAL_MAP_URL; };
  if (byId('mapFull')) byId('mapFull').addEventListener('click', openMapFull);
  let taps = 0; try { taps = +localStorage.getItem(TAP_KEY) || 0; } catch (e) {}
  let lastTap = 0;
  function renderMapAccess() {
    if (!liveBrowser) return;
    const signedIn = typeof getUser === 'function' && getUser();
    // taps counts project cards opened; FREE_TAPS + 1 means they tried one more.
    const left = Math.max(0, FREE_TAPS - Math.min(taps, FREE_TAPS)), locked = !signedIn && taps > FREE_TAPS;
    liveBrowser.classList.toggle('unlocked', !!signedIn);
    liveBrowser.classList.toggle('locked', locked);
    if (mapLock) mapLock.hidden = !locked;
    if (byId('mapHint')) byId('mapHint').hidden = !!signedIn || locked;
    if (byId('tapLeft')) byId('tapLeft').textContent = left;
    if (byId('tapState')) byId('tapState').textContent = signedIn ? 'Full access' : locked ? 'Sign in to continue' : `${left} free project${left === 1 ? '' : 's'} left`;
  }
  // One "tap" = opening a project's card on the embedded map (the map posts
  // mappingg:pin-click). Enquiring and typing in the form are free, so a guest
  // can fully enquire on each of their free projects; opening one more asks
  // them to sign in.
  function countTap() {
    if (typeof getUser === 'function' && getUser()) return;
    const now = Date.now(); if (now - lastTap < 400) return; lastTap = now;
    if (taps >= FREE_TAPS) {
      taps = FREE_TAPS + 1;
      try { localStorage.setItem(TAP_KEY, taps); } catch (e) {}
      renderMapAccess();
      setTimeout(() => openModal('signup', null, 'No charge for buyers — takes under a minute.'), 300);
      return;
    }
    taps += 1;
    try { localStorage.setItem(TAP_KEY, taps); } catch (e) {}
    renderMapAccess();
    const left = FREE_TAPS - taps;
    toast(left ? `${left} free project${left === 1 ? '' : 's'} left — tap Enquire to get details` : 'Last free project — tap Enquire to get its details', 'fa-hand-pointer');
  }
  on(window, 'message', e => {
    const ok = e.origin === window.location.origin || /^https:\/\/(www\.)?mappingg\.com$/.test(e.origin);
    if (!ok || !e.data) return;
    if (e.data.type === 'mappingg:pin-click') countTap();
    if (e.data.type === 'mappingg:lead-submitted') toast('Thanks! Your enquiry is sent — our team will contact you soon.', 'fa-circle-check');
  });
  if (mapLock) {
    mapLock.querySelectorAll('.lock-buyer, .lock-others button').forEach(b => b.addEventListener('click', () => openModal('signup', b.dataset.role, 'No charge for buyers — takes under a minute.')));
  }
  if (byId('lockSignin')) byId('lockSignin').addEventListener('click', () => openModal('signin', null, 'Sign in to keep exploring the live map.'));
  function openLiveMap() { window.open(LIVE_MAP_URL, '_blank', 'noopener'); }
  document.querySelectorAll('.live-link').forEach(a => a.addEventListener('click', e => {
    if (getUser()) return;
    e.preventDefault(); openModal('signup', null, 'Sign in to open the live map.');
  }));
  // "Explore Live Map" / "Start Exploring": guests get the full-screen trial map
  // (3 free projects, then sign-in); signed-in visitors the normal live map.
  document.querySelectorAll('.trial-link').forEach(a => a.addEventListener('click', e => {
    if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault(); openMapFull();
  }));

  /* ---------- Counts under the hero: count up once scrolled into view ---------- */
  (function () {
    const els = document.querySelectorAll('.hm-count[data-count]');
    if (!els.length || !('IntersectionObserver' in window) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const run = el => {
      const end = +el.dataset.count || 0, suffix = el.dataset.suffix || '', t0 = performance.now(), dur = 1200;
      const step = now => {
        const k = Math.min(1, (now - t0) / dur), v = Math.round(end * (1 - Math.pow(1 - k, 3)));
        el.textContent = v.toLocaleString('en-IN') + (k === 1 ? suffix : '');
        if (k < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    };
    const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { io.unobserve(e.target); run(e.target); } }), { threshold: .6 });
    els.forEach(el => io.observe(el));
    __cleanups.push(() => io.disconnect());
  })();

  /* ---------- "Built for every home buyer": "See how it works" video ---------- */
  (function () {
    const dlg = byId('hmVideo'), btn = byId('hmVideoBtn');
    if (!dlg || !btn || typeof dlg.showModal !== 'function') { if (btn) btn.hidden = true; return; }
    const vid = dlg.querySelector('video');
    btn.addEventListener('click', () => { dlg.showModal(); try { const p = vid.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {} });
    const close = () => dlg.close();
    byId('hmVideoX').addEventListener('click', close);
    dlg.addEventListener('click', e => { if (e.target === dlg) close(); }); // click outside the video
    dlg.addEventListener('close', () => vid.pause());
  })();

  /* ---------- "See what's around every project" (illustration) ---------- */
  // The list on the left, the thumbnails under the picture and the chips on it
  // all pick a category: its chip is highlighted and the others fade. The
  // Map / Satellite tabs switch the background.
  (function () {
    const box = byId('hmAerial');
    if (!box) return;
    const pick = poi => {
      box.dataset.poi = poi;
      box.querySelectorAll('.hm-thumbs button').forEach(b => b.classList.toggle('on', b.dataset.poi === poi));
      document.querySelectorAll('#hmPoiList button').forEach(b => b.classList.toggle('on', b.dataset.poi === poi));
    };
    document.querySelectorAll('#hmPoiList button, #hmThumbs button').forEach(b => b.addEventListener('click', () => pick(b.dataset.poi)));
    box.querySelectorAll('.hm-chip').forEach(c => c.addEventListener('click', () => pick(box.dataset.poi === c.dataset.poi ? 'all' : c.dataset.poi)));
    box.querySelectorAll('.hm-aerial-tabs button').forEach(b => b.addEventListener('click', () => {
      box.dataset.view = b.dataset.view;
      box.querySelectorAll('.hm-aerial-tabs button').forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-selected', on); });
    }));
  })();

  /* ---------- Hero search ---------- */
  // Phones have room for a fuller hint in the full-width search field.
  if (byId('heroAskInput') && window.matchMedia('(max-width: 720px)').matches) byId('heroAskInput').placeholder = 'Search by location, project, developer…';
  // Phones show sign-in / sign-up fields without labels above them (app/mobile-home.css),
  // so the hint inside each field names it.
  if (window.matchMedia('(max-width: 720px)').matches) {
    [['si-email', 'Email ID'], ['si-pass', 'Password'], ['su-name', 'Full Name'], ['su-email', 'Email ID'], ['su-phone', 'Mobile Number'],
     ['su-pass', 'Create Password (8+ characters)'], ['wa-phone', 'Mobile Number'], ['fp-phone', 'Mobile Number']]
      .forEach(([id, text]) => { if (byId(id)) byId(id).placeholder = text; });
  }
  // Hero search opens the live map (never the /projects list page).
  if (byId('heroAskForm')) byId('heroAskForm').addEventListener('submit', (e) => {
    e.preventDefault(); openMapFull();
  });

  /* ---------- Phones: search mode tabs, voice search, shortcut cards ---------- */
  // "Explore on Map" / "Search Projects" (app/mobile-home.css): the main button's label
  // follows; both open the map (see the hero search submit above).
  document.querySelectorAll('.mh-modes button').forEach(b => b.addEventListener('click', () => {
    const form = byId('heroAskForm'), list = b.dataset.mode === 'list';
    if (!form) return;
    form.dataset.mode = b.dataset.mode;
    document.querySelectorAll('.mh-modes button').forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); });
    if (byId('heroBtnLabel')) byId('heroBtnLabel').textContent = list ? 'Search Projects on Map' : 'Explore Projects on Map';
    if (list && byId('heroAskInput')) byId('heroAskInput').focus();
  }));
  // Mic in the search field, only where the browser can listen (Chrome, Safari).
  (function () {
    const mic = byId('heroMic'), input = byId('heroAskInput');
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!mic || !input || !SR) return;
    mic.hidden = false;
    let rec = null;
    mic.addEventListener('click', e => {
      e.preventDefault();
      if (rec) { rec.stop(); return; }
      rec = new SR();
      rec.lang = 'en-IN'; rec.interimResults = false; rec.maxAlternatives = 1;
      rec.onresult = ev => { input.value = ev.results[0][0].transcript.replace(/[.?!]+$/, ''); input.focus(); };
      rec.onend = () => { rec = null; mic.classList.remove('on'); };
      mic.classList.add('on');
      try { rec.start(); } catch (err) { rec = null; mic.classList.remove('on'); }
    });
  })();
  // Shortcut cards: the arrow scrolls one page on (back to the start at the end); the dots follow.
  (function () {
    const row = byId('mhCats'), next = byId('mhCatsNext'), dots = byId('mhCatsDots');
    if (!row || !next || !dots) return;
    const pages = () => Math.max(1, Math.ceil((row.scrollWidth - 4) / row.clientWidth));
    const sync = () => {
      const n = pages(), at = Math.round(row.scrollLeft / Math.max(1, row.scrollWidth - row.clientWidth) * (n - 1)) || 0;
      if (dots.children.length !== n) dots.innerHTML = '<span></span>'.repeat(n);
      [...dots.children].forEach((d, i) => d.classList.toggle('on', i === at));
    };
    next.addEventListener('click', () => {
      const end = row.scrollLeft + row.clientWidth >= row.scrollWidth - 4;
      row.scrollTo({ left: end ? 0 : row.scrollLeft + row.clientWidth - 40, behavior: 'smooth' });
    });
    row.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('resize', sync);
    __cleanups.push(() => window.removeEventListener('resize', sync));
    sync();
  })();

  /* ---------- "See every project, differently" (illustrative area map) ---------- */
  (function () {
    const lv = byId('lv'), svg = byId('lvSvg'), card = byId('lvCard');
    if (!lv || !svg || !card) return;
    const river = 'M-30 255 C 120 205 250 300 400 262 S 650 172 790 222 S 950 300 1030 268';
    const roads = ['M235 -10 L 262 610', 'M520 -10 C 540 200 498 400 540 610', 'M770 -10 L 742 610', 'M-10 395 C 300 360 700 380 1010 335', 'M90 -10 C 120 200 60 400 110 610'];
    const hwys = ['M-20 92 C 300 122 600 58 1020 108', 'M-20 522 C 300 500 650 562 1020 518'];
    let s = `
      <defs>
        <pattern id="lvFields" width="90" height="90" patternUnits="userSpaceOnUse" patternTransform="rotate(14)">
          <rect width="90" height="90" fill="#5d6843"/><rect width="45" height="90" fill="#657048"/>
          <path d="M0 22H90M0 67H90" stroke="#545f3b" stroke-width="3"/>
          <circle cx="22" cy="45" r="8" fill="#4a5832"/><circle cx="70" cy="12" r="5" fill="#4a5832"/><circle cx="60" cy="78" r="6" fill="#4a5832"/>
        </pattern>
      </defs>
      <rect class="land" width="1000" height="600"/>
      <rect class="sat-tex" width="1000" height="600" fill="url(#lvFields)"/>`;
    for (let r = 0; r < 7; r++) for (let c = 0; c < 11; c++) {
      if ((r * 11 + c) % 5 === 2) continue;
      const x = 12 + c * 91 + (r % 2) * 18, y = 14 + r * 86;
      s += `<rect class="block" x="${x}" y="${y}" width="${62 + (c * 13 + r * 7) % 18}" height="${48 + (c * 7 + r * 11) % 16}" rx="7"/>`;
    }
    s += `<path class="park" d="M600 408h118v84H600z"/><path class="park" d="M300 150c40-26 110-18 128 20s-20 62-78 60-90-52-50-80z"/><rect class="park" x="868" y="400" width="110" height="80" rx="16"/><rect class="park" x="30" y="440" width="120" height="60" rx="16"/>
      <path class="river-edge" d="${river}"/><path class="river" d="${river}"/>
      ${roads.map(d => `<path class="rd-case" d="${d}"/>`).join('')}${roads.map(d => `<path class="rd" d="${d}"/>`).join('')}
      ${hwys.map(d => `<path class="hw-case" d="${d}"/>`).join('')}${hwys.map(d => `<path class="hw" d="${d}"/>`).join('')}
      <text class="road-lbl" x="300" y="98" transform="rotate(2 300 98)">NAGAR ROAD</text>
      <text class="road-lbl" x="640" y="545" transform="rotate(1.5 640 545)">SOLAPUR HIGHWAY</text>
      <text class="road-lbl water" x="560" y="222" transform="rotate(-12 560 222)">MULA-MUTHA RIVER</text>`;
    const AREAS = [['VIMAN NAGAR', 380, 48], ['KHARADI', 870, 168], ['KALYANI NAGAR', 170, 178], ['KOREGAON PARK', 130, 338], ['MUNDHWA', 560, 318], ['KESHAV NAGAR', 700, 272], ['MAGARPATTA', 400, 430], ['HADAPSAR', 765, 468], ['WAGHOLI', 860, 50]];
    s += AREAS.map(([n, x, y]) => `<text class="area-lbl" x="${x}" y="${y}" text-anchor="middle">${n}</text>`).join('');

    const P = [[120,140,'available'],[190,215,'construction'],[300,118,'sold'],[385,192,'available'],[455,130,'upcoming'],[600,150,'available'],[660,86,'construction'],[722,180,'sold'],[820,122,'available'],[900,205,'construction'],[955,112,'upcoming'],
               [70,402,'available'],[170,330,'sold'],[262,378,'construction'],[360,330,'available'],[470,392,'available'],[590,302,'construction'],[640,378,'sold'],[722,322,'available'],[822,362,'upcoming'],[925,382,'available'],
               [125,478,'construction'],[330,472,'available'],[430,545,'sold'],[560,462,'available'],[682,482,'construction'],[800,555,'available'],[905,470,'sold']];
    const CONF = ['2, 3 BHK', '1, 2 BHK', '3, 4 BHK', '2 BHK', 'Row houses', '3 BHK'];
    const POSS = ['Dec 2026', 'Jun 2027', 'Mar 2028', 'Dec 2028'];
    const nearestArea = (x, y) => AREAS.reduce((b, a) => { const d = (a[1] - x) ** 2 + (a[2] - y) ** 2; return d < b[1] ? [a[0], d] : b; }, ['', 1e9])[0];
    const title = t => t.toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
    const PLOTTED = new Set([6, 13, 19, 25]);
    const pins = P.map(([x, y, st], k) => ({ id: k + 1, x, y, st, area: title(nearestArea(x, y)), conf: PLOTTED.has(k + 1) ? '36 plots' : CONF[k % CONF.length], poss: POSS[k % POSS.length], plotted: PLOTTED.has(k + 1) }));
    s += `<g class="infra" aria-hidden="true">
        <path d="M740 -10 C 900 140 965 330 870 610" fill="none" stroke="#3f7fb3" stroke-width="9" stroke-dasharray="16 10" stroke-linecap="round" opacity=".85"/>
        <path d="M244 300 L 256 470" fill="none" stroke="#3f7fb3" stroke-width="18" stroke-dasharray="14 8" stroke-linecap="round" opacity=".55"/>
        <path d="M-10 182 C 200 172 380 122 560 140 S 850 118 1010 150" fill="none" stroke="#c9861f" stroke-width="7" stroke-linecap="round"/>
        <path d="M-10 182 C 200 172 380 122 560 140 S 850 118 1010 150" fill="none" stroke="#fff" stroke-width="2" stroke-dasharray="6 8"/>
        ${[[300,158],[560,140],[800,127]].map(([x,y]) => `<circle cx="${x}" cy="${y}" r="9" fill="#fff" stroke="#c9861f" stroke-width="4"/>`).join('')}
        <path d="M370 511 C 430 505 490 509 550 520" fill="none" stroke="#23291f" stroke-width="16" stroke-linecap="round" opacity=".25"/>
        <path d="M370 511 C 430 505 490 509 550 520" fill="none" stroke="#c9861f" stroke-width="9" stroke-linecap="round"/>
        <path d="M648 172 L 662 250" fill="none" stroke="#23291f" stroke-width="16" stroke-linecap="round" opacity=".25"/>
        <path d="M648 172 L 662 250" fill="none" stroke="#2f7a3c" stroke-width="10" stroke-linecap="round"/>
      </g>`;
    s += pins.map(p => `<g class="mpin ${p.st}" data-id="${p.id}" transform="translate(${p.x} ${p.y})" tabindex="0" role="button" aria-label="Sample project ${p.id}, ${p.st}${p.plotted ? ', plotted project' : ''}"><g class="body"><path d="M0 0 C -8 -11 -13 -17 -13 -25 A 13 13 0 1 1 13 -25 C 13 -17 8 -11 0 0Z"/>${p.plotted ? '<rect x="-6" y="-31" width="12" height="12" rx="2" fill="#fff"/><path class="grid" d="M-6 -25H6M0 -31V-19"/>' : '<circle cy="-25" r="5" fill="#fff"/>'}</g></g>`).join('');
    svg.innerHTML = s;

    const LABEL = { available: 'Available', construction: 'Under construction', sold: 'Sold', upcoming: 'Upcoming' };
    byId('lvCounts').textContent = '· 100+ projects';
    const hidden = new Set();
    document.querySelectorAll('#lvLegend button').forEach(b => {
      b.querySelector('b').textContent = pins.filter(p => p.st === b.dataset.st).length;
      b.setAttribute('aria-pressed', 'true');
      b.addEventListener('click', () => {
        const st = b.dataset.st; hidden.has(st) ? hidden.delete(st) : hidden.add(st);
        b.classList.toggle('off', hidden.has(st)); b.setAttribute('aria-pressed', !hidden.has(st));
        svg.querySelectorAll('.mpin').forEach(g => g.classList.toggle('off', hidden.has(g.classList[1])));
        const sel = svg.querySelector('.mpin.sel'); if (sel && sel.classList.contains('off')) clear();
      });
    });

    function select(p) {
      svg.querySelectorAll('.mpin').forEach(g => g.classList.toggle('sel', +g.dataset.id === p.id));
      const sel = svg.querySelector(`.mpin[data-id="${p.id}"]`); sel.parentNode.appendChild(sel);
      const up = p.st === 'upcoming', ready = p.st === 'available' && p.id % 3 === 0;
      card.innerHTML = `
        <div class="lv-card-head"><div><b>Sample Project ${p.id}</b><small>${p.area}, Pune</small></div><button class="lv-close" aria-label="Close project details"><i class="fas fa-xmark"></i></button></div>
        <span class="lv-status ${p.st}"><i class="fas fa-circle" style="font-size:7px"></i>${LABEL[p.st]}</span>${p.plotted ? '<span class="lv-plot-tag"><i class="fas fa-border-all"></i>Plotted project</span>' : ''}
        <div class="lv-grid">
          <div>Configuration<strong>${p.conf}</strong></div>
          <div>Possession<strong>${up ? 'To be announced' : p.st === 'sold' || ready ? 'Ready' : p.poss}</strong></div>
          <div>MahaRERA${up ? '' : ' <em class="rera-ok"><i class="fas fa-circle-check"></i></em>'}<strong>${up ? 'Not yet registered' : 'P5210XXXXXXX'}</strong></div>
          <div>Metro<strong>${(1 + (p.id * 7) % 40 / 10).toFixed(1)} km</strong></div>
        </div>
        <div class="lv-btns">${p.plotted ? '<button type="button" class="btn btn-primary btn-sm lv-layout"><i class="fas fa-border-all"></i> View plot layout</button>' : ''}<button type="button" class="btn ${p.plotted ? 'btn-outline' : 'btn-primary'} btn-sm lv-open"><i class="fas fa-map-location-dot"></i> Open the live map</button></div>
        ${up ? '' : '<a class="rera-link" href="https://maharera.maharashtra.gov.in/" target="_blank" rel="noopener"><i class="fas fa-shield-halved"></i> RERA no. verified on MahaRERA — check it yourself <i class="fas fa-arrow-up-right-from-square"></i></a>'}
        <p class="sample">Sample project for illustration.</p>`;
      card.classList.add('show');
      card.querySelector('.lv-close').addEventListener('click', clear);
      const lay = card.querySelector('.lv-layout'); if (lay) lay.addEventListener('click', () => showPlan(p));
      card.querySelector('.lv-open').addEventListener('click', () => {
        if (typeof getUser === 'function' && getUser()) window.open('/map', '_blank', 'noopener');
        else openModal('signup', null, 'Sign in to open the live map.');
      });
    }
    function clear() { card.classList.remove('show'); svg.querySelectorAll('.mpin.sel').forEach(g => g.classList.remove('sel')); }
    const pick = el => { const g = el.closest && el.closest('.mpin'); if (g) select(pins[+g.dataset.id - 1]); return !!g; };
    svg.addEventListener('click', e => { if (!pick(e.target)) clear(); });
    svg.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && pick(e.target)) e.preventDefault(); });

    const INFRA = [
      { name: 'Metro line extension', type: 'Metro', st: 'ongoing', when: 'Expected 2027', impact: 'Faster access to the city centre and airport' },
      { name: 'Outer ring road', type: 'Road', st: 'planned', when: 'Proposed', impact: 'Less traffic through local roads' },
      { name: 'Highway flyover', type: 'Flyover', st: 'ongoing', when: 'Expected 2026', impact: 'Non-stop, signal-less movement on the highway' },
      { name: 'New river bridge', type: 'Bridge', st: 'completed', when: 'Opened 2025', impact: 'Shorter trips across the river' },
      { name: 'Road widening to 24 m', type: 'Road', st: 'planned', when: 'Proposed', impact: 'Wider road outside nearby projects' }
    ];
    const IST = { completed: 'Completed', ongoing: 'Ongoing', planned: 'Planned' };
    function selectInfra(k) {
      const it = INFRA[k];
      document.querySelectorAll('.lv-ibtn').forEach(b => b.classList.toggle('sel', +b.dataset.i === k));
      card.innerHTML = `
        <div class="lv-card-head"><div><b>${it.name}</b><small>Pune East · Infrastructure</small></div><button class="lv-close" aria-label="Close details"><i class="fas fa-xmark"></i></button></div>
        <span class="lv-status i-${it.st}"><i class="fas fa-circle" style="font-size:7px"></i>${IST[it.st]}</span>
        <div class="lv-grid"><div>Type<strong>${it.type}</strong></div><div>Timeline<strong>${it.when}</strong></div></div>
        <p class="i-impact"><i class="fas fa-arrow-trend-up"></i>${it.impact}</p>
        <p class="sample">Sample infrastructure for illustration.</p>`;
      card.classList.add('show');
      card.querySelector('.lv-close').addEventListener('click', clearInfra);
    }
    function clearInfra() { card.classList.remove('show'); document.querySelectorAll('.lv-ibtn.sel').forEach(b => b.classList.remove('sel')); }
    document.querySelectorAll('.lv-ibtn').forEach(b => b.addEventListener('click', () => selectInfra(+b.dataset.i)));

    const plan = byId('lvPlan');
    const tree = (x, y, r) => `<g transform="translate(${x} ${y})"><circle r="${r}" class="tree-a"/><circle cx="${-r * .3}" cy="${-r * .3}" r="${r * .6}" class="tree-b"/></g>`;
    let ps = `
      <defs><linearGradient id="lvWater" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#cfe7f7"/><stop offset="1" stop-color="#8ec3ea"/></linearGradient></defs>
      <rect class="p-land" width="1000" height="600"/>
      <rect class="road-main" x="-4" y="566" width="1008" height="38"/><path class="road-main-line" d="M0 585H1000"/>
      <text class="map-lbl" x="650" y="590" text-anchor="middle">18 M MAIN ROAD</text>
      <rect class="site" x="40" y="40" width="920" height="518" rx="16"/>
      <rect class="road" x="40" y="280" width="920" height="40"/><rect class="road" x="480" y="40" width="40" height="526"/>
      <path class="road-line" d="M60 300H470M530 300H940M500 60V270M500 330V550"/>
      <rect class="garden" x="70" y="335" width="180" height="195" rx="24"/><rect class="track" x="88" y="353" width="144" height="159" rx="18"/>
      ${[[120, 395, 16], [175, 385, 13], [205, 440, 17], [130, 470, 14], [175, 488, 11], [115, 428, 9]].map(t => tree(...t)).join('')}
      <rect class="club" x="275" y="335" width="180" height="82" rx="12"/><text class="a-lbl" x="365" y="381" text-anchor="middle">Clubhouse</text>
      <rect class="pool" x="275" y="432" width="180" height="98" rx="20"/><path class="lane" d="M295 458H435M295 481H435M295 504H435"/>
      <rect class="gate" x="470" y="552" width="10" height="16" rx="2"/><rect class="gate" x="520" y="552" width="10" height="16" rx="2"/>
      ${[85, 115, 145, 175, 205, 235, 262].map(y => tree(470, y, 8)).join('')}
      ${[85, 118, 151, 184, 217, 250, 350, 390, 430, 470, 510].map(y => tree(941, y, 9)).join('')}`;
    const pmap = { A: 'available', B: 'booked', S: 'sold' };
    const plots = []; let n = 1;
    [[70, 70], [530, 70], [530, 336]].forEach(([x0, y0]) => {
      for (let r = 0; r < 2; r++) for (let c = 0; c < 6; c++) {
        const x = x0 + c * 66, y = y0 + r * 102;
        plots.push({ n, x, y, road: r === 0 && y0 === 70 ? '9 m' : '12 m', st: 'available' });
        ps += `<rect class="plot" data-n="${n}" x="${x}" y="${y}" width="60" height="92" rx="6" tabindex="0" role="button" aria-label="Plot ${n}"/><text class="p-num" x="${x + 30}" y="${y + 51}" text-anchor="middle">${n}</text>`;
        n++;
      }
    });
    plan.innerHTML = ps;
    const PLOT_LABEL = { available: 'Available', booked: 'Booked', sold: 'Sold' };
    let current = null; const plotHidden = new Set();
    function paintPlan(p) {
      const pat = 'AABASAAAABSAASAABAASABAAAASBAASAABAS';
      plots.forEach((pl, k) => { pl.st = pmap[pat[(k + p.id * 5) % pat.length]]; });
      plan.querySelectorAll('.plot').forEach(r => { const pl = plots[+r.dataset.n - 1]; r.setAttribute('class', `plot ${pl.st}${plotHidden.has(pl.st) ? ' off' : ''}`); r.setAttribute('aria-label', `Plot ${pl.n}, ${pl.st}`); });
      document.querySelectorAll('#lvPlotLegend button').forEach(b => { b.querySelector('b').textContent = plots.filter(pl => pl.st === b.dataset.st).length; });
      byId('planName').textContent = `Sample Project ${p.id}`;
      byId('planCount').textContent = `· ${plots.length} plots`;
    }
    function selectPlot(pl) {
      plan.querySelectorAll('.plot').forEach(r => r.classList.toggle('sel', +r.dataset.n === pl.n));
      const area = 1200 + (pl.n * 137 + current.id * 31) % 1300, facing = ['East', 'North', 'West', 'North-East', 'South'][(pl.n + current.id) % 5];
      card.innerHTML = `
        <div class="lv-card-head"><div><b>Plot ${pl.n}</b><small>Sample Project ${current.id} · ${current.area}</small></div><button class="lv-close" aria-label="Close plot details"><i class="fas fa-xmark"></i></button></div>
        <span class="lv-status ${pl.st}"><i class="fas fa-circle" style="font-size:7px"></i>${PLOT_LABEL[pl.st]}</span>
        <div class="lv-grid"><div>Plot area<strong>${area.toLocaleString('en-IN')} sq ft</strong></div><div>Facing<strong>${facing}</strong></div><div>Road width<strong>${pl.road}</strong></div><div>Corner plot<strong>${pl.n % 6 === 1 || pl.n % 6 === 0 ? 'Yes' : 'No'}</strong></div></div>
        <p class="sample">Sample plot for illustration.</p>`;
      card.classList.add('show');
      card.querySelector('.lv-close').addEventListener('click', clearPlot);
    }
    function clearPlot() { card.classList.remove('show'); plan.querySelectorAll('.plot.sel').forEach(r => r.classList.remove('sel')); }
    function setView(v) {
      lv.dataset.view = v;
      document.querySelectorAll('.lv-tab').forEach(x => { const on = x.dataset.view === v; x.classList.toggle('active', on); x.setAttribute('aria-selected', on); });
    }
    function showPlan(p) {
      current = p || pins.find(q => q.plotted);
      clear(); paintPlan(current); setView('plots');
    }
    const pickPlot = el => { const r = el.closest && el.closest('.plot'); if (r) selectPlot(plots[+r.dataset.n - 1]); return !!r; };
    plan.addEventListener('click', e => { if (!pickPlot(e.target)) clearPlot(); });
    plan.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && pickPlot(e.target)) e.preventDefault(); });
    document.querySelectorAll('#lvPlotLegend button').forEach(b => {
      b.setAttribute('aria-pressed', 'true');
      b.addEventListener('click', () => {
        const st = b.dataset.st; plotHidden.has(st) ? plotHidden.delete(st) : plotHidden.add(st);
        b.classList.toggle('off', plotHidden.has(st)); b.setAttribute('aria-pressed', !plotHidden.has(st));
        plan.querySelectorAll('.plot').forEach(r => r.classList.toggle('off', plotHidden.has(plots[+r.dataset.n - 1].st)));
        const sel = plan.querySelector('.plot.sel'); if (sel && sel.classList.contains('off')) clearPlot();
      });
    });
    byId('lvBack').addEventListener('click', () => { clearPlot(); setView('pins'); if (current) select(current); });

    document.querySelectorAll('.lv-tab').forEach(t => t.addEventListener('click', () => {
      const v = t.dataset.view;
      if (v === 'plots') { showPlan(current); return; }
      if (lv.dataset.view === 'plots') clearPlot();
      if (lv.dataset.view === 'infra') clearInfra();
      setView(v);
      if (v === 'infra') { clear(); return; }
      if (v === 'info') select(pins.find(p => p.st === 'construction' && p.id > 14) || pins[0]);
      else if (v === 'nearby') clear();
    }));
  })();

  /* ---------- Accounts (MongoDB + JWT via /api/auth/*; localStorage caches the profile) ---------- */
  const ROLE_LABEL = { buyer: 'Buyer / Investor', developer: 'Developer / Builder', agent: 'Channel Partner', admin: 'Super admin', employee: 'Team' };
  const ROLES = {
    buyer: { side: ['Find, check and compare every project', 'See live status, MahaRERA-verified RERA numbers and possession dates for projects across Pune.'],
      items: ['Full project details on the live map', 'Status, MahaRERA-verified RERA numbers and possession dates', 'What’s nearby: schools, hospitals, metro', 'Always complimentary for buyers'], cta: 'Create buyer account' },
    developer: { side: ['Put your projects on the map', 'Reach buyers and channel partners already comparing projects in your area.'],
      items: ['Your project live as a pin on the map', 'Plot-level availability and layouts', 'Share links and QR codes for hoardings', 'Buyer enquiries straight to your team', 'Verified badge once your RERA no. is checked on MahaRERA'], cta: 'Create developer account' },
    agent: { side: ['Close faster with verified data', 'Show clients exactly where a project is and what its RERA record says.'],
      items: ['Full details for every live project', 'Share project maps with clients on WhatsApp', 'Plan multi-project site visits', 'Stay current on new launches', 'Verified partner badge once your agent no. is checked on MahaRERA'], cta: 'Create partner account' }
  };
  const SESSION_KEY = 'mappingg_demo_user';
  const getUser = () => { try { return JSON.parse(localStorage.getItem(SESSION_KEY)); } catch (e) { return null; } };
  const setUser = u => { try { u ? localStorage.setItem(SESSION_KEY, JSON.stringify(u)) : localStorage.removeItem(SESSION_KEY); } catch (e) {} applySession(); };
  const initials = n => (n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('');
  function applySession() {
    const u = getUser();
    if (byId('userChip')) byId('userChip').hidden = !u;
    document.querySelectorAll('.guest-only').forEach(el => { el.hidden = !!u; });
    renderMapAccess();
    // The chip only exists in older markup (the shared <SiteHeader/> replaced it), so set what's there.
    const set = (id, text) => { const el = byId(id); if (el) el.textContent = text; };
    if (u) { set('userAvatar', initials(u.name)); set('userName', u.name); set('userRole', (ROLE_LABEL[u.role] || '') + (u.verified ? '' : ' · pending')); }
  }

  const modal = byId('authModal'), tabs = document.querySelectorAll('.tab');
  const signinForm = byId('signinForm'), signupForm = byId('signupForm'), successView = byId('successView');
  const forgotForm = byId('forgotForm');
  // WhatsApp codes on/off (OTP_ENABLED on the server → data-otp on the modal).
  // Off: no code is sent; accounts are created and signed in with mobile number
  // (or email) + password, and the WhatsApp OTP buttons are hidden.
  // The page HTML says which (data-otp); an older cached page without it is
  // corrected by the /api/auth/session answer below (b.otp).
  let OTP_ON = !modal || modal.dataset.otp !== 'off';
  function applyOtpOff() {
    OTP_ON = false;
    if (byId('waLoginLink')) byId('waLoginLink').hidden = true;
    if (byId('su-quick')) byId('su-quick').hidden = true;
    const si = byId('si-email');
    if (si) {
      si.type = 'text'; si.placeholder = 'Mobile number or email'; si.setAttribute('inputmode', 'email');
      const lbl = document.querySelector('label[for="si-email"]'); if (lbl) lbl.textContent = 'Mobile number or email';
    }
    if (byId('su-pass-hint')) byId('su-pass-hint').textContent = 'You’ll sign in with your mobile number (or email) and this password.';
    if (byId('roleTiles')) renderSide();
  }
  /* ---------- Plan picker on the sign-up form (plans come from /api/subscriptions/plans) ---------- */
  const PLAN_CAT = { buyer: 'buyer', developer: 'developer', agent: 'cp' };
  const PERIOD_SHORT = { month: '/month', quarter: '/quarter', half_year: '/6 months', year: '/year' };
  // plansOn: the Super admin subscription master switch. While it is off the
  // plan picker stays hidden and every account is created exactly as before.
  let planCatalog = null, planLoading = null, wantPlan = '', plansOn = false;
  const escHtml = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const inr = paise => '₹' + (Math.round(paise) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  function loadPlans() {
    if (planCatalog || planLoading) return planLoading || Promise.resolve(planCatalog);
    planLoading = fetch('/api/subscriptions/plans', { credentials: 'same-origin' })
      .then(r => (r.ok ? r.json() : null)).then(b => { plansOn = !!(b && b.data && b.data.enabled); planCatalog = plansOn ? (b.data.plans || []) : []; })
      .catch(() => { planCatalog = []; })
      .then(() => { planLoading = null; if (byId('roleTiles')) renderPlans(); return planCatalog; });
    return planLoading;
  }
  const chosenPlanCode = () => ((document.querySelector('#su-plan-tiles input:checked') || {}).value || '');
  function chosenPlan() {
    const code = chosenPlanCode();
    return plansOn && code && planCatalog ? planCatalog.find(p => p.code === code) || null : null;
  }
  function renderPlans() {
    const box = byId('su-plan-tiles'); if (!box) return;
    document.querySelectorAll('.su-plan-part').forEach(el => { el.hidden = !plansOn; });
    const role = currentRole(), cat = PLAN_CAT[role] || 'buyer';
    if (byId('su-acct-role')) byId('su-acct-role').textContent = ROLE_LABEL[role];
    const keep = wantPlan || chosenPlanCode();
    const list = (planCatalog || []).filter(p => p.category === cat).sort((a, b) => a.sort - b.sort);
    const free = list.find(p => p.is_free);
    const tile = (value, name, price, sub, rec) => `<label class="plan-tile${rec ? ' rec' : ''}"><input type="radio" name="plan" value="${escHtml(value)}"><span><b>${escHtml(name)}${rec ? ' <i class="fas fa-star" title="Most popular"></i>' : ''}</b><em>${price}</em>${sub ? `<small>${escHtml(sub)}</small>` : ''}</span></label>`;
    let html = tile('', free ? free.name : 'Free', '₹0', free ? free.tagline : 'Start free', false);
    list.filter(p => !p.is_free).forEach(p => {
      html += tile(p.code, p.name, inr(p.price_paise) + (p.billing_unit === 'project' ? '/project' : '') + (PERIOD_SHORT[p.billing_period] || ''), p.tagline, p.recommended);
    });
    box.innerHTML = html;
    const pick = box.querySelector(`input[value="${window.CSS && CSS.escape ? CSS.escape(keep) : keep.replace(/[^a-z0-9_-]/gi, '')}"]`) || box.querySelector('input[value=""]');
    if (pick) pick.checked = true;
    if (planCatalog) wantPlan = ''; // keep a deep-linked plan until the catalog has loaded
    planNote();
  }
  function planNote() {
    const n = byId('su-plan-note'); if (!n) return;
    const p = chosenPlan(), role = currentRole();
    if (!p) n.innerHTML = (planCatalog && !planCatalog.length ? 'Plans could not be loaded — your account starts on Free. ' : 'Every account starts on Free. ') + '<a href="/pricing" target="_blank" rel="noopener">Compare all plans</a>';
    else if (role === 'buyer') n.innerHTML = `After your account is created you go straight to secure payment for <b>${escHtml(p.name)}</b>. <a href="/pricing" target="_blank" rel="noopener">Compare plans</a>`;
    else n.innerHTML = `Your account starts on Free. Once we verify your RERA number you can pay for <b>${escHtml(p.name)}</b> from <b>My plan</b>. <a href="/pricing" target="_blank" rel="noopener">Compare plans</a>`;
  }
  if (byId('su-plan-tiles')) byId('su-plan-tiles').addEventListener('change', planNote);

  let mode = 'signup';
  const currentRole = () => (document.querySelector('#roleTiles input:checked') || {}).value || 'buyer';
  if (!OTP_ON) applyOtpOff();
  function renderSide() {
    const role = currentRole(), r = ROLES[role], isIn = mode === 'signin';
    byId('sideTitle').textContent = isIn ? 'Welcome back to Mappingg' : r.side[0];
    byId('sideSub').textContent = isIn ? 'Sign in with the account type you registered with.' : r.side[1];
    byId('benefitsTitle').textContent = `${isIn ? 'Your' : 'What you get as a'} ${ROLE_LABEL[role]}${isIn ? ' access' : ''}`;
    byId('benefitsList').innerHTML = r.items.map((t, i) => `<li style="animation-delay:${i * 40}ms"><i class="fas fa-check"></i>${t}</li>`).join('');
    signupForm.querySelectorAll('.role-fields').forEach(fs => { const on = fs.dataset.for === role; fs.hidden = !on; fs.disabled = !on; });
    if (!isIn) { renderPlans(); loadPlans(); }
    signupLabel();
    byId('signinBtn').textContent = `Sign in as ${ROLE_LABEL[role]}`;
    byId('verifyNote').hidden = role === 'buyer';
    // "Create account with WhatsApp OTP" (just a number + code) is for buyers only.
    if (byId('su-quick')) byId('su-quick').hidden = role !== 'buyer' || !OTP_ON;
    // Without WhatsApp codes buyers can leave the email out (mobile + password is enough).
    const mailOptional = !OTP_ON && role === 'buyer';
    if (byId('su-email')) byId('su-email').required = !mailOptional;
    const mailLbl = document.querySelector('label[for="su-email"]');
    if (mailLbl) mailLbl.innerHTML = mailOptional ? 'Email <small>(optional)</small>' : 'Email';
    // Only buyers can skip everything but name, number, email and password.
    if (byId('su-req-note')) byId('su-req-note').textContent = role === 'buyer'
      ? (OTP_ON ? 'Your name, WhatsApp number, email and a password — we’ll send a 6-digit code on WhatsApp to verify your number.'
        : 'Just your name, mobile number and a password. Email is optional.')
      : 'All fields are needed so we can verify your RERA details.';
  }

  function openModal(which, role, reason, plan) {
    mode = which;
    // Opened by the visitor (or a deep link): the timed sign-in popup is not needed this visit.
    try { sessionStorage.setItem('mg-signin-prompted', '1'); } catch (e) {}
    if (plan) wantPlan = String(plan).slice(0, 40);
    const pickRole = role || (which === 'signup' ? 'buyer' : null);
    if (pickRole) { const r = document.querySelector(`#roleTiles input[value="${pickRole}"]`); if (r) r.checked = true; }
    const isIn = which === 'signin';
    tabs.forEach(t => t.classList.toggle('active', t.dataset.tab === which));
    signinForm.classList.toggle('is-active', isIn); signupForm.classList.toggle('is-active', !isIn);
    if (forgotForm) forgotForm.classList.remove('is-active');
    if (byId('waLoginForm')) byId('waLoginForm').classList.remove('is-active');
    successView.classList.remove('is-active'); byId('roleBlock').hidden = false; byId('authTabs').hidden = false;
    // Phones use the mobile mockup's wording (app/mobile-home.css styles that screen).
    const phone = window.matchMedia('(max-width: 720px)').matches;
    byId('modalTitle').textContent = phone ? (isIn ? 'Welcome Back' : 'Create Your Account')
      : isIn ? 'Sign in' : (currentRole() === 'buyer' ? 'Explore every project' : 'Create your account');
    byId('modalSub').textContent = reason || (phone
      ? (isIn ? 'Sign in to continue your property search and saved preferences.' : 'Get a personalized experience, save projects, compare & more.')
      : (isIn ? 'Choose your account type, then sign in.' : 'Takes less than a minute.'));
    renderSide();
    modal.classList.add('is-open'); document.body.style.overflow = 'hidden';
    // Hides the cookie banner while the modal is open so it can't cover the submit button.
    document.body.classList.add('mpg-auth-open');
    // "How to use Mappingg" video in the side panel: plays muted while the modal is open
    // (not with reduced motion — then it waits for a tap on its controls).
    // The 4 MB file is fetched only when its panel is actually on screen (the
    // phone layout hides it) and the visitor hasn't asked to save data.
    var vid = byId('authVideo');
    var saveData = false;
    try { saveData = !!(navigator.connection && navigator.connection.saveData); } catch (e) {}
    // Phones never autoplay it: they keep the poster and play on tap (controls).
    var wide = window.matchMedia('(min-width: 721px)').matches;
    if (vid && wide && vid.offsetParent !== null && vid.getClientRects().length && !saveData) {
      vid.preload = 'auto';
      try { if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) { var p = vid.play(); if (p && p.catch) p.catch(function () {}); } } catch (e) {}
    }
  }
  function closeModal() {
    modal.classList.remove('is-open'); document.body.style.overflow = ''; document.body.classList.remove('mpg-auth-open');
    var vid = byId('authVideo'); if (vid) vid.pause();
  }
  __cleanups.push(() => document.body.classList.remove('mpg-auth-open'));
  document.querySelectorAll('#roleTiles input').forEach(r => r.addEventListener('change', renderSide));
  tabs.forEach(t => t.addEventListener('click', () => openModal(t.dataset.tab)));
  // Wired once per button: a second run of this script over the same markup (React
  // Strict Mode re-mounts in development) would otherwise flip it twice per tap.
  document.querySelectorAll('.pass-toggle:not([data-wired])').forEach(b => (b.dataset.wired = '1', b).addEventListener('click', () => {
    const inp = b.previousElementSibling, show = inp.type === 'password';
    inp.type = show ? 'text' : 'password'; b.innerHTML = show ? '<i class="fas fa-eye-slash"></i>' : '<i class="fas fa-eye"></i>';
  }));
  function success(u, isNew) {
    setUser(u);
    signinForm.classList.remove('is-active'); signupForm.classList.remove('is-active'); successView.classList.add('is-active');
    byId('roleBlock').hidden = true; byId('authTabs').hidden = true;
    byId('modalTitle').textContent = isNew ? 'Account created' : 'Signed in';
    byId('modalSub').textContent = ROLE_LABEL[u.role];
    byId('successTitle').textContent = `${isNew ? 'Welcome' : 'Welcome back'}, ${u.name.split(' ')[0]}!`;
    byId('successSub').textContent = u.verified ? 'The live map is unlocked — tap any pin to explore.' : 'The live map is unlocked. We’ll verify your RERA number on MahaRERA shortly for full developer or partner access.';
  }
  // Registered with on() so a re-run of this script never leaves a second
  // submit handler bound to the same form (that sent duplicate requests).
  if (signinForm) on(signinForm, 'submit', e => {
    e.preventDefault(); if (!signinForm.reportValidity()) return;
    const email = byId('si-email').value.trim().toLowerCase();
    const password = byId('si-pass').value;
    const btn = byId('signinBtn'); const label = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'Signing in…'; }
    // Real authentication against the server (MongoDB + JWT). A valid account —
    // e.g. the super-admin — is sent to the admin dashboard.
    fetch('/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
      body: JSON.stringify({ email: email, password: password }),
    }).then(r => r.json().then(b => ({ ok: r.ok, b }))).then(({ ok, b }) => {
      if (btn) { btn.disabled = false; btn.textContent = label; }
      if (ok && b.user) {
        setUser({ name: b.user.name || b.user.email, email: b.user.email, role: b.user.role, verified: b.user.verified });
        toast(b.redirect === '/map' ? 'Signed in — opening the live map…' : 'Signed in — opening your dashboard…', 'fa-circle-check');
        // Staff → /s-admin, buyers → /map, developers and partners → /dashboard.
        window.location.href = b.redirect || '/dashboard';
      } else {
        toast((b.error && b.error.message) || 'Invalid login credentials', 'fa-triangle-exclamation');
      }
    }).catch(() => {
      if (btn) { btn.disabled = false; btn.textContent = label; }
      toast('Network error — please try again', 'fa-triangle-exclamation');
    });
  });
  // Phone field: digits only (max 10), flag + code shown on the code button,
  // and a live "7/10" → ✓ counter. box.__sync() refreshes it after a reset.
  function mgWirePhone(box){
    if(!box || box.__sync) return;
    const sel = box.querySelector('select'), inp = box.querySelector('input[type="tel"]');
    const img = box.querySelector('.phone-cc img'), codeEl = box.querySelector('.phone-cc-code');
    const isoEl = box.querySelector('.phone-iso'), cnt = box.querySelector('.phone-count');
    const isoOf = (f)=> Array.from(f || '').map((ch)=> ch.codePointAt(0) - 0x1F1E6).filter((n)=> n >= 0 && n < 26).map((n)=> String.fromCharCode(97 + n)).join('');
    if(img) img.addEventListener('error', ()=> box.classList.add('no-flag'));
    const sync = ()=>{
      const d = inp.value.replace(/\D/g, '').slice(0, 10);
      if(d !== inp.value) inp.value = d;
      const opt = sel.options[sel.selectedIndex];
      const iso = isoOf(opt ? opt.textContent.trim().split(/\s+/)[0] : '');
      if(codeEl) codeEl.textContent = sel.value;
      if(isoEl) isoEl.textContent = iso.toUpperCase() || '—';
      if(img && iso && img.dataset.iso !== iso){ img.dataset.iso = iso; box.classList.remove('no-flag'); img.src = 'https://flagcdn.com/' + iso + '.svg'; }
      if(!iso) box.classList.add('no-flag');
      const n = d.length;
      box.classList.toggle('is-empty', !n);
      box.classList.toggle('is-ok', n === 10);
      box.classList.toggle('is-partial', n > 0 && n < 10);
      if(cnt) cnt.textContent = n === 10 ? '✓' : n + '/10';
    };
    // The full country list is swapped in from <template id="mpg-cc-options">
    // just before the dropdown first opens (keeps ~220 <option>s out of the DOM).
    const fill = ()=>{
      const t = document.getElementById('mpg-cc-options');
      if(!t || sel.options.length > 1) return;
      const v = sel.value; sel.innerHTML = t.innerHTML; sel.value = v;
    };
    ['pointerdown', 'touchstart', 'focus', 'keydown'].forEach((e)=> sel.addEventListener(e, fill, { passive: true }));
    inp.addEventListener('input', sync);
    sel.addEventListener('change', sync);
    box.__sync = sync;
    sync();
  }
  document.querySelectorAll('.phone-in').forEach(mgWirePhone);
  let signingUp = false;
  // WhatsApp verification codes: the server returns a signed ticket that goes
  // back with the code (see /api/auth/otp).
  const phoneOf = (inputId, codeId) => {
    const digits = ((byId(inputId) && byId(inputId).value) || '').replace(/\D/g, '');
    return digits.length === 10 ? (((byId(codeId) && byId(codeId).value) || '+91') + ' ' + digits) : '';
  };
  const suOtp = { ticket: '', key: '' };
  // Sign-up button: step 1 sends a WhatsApp code, step 2 ("Verify & create account") checks it.
  function signupLabel(text) {
    const b = byId('signupBtn'); if (!b) return;
    b.textContent = text || ROLES[currentRole()].cta;
  }
  function resetSignupCode() {
    suOtp.ticket = ''; suOtp.key = '';
    if (byId('su-otp-block')) byId('su-otp-block').hidden = true;
    if (byId('su-otp')) byId('su-otp').value = '';
  }
  function requestCode(body) {
    return fetch('/api/auth/otp', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
      body: JSON.stringify(body),
    }).then(r => r.json().then(b => ({ ok: r.ok, b }))).then(({ ok, b }) => {
      if (ok && b.data && b.data.ticket) return b.data;
      throw new Error((b.error && b.error.message) || 'Could not send the code');
    }, () => { throw new Error('Network error — please try again'); });
  }
  function sendSignupCode(email, mobile, name) {
    const btn = byId('signupBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Sending code…'; }
    signingUp = true;
    requestCode({ email, mobile, name, purpose: 'signup' }).then(d => {
      suOtp.ticket = d.ticket; suOtp.key = email + '|' + mobile;
      byId('su-otp-block').hidden = false;
      byId('su-otp-hint').textContent = 'We sent a 6-digit code on WhatsApp to ' + d.to + '.';
      byId('su-otp').focus();
      toast('Code sent on WhatsApp to ' + d.to, 'fa-check');
      if (btn) btn.textContent = 'Verify & create account';
    }).catch(err => {
      toast(err.message, 'fa-triangle-exclamation');
      signupLabel();
    }).then(() => { signingUp = false; if (btn) btn.disabled = false; });
  }
  ['su-email', 'su-phone', 'su-phone-code'].forEach(id => {
    if (byId(id)) byId(id).addEventListener(id === 'su-phone-code' ? 'change' : 'input', () => { if (suOtp.ticket) { resetSignupCode(); signupLabel(); } });
  });
  if (byId('su-otp-resend')) byId('su-otp-resend').addEventListener('click', e => {
    e.preventDefault(); if (signingUp) return;
    const mail = (byId('su-email').value || '').trim().toLowerCase(), mobile = phoneOf('su-phone', 'su-phone-code');
    if (mail && mobile) sendSignupCode(mail, mobile, (byId('su-name').value || '').trim());
  });
  if (signupForm) on(signupForm, 'submit', e => {
    e.preventDefault(); if (signingUp || !signupForm.reportValidity()) return;
    const role = currentRole(), fd = Object.fromEntries(new FormData(signupForm));
    // Only the active role's fieldset is enabled, so fd holds just that role's extras.
    const { name, email, mobile: _digits, password: _pass, ...profile } = fd;
    // WhatsApp: country code (default +91) + exactly 10 digits → "+91 9876543210".
    const mobile = phoneOf('su-phone', 'su-phone-code');
    if (!mobile) { toast('Please enter a valid 10-digit mobile number', 'fa-triangle-exclamation'); byId('su-phone') && byId('su-phone').focus(); return; }
    const mail = (email || '').trim().toLowerCase();
    if ((byId('su-pass').value || '').length < 8) { toast('Choose a password of at least 8 characters', 'fa-triangle-exclamation'); byId('su-pass').focus(); return; }
    // Step 1: WhatsApp a 6-digit code. Step 2 (same button): create the account with it.
    // With codes paused the account is created straight away.
    if (OTP_ON && (!suOtp.ticket || suOtp.key !== mail + '|' + mobile)) { sendSignupCode(mail, mobile, (name || '').trim()); return; }
    const otp = OTP_ON ? (byId('su-otp').value || '').replace(/\D/g, '') : '';
    if (OTP_ON && otp.length !== 6) { toast('Enter the 6-digit code we sent on WhatsApp', 'fa-triangle-exclamation'); byId('su-otp').focus(); return; }
    const btn = byId('signupBtn'); const label = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.textContent = 'Creating account…'; }
    signingUp = true;
    fetch('/api/auth/signup', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
      body: JSON.stringify({ role, name: (name || '').trim(), email: mail, mobile, password: byId('su-pass').value, profile, otp, ticket: suOtp.ticket }),
    }).then(r => r.json().then(b => ({ ok: r.ok, b }))).then(({ ok, b }) => {
      signingUp = false; if (btn) { btn.disabled = false; btn.innerHTML = label; }
      if (ok && b.user) {
        resetSignupCode();
        success({ name: b.user.name || 'there', email: b.user.email, role: b.user.role, verified: b.user.verified }, true);
        // A paid plan picked on the form: buyers go straight to its checkout; developers /
        // channel partners are told to pay after RERA verification (their plan page opens then).
        const paid = chosenPlan();
        let next = b.redirect || '/dashboard';
        if (paid && b.user.role === 'buyer') next = '/dashboard/buyer/subscription?plan=' + encodeURIComponent(paid.code);
        else if (paid && b.user.role !== 'buyer' && byId('successSub')) {
          byId('successSub').textContent = `You picked ${paid.name}. We’ll verify your RERA number shortly — then open My plan to activate it. Until then you’re on the Free plan.`;
        }
        setTimeout(() => { window.location.href = next; }, paid && b.user.role !== 'buyer' ? 2600 : 900);
      } else {
        toast((b.error && b.error.message) || 'Could not create your account', 'fa-triangle-exclamation');
      }
    }).catch(() => {
      signingUp = false; if (btn) { btn.disabled = false; btn.innerHTML = label; }
      toast('Network error — please try again', 'fa-triangle-exclamation');
    });
  });
  /* ---------- Side forms (WhatsApp sign-in, forgot password) ---------- */
  const waLoginForm = byId('waLoginForm');
  function showSideForm(form, title, sub) {
    [signinForm, signupForm, successView, forgotForm, waLoginForm].forEach(f => f && f.classList.remove('is-active'));
    form.classList.add('is-active');
    byId('roleBlock').hidden = true; byId('authTabs').hidden = true;
    byId('modalTitle').textContent = title; byId('modalSub').textContent = sub;
  }
  /* ---------- Sign in with a WhatsApp code ---------- */
  // Two modes: 'login' (Sign in with WhatsApp OTP) and 'quick' (Create account
  // with WhatsApp OTP: signs in, or creates a buyer account with just the number —
  // the rest is asked later on the live map; see /api/auth/otp-quick).
  const wa = { ticket: '', mobile: '', busy: false, mode: 'login' };
  function openWaLogin(mode) {
    wa.mode = mode === 'quick' ? 'quick' : 'login';
    const quick = wa.mode === 'quick';
    showSideForm(waLoginForm, quick ? 'Create account with WhatsApp' : 'Sign in with WhatsApp', 'We’ll send a 6-digit code to your WhatsApp.');
    byId('wa-intro').textContent = quick
      ? 'Enter your WhatsApp number — we’ll send a 6-digit code. That’s all you need to get started.'
      : 'Enter the WhatsApp number on your account — we’ll send you a 6-digit code to sign in.';
    byId('wa-back-label').textContent = quick ? 'Back to sign-up' : 'Sign in with password';
    wa.ticket = ''; byId('wa-otp-block').hidden = true; byId('wa-otp').value = ''; byId('waLoginBtn').textContent = 'Send code on WhatsApp';
    byId('wa-phone').focus();
  }
  function sendLoginCode() {
    const mobile = phoneOf('wa-phone', 'wa-phone-code');
    if (!mobile) { toast('Please enter a valid 10-digit mobile number', 'fa-triangle-exclamation'); byId('wa-phone').focus(); return; }
    const btn = byId('waLoginBtn'); wa.busy = true; btn.disabled = true; btn.textContent = 'Sending code…';
    requestCode({ mobile, purpose: wa.mode }).then(d => {
      wa.ticket = d.ticket; wa.mobile = mobile;
      byId('wa-otp-block').hidden = false;
      byId('wa-otp-hint').textContent = 'Code sent on WhatsApp to ' + d.to + '.';
      byId('wa-otp').focus();
      toast('Code sent on WhatsApp to ' + d.to, 'fa-check');
      btn.textContent = wa.mode === 'quick' ? 'Verify & continue' : 'Verify & sign in';
    }).catch(err => { toast(err.message, 'fa-triangle-exclamation'); btn.textContent = 'Send code on WhatsApp'; })
      .then(() => { wa.busy = false; btn.disabled = false; });
  }
  if (waLoginForm) {
    byId('waLoginLink').addEventListener('click', e => { e.preventDefault(); openWaLogin('login'); });
    if (byId('quickWaBtn')) byId('quickWaBtn').addEventListener('click', e => { e.preventDefault(); openWaLogin('quick'); });
    byId('wa-back').addEventListener('click', e => { e.preventDefault(); openModal(wa.mode === 'quick' ? 'signup' : 'signin'); });
    byId('wa-resend').addEventListener('click', e => { e.preventDefault(); if (!wa.busy) sendLoginCode(); });
    ['wa-phone', 'wa-phone-code'].forEach(id => byId(id).addEventListener(id === 'wa-phone' ? 'input' : 'change', () => {
      if (wa.ticket) { wa.ticket = ''; byId('wa-otp-block').hidden = true; byId('waLoginBtn').textContent = 'Send code on WhatsApp'; }
    }));
    on(waLoginForm, 'submit', e => {
      e.preventDefault(); if (wa.busy) return;
      if (!wa.ticket) { sendLoginCode(); return; }
      const otp = (byId('wa-otp').value || '').replace(/\D/g, '');
      if (otp.length !== 6) { toast('Enter the 6-digit code we sent on WhatsApp', 'fa-triangle-exclamation'); byId('wa-otp').focus(); return; }
      const btn = byId('waLoginBtn'); wa.busy = true; btn.disabled = true; btn.textContent = 'Signing in…';
      fetch(wa.mode === 'quick' ? '/api/auth/otp-quick' : '/api/auth/otp-login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ mobile: wa.mobile, otp, ticket: wa.ticket }),
      }).then(r => r.json().then(b => ({ ok: r.ok, b }))).then(({ ok, b }) => {
        if (ok && b.user) {
          wa.ticket = '';
          waLoginForm.classList.remove('is-active');
          success({ name: b.user.name || 'there', email: b.user.email, role: b.user.role, verified: b.user.verified }, !!b.created);
          setTimeout(() => { window.location.href = b.redirect || '/dashboard'; }, 900);
        } else toast((b.error && b.error.message) || 'Could not sign you in', 'fa-triangle-exclamation');
      }).catch(() => toast('Network error — please try again', 'fa-triangle-exclamation'))
        .then(() => { wa.busy = false; btn.disabled = false; if (wa.ticket) btn.textContent = wa.mode === 'quick' ? 'Verify & continue' : 'Verify & sign in'; });
    });
  }
  /* ---------- Forgot password: WhatsApp code → new password ---------- */
  const fp = { ticket: '', id: null, busy: false };
  function openForgot() {
    showSideForm(forgotForm, 'Reset your password', 'We’ll send a 6-digit code to your WhatsApp.');
    fp.ticket = ''; byId('fp-step2').hidden = true; byId('forgotBtn').textContent = 'Send code on WhatsApp';
    byId('fp-otp').value = ''; byId('fp-pass').value = '';
    byId('fp-phone').focus();
  }
  // The account's WhatsApp number: country code + 10 digits.
  function resetIdentity() {
    const mobile = phoneOf('fp-phone', 'fp-phone-code');
    return mobile ? { mobile } : null;
  }
  function sendResetCode() {
    const id = resetIdentity();
    if (!id) { toast('Enter your 10-digit WhatsApp number', 'fa-triangle-exclamation'); byId('fp-phone').focus(); return; }
    const btn = byId('forgotBtn'); fp.busy = true; btn.disabled = true; btn.textContent = 'Sending code…';
    requestCode(Object.assign({ purpose: 'reset' }, id)).then(d => {
      fp.ticket = d.ticket; fp.id = id;
      byId('fp-step2').hidden = false;
      byId('fp-otp-hint').textContent = 'Code sent on WhatsApp to ' + d.to + '.';
      byId('fp-otp').focus();
      toast('Code sent on WhatsApp to ' + d.to, 'fa-check');
      btn.textContent = 'Set new password';
    }).catch(err => { toast(err.message, 'fa-triangle-exclamation'); btn.textContent = 'Send code on WhatsApp'; })
      .then(() => { fp.busy = false; btn.disabled = false; });
  }
  if (forgotForm) {
    byId('forgotLink').addEventListener('click', e => {
      e.preventDefault();
      // Resetting needs a WhatsApp code: while those are paused, people contact the team.
      if (!OTP_ON) { toast('Password reset by WhatsApp code is paused right now — please contact us and we’ll help you sign in.', 'fa-circle-info'); return; }
      openForgot();
    });
    byId('fp-back').addEventListener('click', e => { e.preventDefault(); openModal('signin'); });
    byId('fp-resend').addEventListener('click', e => { e.preventDefault(); if (!fp.busy) sendResetCode(); });
    ['fp-phone', 'fp-phone-code'].forEach(id => byId(id).addEventListener(id === 'fp-phone-code' ? 'change' : 'input', () => { if (fp.ticket) { fp.ticket = ''; byId('fp-step2').hidden = true; byId('forgotBtn').textContent = 'Send code on WhatsApp'; } }));
    on(forgotForm, 'submit', e => {
      e.preventDefault(); if (fp.busy) return;
      if (!fp.ticket) { sendResetCode(); return; }
      const otp = (byId('fp-otp').value || '').replace(/\D/g, ''), password = byId('fp-pass').value;
      if (otp.length !== 6) { toast('Enter the 6-digit code we sent on WhatsApp', 'fa-triangle-exclamation'); byId('fp-otp').focus(); return; }
      if (password.length < 8) { toast('Use at least 8 characters for the new password', 'fa-triangle-exclamation'); byId('fp-pass').focus(); return; }
      const btn = byId('forgotBtn'); fp.busy = true; btn.disabled = true; btn.textContent = 'Saving…';
      fetch('/api/auth/reset-password', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify(Object.assign({ otp, ticket: fp.ticket, password }, fp.id)),
      }).then(r => r.json().then(b => ({ ok: r.ok, b }))).then(({ ok, b }) => {
        if (ok) {
          toast('Password changed — sign in with your new password', 'fa-circle-check');
          const mail = (b.data && b.data.email) || ''; fp.ticket = '';
          openModal('signin'); byId('si-email').value = mail; byId('si-pass').value = ''; byId('si-pass').focus();
        } else toast((b.error && b.error.message) || 'Could not reset the password', 'fa-triangle-exclamation');
      }).catch(() => toast('Network error — please try again', 'fa-triangle-exclamation'))
        .then(() => { fp.busy = false; btn.disabled = false; if (fp.ticket) btn.textContent = 'Set new password'; });
    });
  }
  document.querySelectorAll('.open-signin').forEach(b => b.addEventListener('click', e => { e.preventDefault(); openModal('signin'); }));
  document.querySelectorAll('.open-signup').forEach(b => b.addEventListener('click', e => {
    e.preventDefault();
    const u = getUser();
    if (u) { if (u.role === 'developer' || b.dataset.role !== 'developer') openLiveMap(); else toast('Listing projects needs a Developer / Builder account', 'fa-circle-info'); return; }
    openModal('signup', b.dataset.role);
  }));
  if (byId('successClose')) byId('successClose').addEventListener('click', closeModal);
  if (byId('successOpen')) byId('successOpen').addEventListener('click', () => { closeModal(); openLiveMap(); });
  if (byId('modalClose')) byId('modalClose').addEventListener('click', closeModal);
  if (modal) modal.addEventListener('click', e => { if (e.target === modal) closeModal(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && modal && modal.classList.contains('is-open')) closeModal(); });
  if (byId('userBtn')) byId('userBtn').addEventListener('click', e => { e.stopPropagation(); byId('userMenu').classList.toggle('open'); });
  document.addEventListener('click', e => { if (byId('userChip') && !byId('userChip').contains(e.target)) byId('userMenu').classList.remove('open'); });
  if (byId('signOutBtn')) byId('signOutBtn').addEventListener('click', () => {
    fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    setUser(null); byId('userMenu').classList.remove('open'); toast('You’re signed out', 'fa-right-from-bracket');
  });
  applySession();
  // The server session is the source of truth; the localStorage copy only keeps
  // the map unlocked without a flash on load. Drop it if the session has expired.
  fetch('/api/auth/session', { credentials: 'same-origin' }).then(r => r.json()).then(b => {
    const s = b && b.session && b.session.user;
    if (b && b.otp === false && OTP_ON) applyOtpOff();
    setUser(s ? { name: s.name || s.email, email: s.email, role: s.role, verified: s.verified } : null);
    // Guests get the sign-in popup once per visit, 30 s after landing (Dec 2026).
    // It used to open after 1 s, which hid the page from visitors arriving from
    // Google (an intrusive interstitial) and loaded the modal's video on every visit;
    // after 30 s they have seen the page first. The Sign in / Sign up buttons, the
    // free-projects limit on the map and ?signin=1 links still open it at once.
    if (!s) promptSignIn();
  }).catch(() => {});

  // Once per visit (sessionStorage), SIGNIN_PROMPT_MS after landing on the home page,
  // never inside an iframe and never over a modal that is already open.
  const PROMPTED_KEY = 'mg-signin-prompted';
  const SIGNIN_PROMPT_MS = 30000;
  function promptSignIn() {
    try { if (window.self !== window.top) return; } catch (e) { return; }
    try { if (sessionStorage.getItem(PROMPTED_KEY)) return; } catch (e) { /* private mode: still once per page load */ }
    const t = setTimeout(function () {
      if (!modal || !document.contains(modal) || getUser() || modal.classList.contains('is-open')) return;
      try { if (sessionStorage.getItem(PROMPTED_KEY)) return; } catch (e) {}
      openModal('signin', null, 'Sign in, or create a free account, to explore every project on the live map.');
    }, SIGNIN_PROMPT_MS);
    __cleanups.push(() => clearTimeout(t));
  }

  // The shared <SiteHeader/> lives outside this markup; it asks us to open the
  // auth modal via a window event instead of a class handler.
  on(window, 'mpg:open-signin', function () { openModal('signin'); });
  on(window, 'mpg:open-signup', function (e) { openModal('signup', e && e.detail && e.detail.role, null, e && e.detail && e.detail.plan); });

  // Deep-links: /?admin=1 (redirected from the gated admin) or /?signin=1 (Sign in
  // from another page's header) open the sign-in modal on load.
  try {
    var q = new URLSearchParams(location.search);
    if (q.get('signin') === '1' || q.get('signup') === '1' || q.get('admin') === '1') { try { sessionStorage.setItem(PROMPTED_KEY, '1'); } catch (e) {} }
    if (q.get('admin') === '1') openModal('signin', null, 'Sign in to open the admin dashboard.');
    else if (q.get('signin') === '1') openModal('signin');
    else if (q.get('signup') === '1') {
      // /?signup=1&role=developer|agent|buyer&plan=<code> — from the pricing page's plan buttons.
      var qRole = q.get('role'); if (!ROLES[qRole]) qRole = null;
      openModal('signup', qRole, null, q.get('plan'));
    }
    // Surface a failed Google sign-in (redirected back here by the OAuth callback).
    var oauthErr = q.get('error');
    if (oauthErr) {
      var messages = {
        google_not_configured: 'Google sign-in isn’t set up yet.',
        google_denied: 'Google sign-in was cancelled.',
        google_unverified: 'That Google account’s email isn’t verified.',
        oauth_state: 'Your sign-in session expired — please try again.',
        google_failed: 'Couldn’t sign in with Google — please try again.',
      };
      toast(messages[oauthErr] || 'Sign-in failed — please try again.', 'fa-triangle-exclamation');
    }
  } catch (e) {}

  // "Continue with Google" → hand off to the server-side OAuth start route,
  // which redirects to Google's consent screen (PKCE + state set there).
  // Both the Sign in and Create account forms have one; a new Google user is
  // created as a buyer (the callback never grants any other role).
  document.querySelectorAll('.btn-google').forEach(function (b) {
    on(b, 'click', function () {
      b.disabled = true;
      window.location.href = '/api/auth/google/start';
    });
  });
  // Coming back with the browser's Back button restores this page from cache
  // with the button still disabled — re-enable it.
  on(window, 'pageshow', function () {
    document.querySelectorAll('.btn-google').forEach(function (b) { b.disabled = false; });
  });

  /* ---------- Globe ---------- */
  // Builds the on-globe UI: zoom in/out buttons and a readable legend showing
  // which country has how many live projects (and the top areas within it).
  function buildGlobeOverlay(box, data) {
    if (!box) return;
    if (!document.getElementById('mpg-globe-css')) {
      const st = document.createElement('style');
      st.id = 'mpg-globe-css';
      st.textContent =
        '.globe-zoom{position:absolute;right:12px;top:50%;transform:translateY(-50%);display:flex;flex-direction:column;gap:6px;z-index:3}' +
        '.globe-zoom button{width:34px;height:34px;border:0;border-radius:10px;font-size:20px;font-weight:700;line-height:1;cursor:pointer;' +
        'background:rgba(255,255,255,.85);color:#0f5c47;box-shadow:0 2px 8px rgba(0,0,0,.18);backdrop-filter:blur(6px)}' +
        '.globe-zoom button:hover{background:#fff}' +
        '.globe-legend{display:flex;flex-direction:column;gap:4px;text-align:left}' +
        '.globe-legend .gl-row{display:flex;align-items:center;gap:7px;font-size:13px}' +
        '.globe-legend .gl-row b{font-weight:700}' +
        '.globe-legend .gl-n{margin-left:auto;font-weight:700;font-variant-numeric:tabular-nums}' +
        '.globe-legend .gl-where{font-size:11px;opacity:.75;margin-top:1px}';
      document.head.appendChild(st);
    }

    // Zoom buttons (wired to the 3D camera below, if three.js is present).
    box.querySelectorAll('.globe-zoom').forEach(n => n.remove());
    const zc = document.createElement('div');
    zc.className = 'globe-zoom';
    zc.innerHTML = '<button type="button" data-z="in" aria-label="Zoom in">+</button>' +
      '<button type="button" data-z="out" aria-label="Zoom out">−</button>';
    box.appendChild(zc);

    // Counts legend — replaces the static "India · Dubai soon" pill.
    const bottom = box.querySelector('.globe-bottom');
    if (bottom && data && Array.isArray(data.countries) && data.countries.length) {
      const rows = data.countries.slice(0, 3).map(c => {
        const where = (c.areas || []).slice(0, 4).map(a => a.name).join(' · ');
        return '<div class="gl-row"><span>' + c.flag + '</span><b>' + c.name + '</b>' +
          '<span class="gl-n">' + c.count + '</span></div>' +
          (where ? '<div class="gl-where">' + where + '</div>' : '');
      }).join('');
      bottom.innerHTML = '<span class="glass"><span class="globe-legend">' +
        '<div class="gl-row" style="opacity:.8"><b>' + data.total + ' live projects</b></div>' +
        rows + '</span></span>';
    }
  }

  (function () {
    const canvas = document.getElementById('globe-canvas');
    if (!canvas) return;
    const box = canvas.parentElement;

    // Real project counts injected by the server (app/page.tsx → #mpg-globe-data).
    // Shown as a readable legend + used to place markers. Falls back to a
    // decorative set of cities when there is no data.
    let GLOBE = null;
    try {
      const el = document.getElementById('mpg-globe-data');
      if (el) GLOBE = JSON.parse(el.textContent || 'null');
    } catch (e) { /* ignore malformed data */ }
    buildGlobeOverlay(box, GLOBE);

    // three.js loads in parallel with this script (LandingClient) — the nav, sign-in
    // and scroll reveals never wait for it. The globe starts whenever it arrives.
    const startGlobe = () => {
    if (!window.THREE || !canvas.isConnected) return; // counts still show above; only the 3D globe needs three.js
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, box.clientWidth / box.clientHeight, 0.1, 1000);
    const ZMIN = 1.5, ZMAX = 6;
    let zTarget = 3.2;
    camera.position.set(0, 0, zTarget);
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    const size = () => {
      camera.aspect = box.clientWidth / box.clientHeight; camera.updateProjectionMatrix();
      renderer.setSize(box.clientWidth, box.clientHeight, false);
    };
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2)); size();

    const L = new THREE.TextureLoader();
    // Self-hosted, right-sized copies of three.js's example planet textures (the
    // globe renders at a few hundred px; the 2048px originals hot-linked from
    // raw.githubusercontent.com were ~1.3 MB and outside our control).
    const base = '/img/globe/';
    const group = new THREE.Group(); scene.add(group);
    group.add(new THREE.Mesh(new THREE.SphereGeometry(1, 128, 128), new THREE.MeshPhongMaterial({
      map: L.load(base + 'earth_atmos_1024.jpg'), specularMap: L.load(base + 'earth_specular_1024.jpg'),
      normalMap: L.load(base + 'earth_normal_1024.jpg'), specular: new THREE.Color(0x3a6a5a), shininess: 22
    })));
    const clouds = new THREE.Mesh(new THREE.SphereGeometry(1.008, 96, 96),
      new THREE.MeshPhongMaterial({ map: L.load(base + 'earth_clouds_512.png'), transparent: true, opacity: .35, depthWrite: false }));
    group.add(clouds);
    scene.add(new THREE.Mesh(new THREE.SphereGeometry(1.16, 96, 96), new THREE.ShaderMaterial({
      vertexShader: 'varying vec3 n; void main(){ n=normalize(normalMatrix*normal); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
      fragmentShader: 'varying vec3 n; void main(){ float i=pow(0.62-dot(n,vec3(0,0,1)),2.6); vec3 c=mix(vec3(.55,.75,.95),vec3(.80,.90,1.0),i); gl_FragColor=vec4(c,1.)*i*1.1; }',
      blending: THREE.AdditiveBlending, side: THREE.BackSide, transparent: true, depthWrite: false
    })));
    scene.add(new THREE.AmbientLight(0xffffff, 1.1));
    const sun = new THREE.DirectionalLight(0xfff3dc, 1.9); sun.position.set(5, 3, 5); scene.add(sun);

    const v3 = (lat, lon, r) => {
      const p = (90 - lat) * Math.PI / 180, t = (lon + 180) * Math.PI / 180;
      return new THREE.Vector3(-(r * Math.sin(p) * Math.cos(t)), r * Math.cos(p), r * Math.sin(p) * Math.sin(t));
    };
    // Marker per country, sized bigger for the country with the most projects.
    // Falls back to a decorative spread of Indian metros + Dubai when no data.
    let places;
    if (GLOBE && Array.isArray(GLOBE.countries) && GLOBE.countries.length) {
      const max = Math.max.apply(null, GLOBE.countries.map(c => c.count));
      places = GLOBE.countries.map(c => ({ lat: c.lat, lon: c.lon, f: c.count >= max }));
    } else {
      places = [
        { lat: 18.5204, lon: 73.8567, f: true },
        { lat: 19.076, lon: 72.8777, f: true },
        { lat: 25.2048, lon: 55.2708, f: true },
        { lat: 28.6139, lon: 77.209 }, { lat: 12.9716, lon: 77.5946 },
        { lat: 13.0827, lon: 80.2707 }, { lat: 17.385, lon: 78.4867 }, { lat: 22.5726, lon: 88.3639 }
      ];
    }
    const rings = [];
    places.forEach(c => {
      const pos = v3(c.lat, c.lon, 1.008), col = c.f ? 0xd0613b : 0x0f5c47;
      const dot = new THREE.Mesh(new THREE.SphereGeometry(c.f ? .022 : .013, 20, 20), new THREE.MeshBasicMaterial({ color: col }));
      dot.position.copy(pos); group.add(dot);
      const ring = new THREE.Mesh(new THREE.RingGeometry(c.f ? .038 : .024, c.f ? .055 : .035, 40),
        new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: .6, side: THREE.DoubleSide }));
      ring.position.copy(pos); ring.lookAt(0, 0, 0); group.add(ring); rings.push(ring);
    });
    // Arc between the two biggest locations (decorative "reach" line).
    if (places.length >= 2) {
      const a = v3(places[0].lat, places[0].lon, 1.01), b = v3(places[1].lat, places[1].lon, 1.01);
      const mid = a.clone().add(b).multiplyScalar(.5).normalize().multiplyScalar(1.28);
      const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
      group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(curve.getPoints(60)),
        new THREE.LineBasicMaterial({ color: 0x0f5c47, transparent: true, opacity: .9 })));
    }

    let ty = (70 + 180) * Math.PI / 180, tx = .3, cy = ty, cx = tx;
    let drag = false, prev = { x: 0, y: 0 }, vel = { x: 0, y: 0 }, auto = true, idle;
    const start = (x, y) => { drag = true; auto = false; clearTimeout(idle); prev = { x, y }; };
    const move = (x, y) => { if (!drag) return; vel.y = (x - prev.x) * .005; vel.x = (y - prev.y) * .005; prev = { x, y }; };
    const end = () => { if (!drag) return; drag = false; idle = setTimeout(() => auto = true, 2000); };
    canvas.addEventListener('mousedown', e => start(e.clientX, e.clientY));
    on(window, 'mousemove', e => move(e.clientX, e.clientY));
    on(window, 'mouseup', end);
    canvas.addEventListener('touchstart', e => start(e.touches[0].clientX, e.touches[0].clientY), { passive: true });
    on(window, 'touchmove', e => move(e.touches[0].clientX, e.touches[0].clientY), { passive: true });
    on(window, 'touchend', end);

    /* ---------- Zoom (wheel + on-screen buttons), like a real map ---------- */
    const clampZ = z => Math.max(ZMIN, Math.min(ZMAX, z));
    const zoomBy = d => { zTarget = clampZ(zTarget + d); auto = false; clearTimeout(idle); idle = setTimeout(() => auto = true, 2500); };
    canvas.addEventListener('wheel', e => { e.preventDefault(); zoomBy(e.deltaY > 0 ? 0.3 : -0.3); }, { passive: false });
    // Pinch-to-zoom on touch devices.
    let pinch = 0;
    canvas.addEventListener('touchmove', e => {
      if (e.touches.length !== 2) return;
      const dx = e.touches[0].clientX - e.touches[1].clientX, dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      if (pinch) zoomBy((pinch - dist) * 0.01);
      pinch = dist;
    }, { passive: true });
    canvas.addEventListener('touchend', () => { pinch = 0; }, { passive: true });
    const zc = box.querySelector('.globe-zoom');
    if (zc) {
      zc.querySelector('[data-z="in"]').addEventListener('click', () => zoomBy(-0.6));
      zc.querySelector('[data-z="out"]').addEventListener('click', () => zoomBy(0.6));
    }

    // The loop stops when this run is torn down (next navigation) or when the
    // canvas is detached from the DOM — otherwise old loops would pile up and
    // keep rendering to orphaned canvases, degrading performance.
    let __globeStop = false;
    __cleanups.push(() => { __globeStop = true; });
    // Only animate while the globe is on screen: a continuous WebGL loop for a
    // scrolled-away hero kept the main thread (and phone batteries) busy.
    let globeVisible = true, looping = false;
    if ('IntersectionObserver' in window) {
      const vis = new IntersectionObserver((es) => {
        globeVisible = es[es.length - 1].isIntersecting;
        if (globeVisible && !looping) loop();
      });
      vis.observe(canvas);
      __cleanups.push(() => vis.disconnect());
    }
    loop();
    function loop() {
      if (__globeStop || !canvas.isConnected || !globeVisible) { looping = false; return; }
      looping = true;
      requestAnimationFrame(loop);
      if (drag) { cy += vel.y; cx = Math.max(-1.2, Math.min(1.2, cx + vel.x)); vel.x *= .93; vel.y *= .93; ty = cy; tx = cx; }
      else if (auto) { cy += .0011; cx += (tx - cx) * .02; }
      else { cx += (tx - cx) * .05; cy += (ty - cy) * .05; }
      group.rotation.set(cx, cy, 0); clouds.rotation.y += .0004;
      const t = Date.now() * .001;
      rings.forEach((r, i) => { const s = 1 + Math.sin(t * 2 + i * .9) * .28; r.scale.set(s, s, s); r.material.opacity = .6 * (2 - s); });
      camera.position.z += (zTarget - camera.position.z) * 0.1; // smooth zoom toward target
      renderer.render(scene, camera);
    }
    on(window, 'resize', size);
    };
    if (window.THREE) startGlobe();
    else window.__mpgStartGlobe = startGlobe;
  })();
})();
