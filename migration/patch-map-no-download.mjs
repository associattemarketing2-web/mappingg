// node migration/patch-map-no-download.mjs [--check]
//
// No downloads (2 Dec 2026): the brochure viewer behind the pin card's "📄 View brochure"
// button no longer has a "⬇ Download" button for anyone — channel partners included —
// and is view only for everyone (no right-click / Ctrl+S / Ctrl+P). /api/brochure refuses
// ?download=1. The Explore more viewer (patch-map-explore-viewer.mjs) is view only too.
//
// Idempotent: running it again on a patched file changes nothing.

import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'public/legacy/public-map.json';
const MARK = 'mgNoDownload';
const check = process.argv.includes('--check');

const j = JSON.parse(readFileSync(FILE, 'utf8'));
if (j.scripts.some((s) => s.code && s.code.includes(MARK))) { console.log('[patch-map-no-download] already applied — nothing to do'); process.exit(0); }
const idx = j.scripts.findIndex((s) => s.code && s.code.includes('async function openBrochure('));
if (idx < 0) throw new Error('openBrochure() not found in the map script');
let code = j.scripts[idx].code;

function swap(from, to) {
  const n = code.split(from).length - 1;
  if (n !== 1) throw new Error(`expected 1 match, found ${n}: ${from.slice(0, 80)}`);
  code = code.replace(from, () => to);
}

swap(`    brochureViewOnly = !can;\n`, `    // ${MARK}: view only for everyone — no Download button, no right-click / Ctrl+S.\n    brochureViewOnly = true;\n`);
swap(
  `    const dl = can ? '<a class="brx-dl" href="/api/brochure/' + encodeURIComponent(pin.id) + '?download=1" download>⬇ Download</a>' : '';\n`,
  `    const dl = '';\n`,
);

j.scripts[idx].code = code;
if (check) { console.log('[patch-map-no-download] would apply cleanly'); process.exit(0); }
writeFileSync(FILE, JSON.stringify(j));
console.log('[patch-map-no-download] applied');
