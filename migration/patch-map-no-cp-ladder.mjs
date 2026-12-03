// node migration/patch-map-no-cp-ladder.mjs [--check]
//
// No CP Ladder in the map card (3 Dec 2026): the project details panel ("Know more" on a
// map pin) shows only Payment Plan, Floor Plans and Brochure — for every login (visitor,
// buyer, channel partner, staff). The CP Ladder tile that approved channel partners used to
// get is removed, so everyone sees the same three tiles in one row.
// Runs after patch-map-explore-viewer.mjs.
//
// Idempotent: running it again on a patched file changes nothing.

import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'public/legacy/public-map.json';
const MARK = 'mgNoCpLadder';
const check = process.argv.includes('--check');

const j = JSON.parse(readFileSync(FILE, 'utf8'));
if (j.scripts.some((s) => s.code && s.code.includes(MARK))) { console.log('[patch-map-no-cp-ladder] already applied — nothing to do'); process.exit(0); }
const idx = j.scripts.findIndex((s) => s.code && s.code.includes('mgExploreViewer'));
if (idx < 0) throw new Error('Run patch-map-explore-viewer.mjs first');
let code = j.scripts[idx].code;

function swap(from, to) {
  const n = code.split(from).length - 1;
  if (n !== 1) throw new Error(`expected 1 match, found ${n}: ${from.slice(0, 80)}`);
  code = code.replace(from, () => to);
}

// The tile grid: always three tiles (Payment Plan, Floor Plans, Brochure), no CP Ladder.
swap(
  `    const more = '<section class="dp3-sec"><h3>Explore more</h3><div class="dp3-more-grid ' + (cpFiles ? 'dv-g4' : 'dv-g3') + '">'
      + (cpFiles ? vTile('lad', 'plan', 'CP Ladder') : '')
      + payTile`,
  `    // ${MARK}: the same three tiles for every login — no CP Ladder.
    const more = '<section class="dp3-sec"><h3>Explore more</h3><div class="dp3-more-grid dv-g3">'
      + payTile`,
);

// Nothing to open for it either.
swap(
  `      lad: cpFiles ? (d.cpLadder || []).slice() : [],\n`,
  ``,
);

j.scripts[idx].code = code;
if (check) { console.log('[patch-map-no-cp-ladder] would apply cleanly'); process.exit(0); }
writeFileSync(FILE, JSON.stringify(j));
console.log('[patch-map-no-cp-ladder] applied');
