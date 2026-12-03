// node migration/patch-map-sourcing-call-only.mjs [--check]
//
// Sourcing manager box (2 Dec 2026), on top of patch-map-sourcing-manager.mjs: for
// approved channel partners the box sits right after the "Explore more" section of the
// project details panel (at the bottom if a project has none) and shows a small
// "Site sourcing manager" heading, the manager's name and a single Call button — no
// WhatsApp button and no number printed on the page.
//
// Earlier versions of this patch (marks mgSourcingCallOnly, …2, …3) are upgraded by
// replacing the whole box with this one.
//
// Idempotent: running it again on a patched file changes nothing.

import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'public/legacy/public-map.json';
const MARK = 'mgSourcingCallOnly4';
const check = process.argv.includes('--check');

const j = JSON.parse(readFileSync(FILE, 'utf8'));
const idx = j.scripts.findIndex((s) => s.code && s.code.includes('mgSourcingManager'));
if (idx < 0) throw new Error('Run migration/patch-map-sourcing-manager.mjs first');
let code = j.scripts[idx].code;

if (code.includes(MARK)) {
  console.log('[patch-map-sourcing-call-only] already applied — nothing to do');
  process.exit(0);
}

// The box: from an earlier version's comment line (if any) to the panel's paint().
let start = code.indexOf('    const addSourcing = ()=>{');
const old = code.lastIndexOf('    // mgSourcingCallOnly', start);
if (old >= 0 && code.slice(old, start).split('\n').length === 2) start = old;
const end = code.indexOf('    const paint = (d)=>{', start);
if (start < 0 || end < 0) throw new Error('addSourcing() not found');

code = code.slice(0, start) + `    // ${MARK}: "Site sourcing manager", the name and one Call button, after "Explore more"; the number is not printed.
    const addSourcing = ()=>{
      if(!sourcing || !sourcing.phone || body.querySelector('.dp3-sm')) return;
      const digits = String(sourcing.phone || '').replace(/\\D/g, '');
      const tel = digits.length === 10 ? '+91' + digits : '+' + digits;
      const box = document.createElement('div');
      box.className = 'dp3-sm';
      box.setAttribute('style', 'margin:14px 16px 18px;padding:12px 14px;border:1px solid #cfe3d8;border-radius:14px;background:#f2f8f4;font-size:14px;line-height:1.4;display:flex;align-items:center;gap:12px;flex-wrap:wrap');
      box.innerHTML = '<div style="flex:1;min-width:150px">'
        + '<div style="font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#3f6b52;margin-bottom:2px">Site sourcing manager</div>'
        + (sourcing.name ? '<div style="font-weight:700;color:#0f2e24">' + escapeHtml(sourcing.name) + '</div>' : '') + '</div>'
        + '<a href="tel:' + escapeHtml(tel) + '" aria-label="Call the site sourcing manager" style="padding:10px 22px;border-radius:10px;background:#0f5c47;color:#fff;font-weight:700;text-decoration:none">&#128222; Call</a>';
      // After "Explore more"; at the bottom when there is no such section.
      const exploreMore = [...body.querySelectorAll('.dp3-sec')].find(s => /^explore more$/i.test((s.querySelector('h3') || {}).textContent || ''));
      if(exploreMore) exploreMore.after(box); else body.append(box);
    };
` + code.slice(end);

j.scripts[idx].code = code;
if (check) { console.log('[patch-map-sourcing-call-only] would apply cleanly'); process.exit(0); }
writeFileSync(FILE, JSON.stringify(j));
console.log('[patch-map-sourcing-call-only] applied');
