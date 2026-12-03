// node migration/patch-map-sourcing-manager.mjs [--check]
//
// Sourcing manager for channel partners (1 Dec 2026): the team adds a project's sourcing
// manager (name + phone) in the project form (Sales contact & sourcing manager). On the
// public map (public/legacy/public-map.json) the project details panel now asks
// GET /api/sourcing-contact?n=<pin number>, which answers only approved Channel partner /
// Agent / Broker accounts, and shows a "Sourcing manager" box under the project heading
// with Call and WhatsApp buttons. Everyone else gets 403 and sees nothing.
//
// Idempotent: running it again on a patched file changes nothing.

import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'public/legacy/public-map.json';
const MARK = 'mgSourcingManager';
const check = process.argv.includes('--check');

const j = JSON.parse(readFileSync(FILE, 'utf8'));
const idx = j.scripts.findIndex((s) => s.code && s.code.includes('function showDetails(pin){'));
if (idx < 0) throw new Error('showDetails() not found in the map script');
let code = j.scripts[idx].code;

if (code.includes(MARK)) {
  console.log('[patch-map-sourcing-manager] already applied — nothing to do');
  process.exit(0);
}

function swap(from, to) {
  const n = code.split(from).length - 1;
  if (n !== 1) throw new Error(`expected 1 match, found ${n}: ${from.slice(0, 80)}`);
  code = code.replace(from, () => to);
}

// 1. The box, re-added after every repaint of the panel (the pin's own data, then the full details).
swap(
  `    const body = document.getElementById('detail-body');
    const paint = (d)=>{`,
  `    const body = document.getElementById('detail-body');
    // ${MARK}: the project's sourcing manager — channel partners only (the server decides).
    let sourcing = null;
    const addSourcing = ()=>{
      if(!sourcing || body.querySelector('.dp3-sm')) return;
      const digits = String(sourcing.phone || '').replace(/\\D/g, '');
      const wa = digits.length === 10 ? '91' + digits : digits;
      const box = document.createElement('div');
      box.className = 'dp3-sm';
      box.setAttribute('style', 'margin:10px 16px 4px;padding:12px 14px;border:1px solid #cfe3d8;border-radius:14px;background:#f2f8f4;font-size:14px;line-height:1.4');
      box.innerHTML = '<div style="font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#3f6b52;margin-bottom:4px">Sourcing manager · for channel partners</div>'
        + (sourcing.name ? '<div style="font-weight:700;color:#0f2e24">' + escapeHtml(sourcing.name) + '</div>' : '')
        + (sourcing.phone ? '<div style="color:#33433d;margin:2px 0 8px">' + escapeHtml(sourcing.phone) + '</div>'
          + '<div style="display:flex;gap:8px;flex-wrap:wrap">'
          + '<a href="tel:+' + escapeHtml(wa) + '" style="flex:1;min-width:110px;text-align:center;padding:9px 12px;border-radius:10px;background:#0f5c47;color:#fff;font-weight:700;text-decoration:none">Call</a>'
          + '<a href="https://wa.me/' + escapeHtml(wa) + '" target="_blank" rel="noopener" style="flex:1;min-width:110px;text-align:center;padding:9px 12px;border-radius:10px;background:#e7f6ec;color:#11703f;font-weight:700;text-decoration:none">WhatsApp</a>'
          + '</div>' : '');
      const top = body.querySelector('.dp2-top');
      if(top) top.after(box); else body.prepend(box);
    };
    const paint = (d)=>{`,
);
swap(
  `      if(note){ const top = body.querySelector('.dp2-top'); if(top) top.after(note); }
      wireDetail(pin, d);
    };`,
  `      if(note){ const top = body.querySelector('.dp2-top'); if(top) top.after(note); }
      wireDetail(pin, d);
      addSourcing();
    };`,
);

// 2. Ask for it alongside the full details.
swap(
  `    if(pin.number){
      fetch('/api/project-quickview?n=' + encodeURIComponent(pin.number))`,
  `    if(pin.number){
      fetch('/api/sourcing-contact?n=' + encodeURIComponent(pin.number), { credentials: 'same-origin' })
        .then(r => r.ok ? r.json() : null)
        .then(b => { if(b && b.data && token === detailToken && detailPanel.classList.contains('open')){ sourcing = b.data; addSourcing(); } })
        .catch(()=>{ /* not a channel partner, or none set */ });
      fetch('/api/project-quickview?n=' + encodeURIComponent(pin.number))`,
);

j.scripts[idx].code = code;
if (check) { console.log('[patch-map-sourcing-manager] would apply cleanly'); process.exit(0); }
writeFileSync(FILE, JSON.stringify(j));
console.log('[patch-map-sourcing-manager] applied');
