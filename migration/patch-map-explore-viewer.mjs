// node migration/patch-map-explore-viewer.mjs [--check]
//
// Explore more viewer (2 Dec 2026): the project details panel shows Payment Plan, Floor
// Plans and Brochure (plus CP Ladder for channel partners; no 360° Tour) — tapping one opens the file
// right there in the card, in a small viewer with page number (1 / 12), zoom (− 100% +),
// "bigger view" (a large popup over the page — not full screen) and close. A page fills the
// box's width and scrolls by scroll bar, wheel, touch or mouse drag. PDFs are drawn with
// pdf.js, images shown as they are, Excel / CSV sheets as a table (SheetJS), Google Drive
// file / folder links in Drive's own preview. View only: no download or "open" link,
// no right-click / Ctrl+S / Ctrl+P.
//
// Who gets what (it replaces earlier patches — their marks are kept below so they stay
// "already applied"):
//   - brochure, floor plans and Payment Plan: everyone, signed in or not (view only) —
//     Payment Plan shows each plan's image (CLP schedule…) from the form's Payment plans rows,
//     its tooltip lists the plans with their details (no separate list);
//   - CP ladder: approved channel partners only (the server sends it only to them);
//   - nothing uploaded → the tile just says "on request" and does nothing.
//
// Idempotent: running it again on a patched file changes nothing.

import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'public/legacy/public-map.json';
const MARK = 'mgExploreViewer';
const check = process.argv.includes('--check');

const j = JSON.parse(readFileSync(FILE, 'utf8'));
if (j.scripts.some((s) => s.code && s.code.includes(MARK))) { console.log('[patch-map-explore-viewer] already applied — nothing to do'); process.exit(0); }
const idx = j.scripts.findIndex((s) => s.code && s.code.includes('mgCpDriveFolder'));
if (idx < 0) throw new Error('Run the earlier map patches first (patch-map-cp-drive-folder.mjs)');
let code = j.scripts[idx].code;

function swap(from, to) {
  const n = code.split(from).length - 1;
  if (n !== 1) throw new Error(`expected 1 match, found ${n}: ${from.slice(0, 80)}`);
  code = code.replace(from, () => to);
}

// 1. The tiles + an (empty) viewer under them.
const start = code.indexOf('    // Explore more: each opens the real file');
const end = code.indexOf('    const soldHtml', start);
if (start < 0 || end < 0) throw new Error('Explore more block not found');
code = code.slice(0, start) + `    // ${MARK}: Payment Plan / Floor Plans / Brochure open right here, in the card.
    // (Replaces mgCpProjectFiles, mgCpFilesNotAvailable and mgCpDriveFolder.)
    const cpFiles = brochureCanDownload();
    const drive = /^https:\\/\\//.test(d.driveFolder || '') ? d.driveFolder : '';
    // Payment plans (set in the project form): type, optional details and image — for everyone.
    const planRows = d.paymentPlans || [];
    const plans = d.paymentPlanTypes || [];
    const planPics = planRows.filter((r)=> r.image);
    d.views = {
      // Each plan's image (CLP schedule…), one after another in the viewer.
      pay: planPics.map((r)=> r.image),
      // Channel partners also get the CP ladder (commission slabs).
      lad: cpFiles ? (d.cpLadder || []).slice() : [],
      fp: d.floorPlans.length ? d.floorPlans.slice() : (drive ? [drive] : []),
      bro: d.brochure ? [d.brochure] : pin.has_brochure_file ? ['/api/brochure/' + encodeURIComponent(pin.id)] : (drive ? [drive] : []),
    };
    // The viewer's title names the plan of the image shown ("Payment Plan · CLP").
    d.viewNames = { pay: planPics.map((r)=> r.type || '') };
    // What each standard plan means.
    const PLAN_HINT = {
      'Construction Linked Plan (CLP)': 'Pay in instalments as construction reaches each stage',
      '20:80': '20% at booking, 80% at possession',
      '10:90': '10% at booking, 90% at possession',
      '25x4': '4 instalments of 25% each',
      '20x5': '5 instalments of 20% each',
      '10x10': '10 instalments of 10% each',
    };
    // Uploaded → opens in the viewer. Not uploaded → just "on request" (nothing happens on tap).
    const vTile = (k, icon, label, sub)=>{
      if(d.views[k].length) return '<button type="button" class="dp3-more ' + k + '" data-dp3-view="' + k + '" aria-expanded="false">' + DP_ICON[icon] + '<span>' + label + ' <small>' + esc(sub || 'Tap to view here') + '</small></span>' + DP_ICON.chev + '</button>';
      return '<div class="dp3-more ' + k + ' dv-off" aria-disabled="true">' + DP_ICON[icon] + '<span>' + label + ' <small>on request</small></span></div>';
    };
    // Payment Plan: opens the plan images; with types but no image it just lists them. The
    // plans and their details are in the tile's tooltip (no separate list under the tiles).
    const planTip = planRows.map((r)=> (r.type || 'Plan') + ((r.details || PLAN_HINT[r.type]) ? ' — ' + (r.details || PLAN_HINT[r.type]) : '')).join(' | ');
    const withTip = (html)=> planTip ? html.replace('class="dp3-more pay', 'title="' + esc(planTip) + '" class="dp3-more pay') : html;
    const payTile = withTip(planPics.length ? vTile('pay', 'plan', 'Payment Plan', plans.join(' · '))
      : plans.length ? '<div class="dp3-more pay dv-info">' + DP_ICON.plan + '<span>Payment Plan <small>' + esc(plans.join(' · ')) + '</small></span></div>'
      : vTile('pay', 'plan', 'Payment Plan'));
    const more = '<section class="dp3-sec"><h3>Explore more</h3><div class="dp3-more-grid ' + (cpFiles ? 'dv-g4' : 'dv-g3') + '">'
      + (cpFiles ? vTile('lad', 'plan', 'CP Ladder') : '')
      + payTile
      + vTile('fp', 'floorplan', 'Floor Plans')
      + vTile('bro', 'image', 'Brochure')
      + '</div>'
      + '<div class="dp3-viewer" hidden></div></section>';

` + code.slice(end);

