// node migration/patch-map-cp-brochure-card.mjs [--check]
//
// Pin card "📄 View brochure" button (2 Dec 2026): removed from the card for everyone —
// the brochure is opened from the project details (Explore more → Brochure), for
// approved channel partners only.
//
// Idempotent: running it again on a patched file changes nothing.

import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'public/legacy/public-map.json';
const MARK = 'mgCpBrochureCard';
const check = process.argv.includes('--check');

const j = JSON.parse(readFileSync(FILE, 'utf8'));
if (j.scripts.some((s) => s.code && s.code.includes(MARK))) { console.log('[patch-map-cp-brochure-card] already applied — nothing to do'); process.exit(0); }
const idx = j.scripts.findIndex((s) => s.code && s.code.includes('const docBtn = pin.has_brochure_file'));
if (idx < 0) throw new Error('docBtn not found in the map script');
let code = j.scripts[idx].code;

const from = `    const docBtn = pin.has_brochure_file\n`;
if (code.split(from).length !== 2) throw new Error('docBtn line not found exactly once');
code = code.replace(from, () => `    // ${MARK}: no brochure button on the pin card (it is under Explore more in the details).\n    const docBtn = false\n`);

j.scripts[idx].code = code;
if (check) { console.log('[patch-map-cp-brochure-card] would apply cleanly'); process.exit(0); }
writeFileSync(FILE, JSON.stringify(j));
console.log('[patch-map-cp-brochure-card] applied');
