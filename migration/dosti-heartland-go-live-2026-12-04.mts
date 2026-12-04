// One-off (4 Dec 2026): add Dosti Heartland Phase-1 (Turbhe, Navi Mumbai) from its MahaRERA registration
// certificate (Form 'C', PM1330002602919, dated 03/12/2026) and publish it.
//
//   node --env-file=.env --experimental-transform-types --import ./tests/register.mjs migration/dosti-heartland-go-live-2026-12-04.mts --at=LAT,LNG            (dry run)
//   node --env-file=.env --experimental-transform-types --import ./tests/register.mjs migration/dosti-heartland-go-live-2026-12-04.mts --at=LAT,LNG --apply    (write + publish)
//
// Only facts printed on the certificate are used. Price, BHK mix and photos are not on it: price on request.

import { getDb } from '../lib/mongodb';
import { runPartnersDb, runPartnersRpc } from '../lib/partners-engine';

const APPLY = process.argv.includes('--apply');
const RERA = 'PM1330002602919';
const ACTOR = { authed: true, userEmail: 'script:dosti-heartland-go-live' };

const atArg = process.argv.find((a) => a.startsWith('--at='));
const [lat, lng] = (atArg?.slice(5).split(',') || []).map(Number);
if (!(lat > 18.9 && lat < 19.3 && lng > 72.9 && lng < 73.2)) {
  console.error('Pass --at=LAT,LNG (the project position from Google Maps, Navi Mumbai).');
  process.exit(1);
}

const buildings: [string, number, number][] = [
  // [building, sanctioned habitable floors, units (residential + non-residential)]
  ['Building C', 23, 130], ['Building D', 23, 130], ['Building Block E', 22, 125], ['Building Block F', 22, 125],
  ['IT Tower 1', 19, 68], ['IT Tower 2', 19, 64],
];
const totalUnits = buildings.reduce((s, b) => s + b[2], 0);

const doc = {
  project_name: 'Dosti Heartland Phase-1',
  developer_name: 'Dosti Realty',
  project_type: 'Mixed-Use',
  construction_status: 'Under Construction',
  country: 'India', state: 'Maharashtra', city: 'Navi Mumbai', locality: 'Turbhe',
  address: 'Plot No. D-224, Turbhe, Navi Mumbai, Thane, Maharashtra 400706',
  lat, lng,
  google_maps_link: `https://www.google.com/maps?q=${lat},${lng}`,
  currency: 'INR', price_unit: 'Crore', price_min: null, price_max: null, price_on_request: true,
  configurations: [], area_unit: 'sq ft',
  rera_numbers: [RERA],
  possession_date_rera: '2032-07',
  towers: buildings.length, floors: 23, total_units: totalUnits,
  short_description:
    `Dosti Heartland Phase-1 is a mixed-use project on Plot D-224 at Turbhe, Navi Mumbai, registered with MahaRERA on 3 December 2026 (${RERA}). ` +
    `It has four residential buildings (C, D, E and F, 22–23 habitable floors) and two IT towers (19 floors), ${totalUnits} units in all, ` +
    'with a RERA completion date of 31 July 2032.',
  status: 'submitted', source: 'admin',
  additional_details: [
    { label: 'MahaRERA registration', value: `${RERA}, valid 03/12/2026 – 31/07/2032` },
    { label: 'Promoter (as registered)', value: 'Dosti Corporation Presidio' },
    { label: 'Buildings', value: buildings.map(([b, f, u]) => `${b}: ${f} floors, ${u} units`).join(' · ') },
    { label: 'Project built-up area (RERA)', value: '163,169.83 sq m' },
    { label: 'Parking (RERA)', value: '577 two-wheeler, 702 four-wheeler (1,279 in all)' },
    { label: 'Details source', value: 'MahaRERA registration certificate (Form C), 03/12/2026' },
  ],
};

const db = await getDb();
const subs = db.collection<any>('project_submissions');
const pins = db.collection<any>('pins');
const dupe = (await subs.findOne({ rera_numbers: RERA })) || (await subs.findOne({ project_name: { $regex: /dosti heartland/i } }))
  || (await pins.findOne({ title: { $regex: /dosti heartland/i } }));
if (dupe) { console.error(`Already exists: ${dupe.id} ${dupe.project_name || dupe.title}`); process.exit(1); }

console.log(`NEW  ${doc.project_name}  ${doc.project_type}  ${doc.locality}, ${doc.city}  @${lat},${lng}  units:${totalUnits}  RERA ${RERA}`);
if (!APPLY) { console.log('Dry run. Pass --apply to write and publish.'); process.exit(0); }

const r = await runPartnersDb({ table: 'project_submissions', action: 'insert', values: doc, returning: true, single: true });
if (r.error) { console.error('INSERT ERROR', r.error.message); process.exit(1); }
const id = (r.data as any).id;
const p = await runPartnersRpc('admin_publish', { p_id: id }, ACTOR);
console.log(p.error ? `PUBLISH ERROR ${p.error.message} (submission ${id})` : `Published: ${(p.data as any).map_note} (project ${(p.data as any).project_id}, submission ${id})`);
process.exit(0);
