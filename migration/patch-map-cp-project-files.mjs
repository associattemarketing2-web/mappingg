// node migration/patch-map-cp-project-files.mjs [--check]
//
// Explore more → Brochure / Floor Plans (2 Dec 2026): an uploaded brochure or floor plan
// opens straight away only for approved channel partners (and staff). Everyone else gets
// the "on request" tile that asks the team on WhatsApp. /api/project-quickview already
// leaves the files out for them; this makes the uploaded-brochure button (which reads
// the pin's has_brochure_file) follow the same rule (brochureCanDownload()).
//
// Idempotent: running it again on a patched file changes nothing.

import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'public/legacy/public-map.json';
const MARK = 'mgCpProjectFiles';
const check = process.argv.includes('--check');

const j = JSON.parse(readFileSync(FILE, 'utf8'));
if (j.scripts.some((s) => s.code && s.code.includes(MARK))) { console.log('[patch-map-cp-project-files] already applied — nothing to do'); process.exit(0); }
const idx = j.scripts.findIndex((s) => s.code && s.code.includes('const brochureTile = pin.has_brochure_file'));
if (idx < 0) throw new Error('brochureTile not found in the map script');
let code = j.scripts[idx].code;

function swap(from, to) {
  const n = code.split(from).length - 1;
  if (n !== 1) throw new Error(`expected 1 match, found ${n}: ${from.slice(0, 80)}`);
  code = code.replace(from, () => to);
}

swap(
  `    const brochureTile = pin.has_brochure_file\n`,
  `    // ${MARK}: the uploaded brochure opens straight away only for channel partners (and staff).\n    const brochureTile = pin.has_brochure_file && brochureCanDownload()\n`,
);

j.scripts[idx].code = code;
if (check) { console.log('[patch-map-cp-project-files] would apply cleanly'); process.exit(0); }
writeFileSync(FILE, JSON.stringify(j));
console.log('[patch-map-cp-project-files] applied');
