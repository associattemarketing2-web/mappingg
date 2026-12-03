// node migration/patch-map-cp-files-not-available.mjs [--check]
//
// Explore more → Brochure / Floor Plans for channel partners (2 Dec 2026), on top of
// patch-map-cp-project-files.mjs: when the project has no brochure / floor plan uploaded,
// a channel partner sees "Not available" (and a short message on tap) instead of the
// tile opening WhatsApp. Everyone else keeps the "on request" WhatsApp tile.
//
// Idempotent: running it again on a patched file changes nothing.

import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'public/legacy/public-map.json';
const MARK = 'mgCpFilesNotAvailable';
const check = process.argv.includes('--check');

const j = JSON.parse(readFileSync(FILE, 'utf8'));
if (j.scripts.some((s) => s.code && s.code.includes(MARK))) { console.log('[patch-map-cp-files-not-available] already applied — nothing to do'); process.exit(0); }
const idx = j.scripts.findIndex((s) => s.code && s.code.includes('mgCpProjectFiles'));
if (idx < 0) throw new Error('Run migration/patch-map-cp-project-files.mjs first');
let code = j.scripts[idx].code;

function swap(from, to) {
  const n = code.split(from).length - 1;
  if (n !== 1) throw new Error(`expected 1 match, found ${n}: ${from.slice(0, 80)}`);
  code = code.replace(from, () => to);
}

// 1. A "Not available" tile for channel partners.
swap(
  `    const brochureTile = pin.has_brochure_file && brochureCanDownload()`,
  `    // ${MARK}: channel partners get "Not available" (no WhatsApp) when nothing is uploaded.
    const cpFiles = brochureCanDownload();
    const naTile = (cls, icon, what)=> '<button type="button" class="dp3-more ' + cls + '" data-dp3-na="' + esc(what) + '" style="opacity:.6">' + DP_ICON[icon] + '<span>' + esc(what) + ' <small>not available</small></span>' + DP_ICON.chev + '</button>';
    const brochureTile = pin.has_brochure_file && brochureCanDownload()`,
);
swap(
  `      : tile('bro', 'image', d.brochure ? 'Brochure' : 'Brochure <small>on request</small>', d.brochure || ask('brochure'));`,
  `      : (!d.brochure && cpFiles) ? naTile('bro', 'image', 'Brochure')
      : tile('bro', 'image', d.brochure ? 'Brochure' : 'Brochure <small>on request</small>', d.brochure || ask('brochure'));`,
);
swap(
  `        : tile('fp', 'floorplan', d.floorPlans.length ? 'Floor Plans' : 'Floor Plans <small>on request</small>', d.floorPlans[0] || ask('floor plans')))`,
  `        : (!d.floorPlans.length && cpFiles) ? naTile('fp', 'floorplan', 'Floor Plans')
        : tile('fp', 'floorplan', d.floorPlans.length ? 'Floor Plans' : 'Floor Plans <small>on request</small>', d.floorPlans[0] || ask('floor plans')))`,
);
// 2. Tapping it explains, under the tiles.
swap(
  `    const bro = body.querySelector('[data-dp3-brochure]');`,
  `    body.querySelectorAll('[data-dp3-na]').forEach((b)=> b.addEventListener('click', ()=>{
      const grid = b.closest('.dp3-more-grid');
      if(!grid) return;
      let msg = grid.parentNode.querySelector('.dp3-na-msg');
      if(!msg){ msg = document.createElement('p'); msg.className = 'dp3-na-msg'; msg.setAttribute('role', 'status'); msg.style.cssText = 'margin:8px 0 0;font-size:13px;color:#8a5a12'; grid.after(msg); }
      msg.textContent = b.getAttribute('data-dp3-na') + ' is not available for this project yet.';
    }));
    const bro = body.querySelector('[data-dp3-brochure]');`,
);

j.scripts[idx].code = code;
if (check) { console.log('[patch-map-cp-files-not-available] would apply cleanly'); process.exit(0); }
writeFileSync(FILE, JSON.stringify(j));
console.log('[patch-map-cp-files-not-available] applied');
