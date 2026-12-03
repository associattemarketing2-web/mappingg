// node migration/patch-map-payment-plans.mjs [--check]
//
// Payment Plan tile (3 Dec 2026). In the project details panel on the live map ("Know more"
// on a pin — every login: visitor, buyer, channel partner, developer):
//   - the tile is named "Payment Plan" and shows, under the name, the plan type(s) picked in
//     the project form (Construction Linked Plan (CLP), 20:80, 10:90, 25x4, 20x5, 10x10 or
//     the team's own "Other" plan) — several plans: "CLP · 20:80";
//   - the Brochure tile and its viewer are both titled "Brochure";
//   - the plans' uploaded images open in the card's viewer exactly like Brochure and Floor
//     Plans (one page per image, page number, zoom, bigger view); the viewer's title names
//     the plan ("Payment Plan · 20:80");
//   - no image → the tile shows the type with "on request" ("20:80 · on request");
//   - no plan at all → "Payment Plan · on request".
// Only real files (3 Dec 2026): each tile opens only what was uploaded for it — Payment Plan
// the plans' own images, Floor Plans the floor plan files / link, Brochure the brochure file /
// link. Not the project's general Drive "media folder" (it stood in for both Brochure and Floor
// Plans on 10 projects), and not the old single payment-plan file (no longer in the form; the
// one project that had it held a copy of its floor plan PDF). No file → "on request".
// Also: the viewer used `esc`, which only exists in the panel's paint(), so its Drive
// preview, Excel table and "Could not show this file" message threw "esc is not defined".
// Runs after patch-map-explore-viewer.mjs (and patch-map-no-cp-ladder.mjs).
//
// Idempotent: running it again on a patched file changes nothing.

import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'public/legacy/public-map.json';
const MARK = 'mgPayPlanTile';
const check = process.argv.includes('--check');

const j = JSON.parse(readFileSync(FILE, 'utf8'));
if (j.scripts.some((s) => s.code && s.code.includes(MARK))) { console.log('[patch-map-payment-plans] already applied — nothing to do'); process.exit(0); }
const idx = j.scripts.findIndex((s) => s.code && s.code.includes('mgExploreViewer'));
if (idx < 0) throw new Error('Run patch-map-explore-viewer.mjs first');
let code = j.scripts[idx].code;

function swap(from, to) {
  const n = code.split(from).length - 1;
  if (n !== 1) throw new Error(`expected 1 match, found ${n}: ${from.slice(0, 80)}`);
  code = code.replace(from, () => to);
}

// 1. The files the viewer opens: each plan's own uploaded image — nothing else.
swap(
  `    const planPics = planRows.filter((r)=> r.image);\n`,
  `    const planPics = planRows.filter((r)=> r.image);
    // ${MARK}: plan images open like the brochure / floor plans.
    const planFiles = planPics.map((r)=> ({ src: r.image, type: r.type || '' }));
`,
);
swap(
  `      pay: planPics.map((r)=> r.image),\n`,
  `      pay: planFiles.map((f)=> f.src),\n`,
);
// Floor Plans / Brochure: only the project's own floor plan / brochure files (or the links
// typed into those fields). The project's general Drive "media folder" is not a floor plan or a
// brochure, so it no longer stands in for them — no file → "on request".
swap(
  `      fp: d.floorPlans.length ? d.floorPlans.slice() : (drive ? [drive] : []),\n`,
  `      fp: d.floorPlans.slice(), // ${MARK}\n`,
);
swap(
  `      bro: d.brochure ? [d.brochure] : pin.has_brochure_file ? ['/api/brochure/' + encodeURIComponent(pin.id)] : (drive ? [drive] : []),\n`,
  `      bro: d.brochure ? [d.brochure] : pin.has_brochure_file ? ['/api/brochure/' + encodeURIComponent(pin.id)] : [], // ${MARK}\n`,
);
swap(
  `    d.viewNames = { pay: planPics.map((r)=> r.type || '') };\n`,
  `    d.viewNames = { pay: planFiles.map((f)=> f.type) };\n`,
);

// 2. The tile: the selected type is its name.
swap(
  `    const payTile = withTip(planPics.length ? vTile('pay', 'plan', 'Payment Plan', plans.join(' · '))
      : plans.length ? '<div class="dp3-more pay dv-info">' + DP_ICON.plan + '<span>Payment Plan <small>' + esc(plans.join(' · ')) + '</small></span></div>'
      : vTile('pay', 'plan', 'Payment Plan'));`,
  `    // ${MARK}: "Payment Plan", with the plan type(s) picked in the form under it ("CLP · 20:80").
    const payName = 'Payment Plan';
    // Types but no image yet → "20:80 · on request".
    const paySub = plans.length ? plans.join(' · ') + (d.views.pay.length ? '' : ' · on request') : (d.views.pay.length ? 'Tap to view here' : 'on request');
    const payTile = withTip(d.views.pay.length
      ? '<button type="button" class="dp3-more pay" data-dp3-view="pay" aria-expanded="false">' + DP_ICON.plan + '<span>' + esc(payName) + ' <small>' + esc(paySub) + '</small></span>' + DP_ICON.chev + '</button>'
      : '<div class="dp3-more pay ' + (plans.length ? 'dv-info' : 'dv-off') + '" aria-disabled="true">' + DP_ICON.plan + '<span>' + esc(payName) + ' <small>' + esc(paySub) + '</small></span></div>');`,
);

// 3. The viewer's titles match the tiles: "Brochure", not "Project Brochure".
swap(
  `      const TITLES = { pay: 'Payment Plan', lad: 'CP Ladder', fp: 'Floor Plans', bro: 'Project Brochure' };\n`,
  `      const TITLES = { pay: 'Payment Plan', lad: 'CP Ladder', fp: 'Floor Plans', bro: 'Brochure' }; // ${MARK}\n`,
);

// 4. `esc` inside the viewer.
swap(
  `      document.querySelectorAll('body > .dp3-viewer.dv-pop, body > .dv-backdrop').forEach((n)=> n.remove());\n`,
  `      document.querySelectorAll('body > .dp3-viewer.dv-pop, body > .dv-backdrop').forEach((n)=> n.remove());
      const esc = escapeHtml; // ${MARK}
`,
);

j.scripts[idx].code = code;
if (check) { console.log('[patch-map-payment-plans] would apply cleanly'); process.exit(0); }
writeFileSync(FILE, JSON.stringify(j));
console.log('[patch-map-payment-plans] applied');