// 1b. Keep the CP ladder from the full details (sent to channel partners only).
swap(
  `brochure: q.brochure || '', floorPlans: q.floorPlans || [],`,
  `brochure: q.brochure || '', floorPlans: q.floorPlans || [], cpLadder: q.cpLadder || [], paymentPlans: q.paymentPlans || [], paymentPlanTypes: q.paymentPlanTypes || [],`,
);

// 2. The viewer itself, wired with the rest of the panel.
swap(
  `    const fp = body.querySelector('[data-dp3-floorplans]');`,
  `    // ${MARK}: the in-card viewer.
    (function(){
      // A bigger-view popup left open from the last paint of the panel goes away.
      document.querySelectorAll('body > .dp3-viewer.dv-pop, body > .dv-backdrop').forEach((n)=> n.remove());
      const grid = body.querySelector('.dp3-more-grid'), viewer = body.querySelector('.dp3-viewer');
      if(!grid || !viewer || !d.views) return;
      if(!document.getElementById('mg-dv-css')){
        const st = document.createElement('style');
        st.id = 'mg-dv-css';
        st.textContent = [
          '.dp3-more-grid.dv-g3{grid-template-columns:repeat(3,minmax(0,1fr))}',
          '.dv-g3 .dp3-more{flex-direction:column;justify-content:center;text-align:center;gap:4px;min-height:74px;padding:8px 6px}',
          '.dv-g3 .dp3-more>svg:last-child{display:none}',
          // Channel partners: four tiles (CP Ladder too), two by two.
          '.dp3-more-grid.dv-g4{grid-template-columns:repeat(2,minmax(0,1fr))}',
          '.dv-g4 .dp3-more{flex-direction:column;justify-content:center;text-align:center;gap:4px;min-height:70px;padding:8px 6px}',
          '.dv-g4 .dp3-more>svg:last-child{display:none}',
          '.dp3-more.lad{background:#fbf3e6}.dp3-more.lad>svg:first-child{stroke:#a0651c}',
          '.dp3-more.dv-off{opacity:.6;cursor:default}.dp3-more.dv-off:hover,.dp3-more.dv-info:hover{border-color:#ece6d8}',
          '.dp3-more.dv-info{cursor:default}.dp3-more.dv-info small{color:#7a4a10;font-weight:600}',
          '.dp3-more[data-dp3-view].on{background:#6e1530!important;border-color:#6e1530;color:#fff;position:relative}',
          '.dp3-more[data-dp3-view].on>svg:first-child{stroke:#fff}',
          '.dp3-more[data-dp3-view].on small{color:#f3d9e0}',
          '.dp3-more[data-dp3-view].on::after{content:"";position:absolute;left:50%;bottom:-7px;margin-left:-7px;border:7px solid transparent;border-bottom:0;border-top-color:#6e1530}',
          '.dp3-viewer{margin-top:12px;border:1px solid #ece6d8;border-radius:14px;background:#fff;overflow:hidden}',
          '.dp3-viewer[hidden],.dp3-viewer [hidden]{display:none!important}',
          '.dv-head{display:flex;align-items:center;gap:6px;padding:8px 10px;border-bottom:1px solid #f0ebe0;flex-wrap:wrap}',
          '.dv-ic svg{width:22px;height:22px;fill:none;stroke:#6e1530;stroke-width:1.6;display:block}',
          '.dv-title{flex:1;min-width:100px;font:700 14px Inter,sans-serif;color:#1b2430}',
          '.dv-pill{display:inline-flex;align-items:center;gap:2px;background:#f4f1ea;border-radius:999px;padding:2px;font:600 12px Inter,sans-serif;color:#1b2430}',
          '.dv-pill>span{min-width:44px;text-align:center}',
          '.dv-pill button,.dv-btn{border:0;background:transparent;min-width:26px;height:26px;border-radius:999px;cursor:pointer;font:700 15px/1 Inter,sans-serif;color:#1b2430}',
          '.dv-pill button:hover,.dv-btn:hover{background:#e9e3d6}',
          // A page fills the box's width (readable — brochures are often photos of text); it
          // scrolls with the scroll bar, wheel, touch or mouse drag.
          '.dv-body{height:300px;overflow:auto;background:#f7f5f0;display:flex;align-items:flex-start;justify-content:flex-start;padding:8px;box-sizing:border-box;cursor:grab}',
          '.dv-body.dv-drag{cursor:grabbing}',
          '.dv-body>canvas,.dv-body>img,.dv-body>table{margin:0 auto;flex:none}',
          '.dv-body>.dv-msg,.dv-body>iframe{cursor:auto}',
          // "Bigger view": a large popup over the page (not full screen).
          '.dv-backdrop{position:fixed;inset:0;z-index:4999;background:rgba(15,20,25,.55)}',
          '.dp3-viewer.dv-pop{position:fixed;z-index:5000;top:5vh;left:50%;width:min(1100px,92vw);height:90vh;margin:0 0 0 calc(min(1100px,92vw) / -2);display:flex;flex-direction:column;box-shadow:0 24px 70px rgba(0,0,0,.4)}',
          '.dp3-viewer.dv-pop .dv-body{height:auto;flex:1}',
          '@media (max-width:700px){.dp3-viewer.dv-pop{top:2vh;top:2dvh;height:96vh;height:96dvh;width:96vw;margin-left:-48vw;border-radius:12px}}',
          // Phones: tiles stay three across (smaller text), the viewer is taller, its controls
          // sit on a second row with bigger touch targets, and the sourcing manager's Call
          // button takes the full width.
          '@media (max-width:600px){'
            + '.dv-g3{gap:6px}'
            + '.dv-g3 .dp3-more{min-height:70px;padding:8px 4px;font-size:12px;line-height:1.25;border-radius:12px}'
            + '.dv-g3 .dp3-more small{font-size:10px;line-height:1.2}'
            + '.dv-g3 .dp3-more>svg:first-child{width:20px;height:20px}'
            + '.dv-g4 .dp3-more{min-height:62px;font-size:12px;line-height:1.25}.dv-g4 .dp3-more small{font-size:10px}'
            + '.dp3-more[data-dp3-view].on::after{bottom:-6px;border-width:6px}'
            + '.dv-head{gap:6px;padding:8px}'
            + '.dv-title{flex:1 1 calc(100% - 34px);font-size:13.5px}'
            + '.dv-pill button,.dv-btn{min-width:34px;height:34px;font-size:17px}'
            + '.dv-pill>span{min-width:40px;font-size:12px}'
            + '.dv-bigbtn{margin-left:auto}'
            + '.dp3-viewer:not(.dv-pop) .dv-body{height:58vh;height:58dvh;padding:6px}'
            + '.dv-sheet th,.dv-sheet td{padding:3px 6px}'
            + '.dp3-sm{margin:12px 12px 16px!important}'
            + '.dp3-sm>a{flex:1 1 100%;text-align:center}'
          + '}',
          '.dv-body iframe{width:100%;height:100%;min-height:280px;border:0;background:#fff}',
          '.dv-body img,.dv-body canvas{max-width:none;display:block;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.12)}',
          '.dv-msg{margin:auto;padding:20px;text-align:center;color:#6b7480;font:500 13px Inter,sans-serif}',
          '.dv-body{-webkit-user-select:none;user-select:none}',
          '.dv-sheet{border-collapse:collapse;background:#fff;font-family:Inter,sans-serif;color:#1b2430;align-self:flex-start}',
          '.dv-sheet th,.dv-sheet td{border:1px solid #e6e0d2;padding:4px 8px;white-space:nowrap;text-align:left}',
          '.dv-sheet th{background:#f4efe3;font-weight:700}',
        ].join('');
        document.head.appendChild(st);
      }
      const TITLES = { pay: 'Payment Plan', lad: 'CP Ladder', fp: 'Floor Plans', bro: 'Project Brochure' };
      const ICONS = { pay: 'plan', lad: 'plan', fp: 'floorplan', bro: 'image' };
      let key = '', items = [], at = 0, doc = null, page = 1, zoom = 1, tok = 0, imgEl = null, objUrl = null;
      viewer.innerHTML = '<div class="dv-head"><span class="dv-ic"></span><b class="dv-title"></b>'
        + '<span class="dv-pill dv-count"><button type="button" data-dv="prev" aria-label="Previous page">&#8249;</button><span class="dv-n">1 / 1</span><button type="button" data-dv="next" aria-label="Next page">&#8250;</button></span>'
        + '<span class="dv-pill dv-zoom"><button type="button" data-dv="out" aria-label="Zoom out">&minus;</button><span class="dv-z">100%</span><button type="button" data-dv="in" aria-label="Zoom in">+</button></span>'
        + '<button type="button" class="dv-btn dv-bigbtn" data-dv="big" title="Bigger view" aria-label="Bigger view">&#10530;</button>'
        + '<button type="button" class="dv-btn" data-dv="close" title="Close" aria-label="Close">&#8963;</button>'
        + '</div><div class="dv-body"></div>';
      const vb = viewer.querySelector('.dv-body');
      const q = (s)=> viewer.querySelector(s);
      // View only, for everyone: no right-click "Save as", no Ctrl+S / Ctrl+P while it is open.
      viewer.addEventListener('contextmenu', (e)=> e.preventDefault());
      document.addEventListener('keydown', (ev)=>{ if(!viewer.hidden && viewer.isConnected && (ev.ctrlKey || ev.metaKey) && /^[sp]$/i.test(ev.key)) ev.preventDefault(); });
      const driveEmbed = (u)=>{
        let m = /drive\\.google\\.com\\/file\\/d\\/([\\w-]+)/.exec(u) || /drive\\.google\\.com\\/open\\?id=([\\w-]+)/.exec(u) || /docs\\.google\\.com\\/[a-z]+\\/d\\/([\\w-]+)/.exec(u);
        if(m) return 'https://drive.google.com/file/d/' + m[1] + '/preview';
        m = /drive\\.google\\.com\\/drive\\/(?:u\\/\\d+\\/)?folders\\/([\\w-]+)/.exec(u);
        return m ? 'https://drive.google.com/embeddedfolderview?id=' + m[1] + '#grid' : '';
      };
      // At 100% a page fills the box's width; zoom makes it bigger / smaller from there.
      const fitW = ()=> Math.max(120, vb.clientWidth - 16);
      // Drag to move around, as well as the scroll bars.
      let drag = null;
      vb.addEventListener('pointerdown', (e)=>{
        // Mouse only — on touch screens the finger already scrolls it.
        if(e.pointerType !== 'mouse' || e.button !== 0 || e.target.closest('iframe,.dv-msg')) return;
        e.preventDefault();
        drag = { x: e.clientX, y: e.clientY, l: vb.scrollLeft, t: vb.scrollTop };
        vb.classList.add('dv-drag');
      });
      window.addEventListener('pointermove', (e)=>{ if(drag){ vb.scrollLeft = drag.l - (e.clientX - drag.x); vb.scrollTop = drag.t - (e.clientY - drag.y); } });
      window.addEventListener('pointerup', ()=>{ drag = null; vb.classList.remove('dv-drag'); });
      // Excel / CSV: drawn as a table with SheetJS (each sheet is a "page").
      let book = null;
      const loadSheetJs = ()=> window.XLSX ? Promise.resolve(window.XLSX) : (window.__mgXlsx = window.__mgXlsx || new Promise((res, rej)=>{
        const s = document.createElement('script');
        s.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
        s.onload = ()=> res(window.XLSX);
        s.onerror = ()=>{ window.__mgXlsx = null; rej(new Error('SheetJS did not load')); };
        document.head.appendChild(s);
      }));
      function drawSheet(){
        const ws = book.Sheets[book.SheetNames[page - 1]];
        const rows = window.XLSX.utils.sheet_to_json(ws, { header: 1, blankrows: false, defval: '' }).slice(0, 500);
        const cols = rows.reduce((m, r)=> Math.max(m, r.length), 0);
        vb.innerHTML = rows.length
          ? '<table class="dv-sheet" style="font-size:' + Math.round(13 * zoom) + 'px">' + rows.map((r, i)=> '<tr>' + Array.from({ length: cols }, (_, c)=> (i ? '<td>' : '<th>') + esc(String(r[c] == null ? '' : r[c])) + (i ? '</td>' : '</th>')).join('') + '</tr>').join('') + '</table>'
          : '<div class="dv-msg">This sheet is empty.</div>';
        counter();
      }
      const counter = ()=>{
        const n = doc ? doc.numPages : book ? book.SheetNames.length : items.length, cur = (doc || book) ? page : at + 1;
        q('.dv-count').hidden = !(n > 1 || items.length > 1);
        q('.dv-n').textContent = cur + ' / ' + n;
        q('.dv-z').textContent = Math.round(zoom * 100) + '%';
      };
      const msg = (t)=>{ vb.innerHTML = '<div class="dv-msg">' + esc(t) + '</div>'; };
      const freeUrl = ()=>{ if(objUrl){ URL.revokeObjectURL(objUrl); objUrl = null; } };
      async function drawPage(){
        const t = ++tok;
        const pg = await doc.getPage(page);
        if(t !== tok) return;
        const one = pg.getViewport({ scale: 1 });
        // Drawn at 2–3× the shown size so text inside page photos stays sharp.
        const w = fitW() * zoom, dpr = Math.min(Math.max(window.devicePixelRatio || 1, 2), 3);
        const vp = pg.getViewport({ scale: (w / one.width) * dpr });
        const c = document.createElement('canvas');
        c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
        c.style.width = Math.floor(w) + 'px'; c.style.height = Math.floor(w * one.height / one.width) + 'px';
        await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        if(t !== tok) return;
        vb.innerHTML = ''; vb.appendChild(c); counter();
      }
      const sizeImg = ()=>{
        if(imgEl && imgEl.naturalWidth){
          const w = fitW() * zoom;
          imgEl.style.width = Math.floor(w) + 'px'; imgEl.style.height = Math.floor(w * imgEl.naturalHeight / imgEl.naturalWidth) + 'px';
        }
        counter();
      };
      const redraw = ()=>{ if(doc) drawPage(); else if(book) drawSheet(); else sizeImg(); };
      function showImg(src){
        vb.innerHTML = '';
        imgEl = new Image(); imgEl.alt = TITLES[key]; imgEl.draggable = false;
        imgEl.onload = sizeImg; imgEl.src = src;
        vb.appendChild(imgEl); sizeImg();
      }
      async function load(){
        const t = ++tok;
        doc = null; book = null; imgEl = null; page = 1; zoom = 1; freeUrl(); vb.scrollTop = 0; vb.scrollLeft = 0;
        const u = items[at] || '', emb = driveEmbed(u);
        q('.dv-zoom').hidden = !!emb;
        const name = d.viewNames && d.viewNames[key] && d.viewNames[key][at];
        q('.dv-title').textContent = TITLES[key] + (name ? ' · ' + name : '');
        if(emb){ vb.innerHTML = '<iframe src="' + esc(emb) + '" title="' + esc(TITLES[key]) + '" allow="fullscreen" loading="lazy"></iframe>'; counter(); return; }
        vb.innerHTML = '<div class="dv-msg">Loading…</div>'; counter();
        const local = u.charAt(0) === '/';
        try{
          if(!local && /\\.(png|jpe?g|webp|gif)(\\?|#|$)/i.test(u)){ showImg(u); return; }
          const r = await fetch(u, local ? { credentials: 'same-origin' } : {});
          if(!r.ok) throw new Error('http ' + r.status);
          const type = (r.headers.get('content-type') || '').split(';')[0].trim();
          const buf = await r.arrayBuffer();
          if(t !== tok) return;
          if(type.indexOf('image/') === 0){ objUrl = URL.createObjectURL(new Blob([buf], { type })); showImg(objUrl); return; }
          if(type !== 'application/pdf' && !/\\.pdf(\\?|#|$)/i.test(u)){
            // Excel / CSV: a table, right here. Anything else can't be shown (and is never offered for download).
            if(!(/sheet|excel|csv/i.test(type) || /\\.(xlsx?|csv)(\\?|&|#|$)/i.test(u))){ msg('This file can\\u2019t be shown here.'); return; }
            const X = await loadSheetJs();
            if(t !== tok) return;
            book = X.read(new Uint8Array(buf), { type: 'array' });
            drawSheet();
            return;
          }
          const pdfjs = await loadPdfJs();
          const pdf = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
          if(t !== tok) return;
          doc = pdf;
          await drawPage();
        }catch(_e){
          if(t === tok) msg('Could not show this file here.');
        }
      }
      // Bigger view: the viewer moves onto the page (document.body, so the sliding panel
      // can't clip it) as a large popup with a dim backdrop, and back into the card.
      let spot = null, backdrop = null;
      function pop(on){
        if(on === !!spot) return;
        const btn = q('.dv-bigbtn');
        if(on){
          spot = document.createComment('dv-spot');
          viewer.before(spot);
          backdrop = document.createElement('div');
          backdrop.className = 'dv-backdrop';
          backdrop.addEventListener('click', ()=> pop(false));
          document.body.append(backdrop, viewer);
          viewer.classList.add('dv-pop');
          btn.innerHTML = '&#10005;'; btn.title = 'Smaller view'; btn.setAttribute('aria-label', 'Smaller view');
        } else {
          viewer.classList.remove('dv-pop');
          if(spot.isConnected) spot.replaceWith(viewer); else viewer.remove();
          if(backdrop) backdrop.remove();
          spot = null; backdrop = null;
          btn.innerHTML = '&#10530;'; btn.title = 'Bigger view'; btn.setAttribute('aria-label', 'Bigger view');
        }
        setTimeout(redraw, 30);
      }
      document.addEventListener('keydown', (ev)=>{ if(spot && ev.key === 'Escape'){ ev.stopPropagation(); pop(false); } }, true);
      function close(){
        tok++; key = ''; freeUrl();
        pop(false);
        viewer.hidden = true; vb.innerHTML = '';
        grid.querySelectorAll('[data-dp3-view]').forEach((b)=>{ b.classList.remove('on'); b.setAttribute('aria-expanded', 'false'); });
      }
      function open(k){
        if(key === k && !viewer.hidden){ close(); return; }
        key = k; items = d.views[k] || []; at = 0;
        grid.querySelectorAll('[data-dp3-view]').forEach((b)=>{ const on = b.getAttribute('data-dp3-view') === k; b.classList.toggle('on', on); b.setAttribute('aria-expanded', on ? 'true' : 'false'); });
        q('.dv-ic').innerHTML = DP_ICON[ICONS[k]] || '';
        q('.dv-title').textContent = TITLES[k];
        viewer.hidden = false;
        load();
        trackEvent('lead', 'explore_' + k + '_view', pin.title || ('#' + pin.number));
        viewer.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
      grid.querySelectorAll('[data-dp3-view]').forEach((b)=> b.addEventListener('click', ()=> open(b.getAttribute('data-dp3-view'))));
      viewer.addEventListener('click', (e)=>{
        const b = e.target.closest('[data-dv]');
        if(!b) return;
        const a = b.getAttribute('data-dv');
        if(a === 'close'){ close(); return; }
        if(a === 'prev' || a === 'next'){
          const step = a === 'next' ? 1 : -1;
          const pages = doc ? doc.numPages : book ? book.SheetNames.length : 0;
          if(pages && page + step >= 1 && page + step <= pages){ page += step; vb.scrollTop = 0; redraw(); return; }
          if(items.length > 1){ at = (at + step + items.length) % items.length; load(); }
          return;
        }
        if(a === 'in' || a === 'out'){ zoom = Math.min(3, Math.max(0.5, zoom + (a === 'in' ? 0.25 : -0.25))); redraw(); return; }
        if(a === 'big'){ pop(!spot); return; }
      });
    })();
    const fp = body.querySelector('[data-dp3-floorplans]');`,
);

j.scripts[idx].code = code;
if (check) { console.log('[patch-map-explore-viewer] would apply cleanly'); process.exit(0); }
writeFileSync(FILE, JSON.stringify(j));
console.log('[patch-map-explore-viewer] applied');
