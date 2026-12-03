// node migration/patch-map-cp-drive-folder.mjs [--check]
//
// Explore more → Brochure / Floor Plans from Google Drive (2 Dec 2026), on top of
// patch-map-cp-files-not-available.mjs: the team keeps brochures and floor plans in a
// Google Drive (or Dropbox) folder per project — the project form's "Media folder link".
// For an approved channel partner, when no file is uploaded but the project has that
// folder, the Brochure and Floor Plans tiles open the folder. /api/project-quickview
// sends `driveFolder` only to channel partners (and staff). No folder either → "not available".
//
// Idempotent: running it again on a patched file changes nothing.

import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'public/legacy/public-map.json';
const MARK = 'mgCpDriveFolder';
const check = process.argv.includes('--check');

const j = JSON.parse(readFileSync(FILE, 'utf8'));
if (j.scripts.some((s) => s.code && s.code.includes(MARK))) { console.log('[patch-map-cp-drive-folder] already applied — nothing to do'); process.exit(0); }
const idx = j.scripts.findIndex((s) => s.code && s.code.includes('mgCpFilesNotAvailable'));
if (idx < 0) throw new Error('Run migration/patch-map-cp-files-not-available.mjs first');
let code = j.scripts[idx].code;

function swap(from, to) {
  const n = code.split(from).length - 1;
  if (n !== 1) throw new Error(`expected 1 match, found ${n}: ${from.slice(0, 80)}`);
  code = code.replace(from, () => to);
}

// 1. Keep the folder link from the full details.
swap(
  `video: q.video || base.video, brochure: q.brochure || '', floorPlans: q.floorPlans || [],`,
  `video: q.video || base.video, brochure: q.brochure || '', floorPlans: q.floorPlans || [], driveFolder: q.driveFolder || '',`,
);
// 2. No uploaded file, but a Drive folder → the tile opens the folder.
swap(
  `    const naTile = (cls, icon, what)=>`,
  `    // ${MARK}: …or the project's Google Drive folder, when there is one.
    const drive = cpFiles && /^https:\\/\\//.test(d.driveFolder || '') ? d.driveFolder : '';
    const driveTile = (cls, icon, what)=> tile(cls, icon, esc(what) + ' <small>Google Drive</small>', drive);
    const naTile = (cls, icon, what)=>`,
);
swap(
  `      : (!d.brochure && cpFiles) ? naTile('bro', 'image', 'Brochure')`,
  `      : (!d.brochure && drive) ? driveTile('bro', 'image', 'Brochure')
      : (!d.brochure && cpFiles) ? naTile('bro', 'image', 'Brochure')`,
);
swap(
  `        : (!d.floorPlans.length && cpFiles) ? naTile('fp', 'floorplan', 'Floor Plans')`,
  `        : (!d.floorPlans.length && drive) ? driveTile('fp', 'floorplan', 'Floor Plans')
        : (!d.floorPlans.length && cpFiles) ? naTile('fp', 'floorplan', 'Floor Plans')`,
);

j.scripts[idx].code = code;
if (check) { console.log('[patch-map-cp-drive-folder] would apply cleanly'); process.exit(0); }
writeFileSync(FILE, JSON.stringify(j));
console.log('[patch-map-cp-drive-folder] applied');
