// One-off (29 Nov 2026): add / refresh the Kolte Patil (KPDL) projects from the Pune & Mumbai portfolio sheets
// (August 2026) and publish them.
//
//   node --env-file=.env --experimental-transform-types --import ./tests/register.mjs migration/kpdl-go-live-2026-11-29.mts            (dry run — prints the plan)
//   node --env-file=.env --experimental-transform-types --import ./tests/register.mjs migration/kpdl-go-live-2026-11-29.mts --apply    (backup, write, publish)
//
// Data: migration/kpdl-projects-2026-11-29.data.mts.
// - A project with `sub` updates that existing live submission (its photos, RERA numbers, map position, YouTube
//   link and slug are kept) and is re-published with its current media.
// - A new project is placed at `at` (its Google Maps position) or beside the `near` campus pin, and published.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { getDb } from '../lib/mongodb';
import { runPartnersDb, runPartnersRpc } from '../lib/partners-engine';
import { PROJECTS, type KpdlProject } from './kpdl-projects-2026-11-29.data.mts';

const APPLY = process.argv.includes('--apply');
const DEVELOPER = 'Kolte Patil Developers';
const SOURCE_LABEL = 'Details source';
const SOURCE_VALUE = 'KPDL portfolio sheet (Pune & Mumbai), August 2026';
const ACTOR = { authed: true, userEmail: 'script:kpdl-go-live' };

/** "₹77 Lakh onwards", "₹97 Lakh – 1.02 Cr", "₹99.5 Lakh / ₹92 Lakh" → amounts in crore. Sold out → none. */
function pricesCr(s: string): number[] {
  if (/sold/i.test(s)) return [];
  const out: number[] = [];
  // "97 Lakh – 1.02 Cr": the first figure takes its own unit
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)\s*(Cr|Lakh)?(?:\s*[–-]\s*(\d+(?:\.\d+)?))?\s*(Cr|Lakh)/gi)) {
    const unit = (u: string) => (/cr/i.test(u) ? 1 : 0.01);
    out.push(+m[1] * unit(m[2] || m[4]));
    if (m[3]) out.push(+m[3] * unit(m[4]));
  }
  return out;
}

/** Carpet sq ft numbers from the area cell. */
function areas(s: string): number[] {
  return [...s.matchAll(/(\d{1,2},\d{3}|\d{3,5})/g)].map((m) => +m[1].replace(',', '')).filter((n) => n >= 150 && n <= 20000);
}

function configs(p: KpdlProject): string[] {
  const set = new Set<string>();
  for (const [c] of p.units) {
    for (const m of c.matchAll(/(\d(?:\.5)?)(?:\s*&\s*(\d))?\s*BHK/gi)) {
      for (const n of [m[1], m[2]].filter(Boolean)) set.add(+n >= 5 ? '5+ BHK' : `${n} BHK`);
    }
    if (/duplex/i.test(c)) set.add('Duplex');
  }
  return [...set];
}

function fields(p: KpdlProject): Record<string, unknown> {
  const priced = p.units.flatMap(([, , pr]) => pricesCr(pr));
  const carpets = p.units.flatMap(([, a]) => areas(a));
  const details: { label: string; value: string }[] = [
    ...(p.conn ? [{ label: 'Connectivity', value: p.conn }] : []),
    { label: 'Payment plan', value: 'CLP (construction-linked plan)' },
    { label: 'Pricing', value: 'Starting quote prices — floor rise, PLC & maintenance extra' },
    { label: 'Possession', value: p.poss },
    ...(p.extra || []).map(([label, value]) => ({ label, value })),
  ];
  return {
    project_name: p.name, developer_name: DEVELOPER, project_type: p.type,
    construction_status: p.cs, sales_status: p.sales || null,
    country: 'India', state: p.state, city: p.city, locality: p.locality, address: p.address,
    currency: 'INR', price_unit: 'Crore',
    price_min: priced.length ? Math.round(Math.min(...priced) * 100) / 100 : null,
    price_max: priced.length > 1 && Math.max(...priced) !== Math.min(...priced) ? Math.round(Math.max(...priced) * 100) / 100 : null,
    price_on_request: !priced.length,
    configurations: configs(p), area_unit: 'sq ft',
    carpet_area_min: carpets.length ? Math.min(...carpets) : null,
    carpet_area_max: carpets.length > 1 ? Math.max(...carpets) : null,
    possession_date_target: p.poss,
    short_description: p.desc,
    key_usps: p.usps.join(' • '),
    amenities: p.amen,
    unit_mix: p.units.map(([config, area, price]) => ({ config, area, price })),
    land_area_acres: p.land ?? null, towers: p.towers ?? null, floors: p.floors ?? null,
    _details: details,
  };
}

const db = await getDb();
const subs = db.collection<any>('project_submissions');
const projects = db.collection<any>('projects');
const pins = db.collection<any>('pins');

type Plan =
  | { kind: 'update'; p: KpdlProject; sub: any; patch: Record<string, unknown> }
  | { kind: 'create'; p: KpdlProject; doc: Record<string, unknown> };
const plans: Plan[] = [];

for (const p of PROJECTS) {
  const { _details, ...f } = fields(p) as any;
  if (p.sub) {
    const sub = await subs.findOne({ id: p.sub });
    if (!sub) throw new Error(`${p.name}: submission ${p.sub} missing`);
    // Publishing rebuilds the live project from the submission, so never blank a value the live page shows.
    const live = sub.published_project_id ? await projects.findOne({ id: sub.published_project_id }) : null;
    const isEmpty = (v: unknown) => v == null || v === '' || (Array.isArray(v) && !v.length);
    for (const k of Object.keys(f)) if (isEmpty(f[k]) && !isEmpty(sub[k])) f[k] = sub[k];
    for (const k of Object.keys(f)) if (isEmpty(f[k]) && live && !isEmpty(live[k])) f[k] = live[k];
    if (isEmpty(sub.rera_numbers) && live && !isEmpty(live.rera_numbers)) f.rera_numbers = live.rera_numbers;
    const kept = (Array.isArray(sub.additional_details) ? sub.additional_details : [])
      .filter((d: any) => !(_details as any[]).some((n) => n.label === d.label) && d.label !== SOURCE_LABEL);
    plans.push({ kind: 'update', p, sub, patch: { ...f, additional_details: [..._details, ...kept, { label: SOURCE_LABEL, value: SOURCE_VALUE }], updated_at: new Date().toISOString() } });
    continue;
  }
  const dupe = await subs.findOne({ project_name: { $regex: new RegExp(`^${p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') } });
  if (dupe) throw new Error(`${p.name}: a submission with this name already exists (${dupe.id}) — link it with \`sub\``);
  let lat: number, lng: number;
  if (p.at) [lat, lng] = p.at;
  else if (p.near) {
    const anchor = await pins.findOne({ id: p.near });
    if (!anchor) throw new Error(`${p.name}: anchor pin ${p.near} missing`);
    lat = +(anchor.lat + 0.0012).toFixed(7); // ~130 m north so both pins stay clickable
    lng = +(anchor.lng + 0.0006).toFixed(7);
  } else throw new Error(`${p.name}: needs \`at\` or \`near\``);
  const note = p.pinNote || (p.near ? 'Placed beside a neighbouring Kolte Patil project — fine-tune the pin in the Map Editor' : null);
  plans.push({
    kind: 'create', p,
    doc: {
      ...f, lat, lng, status: 'submitted', source: 'admin',
      additional_details: [..._details, { label: SOURCE_LABEL, value: SOURCE_VALUE }, ...(note ? [{ label: 'Map location', value: note }] : [])],
    },
  });
}

for (const pl of plans) {
  const f: any = pl.kind === 'update' ? pl.patch : pl.doc;
  console.log(`${(pl.kind === 'update' ? 'UPDATE' : 'NEW').padEnd(7)} ${pl.p.name.padEnd(42)} ${pl.p.city.padEnd(12)} ${String(f.price_min ?? '-').padStart(5)}–${String(f.price_max ?? '').padEnd(5)} Cr  ${f.carpet_area_min ?? '-'}–${f.carpet_area_max ?? ''} sqft  units:${pl.p.units.length}  [${f.configurations.join(', ')}]  ${f.lat != null ? `@${f.lat},${f.lng}` : ''}`);
}
console.log(`\n${plans.filter((x) => x.kind === 'update').length} updates, ${plans.filter((x) => x.kind === 'create').length} new.`);
if (!APPLY) { console.log('\nDry run. Pass --apply to write and publish.'); process.exit(0); }

// ---- apply
const dir = path.resolve(`migration/backup/pg-snapshot-${new Date().toISOString().replace(/[:.]/g, '-')}-before-kpdl-go-live`);
mkdirSync(dir, { recursive: true });
const updates = plans.filter((x): x is Extract<Plan, { kind: 'update' }> => x.kind === 'update');
const beforeProjects = await projects.find({ submission_id: { $in: updates.map((x) => x.sub.id) } }).toArray();
writeFileSync(path.join(dir, 'before.json'), JSON.stringify({ submissions: updates.map((x) => x.sub), projects: beforeProjects }, null, 1));
console.log(`backup → ${path.relative(process.cwd(), dir)}/before.json`);

const results: string[] = [];
for (const pl of plans) {
  let id: string;
  let media: Record<string, unknown> | undefined;
  if (pl.kind === 'update') {
    id = pl.sub.id;
    await subs.updateOne({ id }, { $set: pl.patch });
    // Re-publish with the media already live so photos/brochure are kept.
    const live = pl.sub.published_project_id ? await projects.findOne({ id: pl.sub.published_project_id }) : null;
    media = live ? {
      cover_image_url: live.cover_image_url ?? null, gallery_urls: live.gallery_urls || [], brochure_url: live.brochure_url ?? null,
      rera_qr_url: live.rera_qr_url ?? null, floor_plan_urls: live.floor_plan_urls || [], payment_plan_url: live.payment_plan_url ?? null,
    } : undefined;
  } else {
    const r = await runPartnersDb({ table: 'project_submissions', action: 'insert', values: pl.doc, returning: true, single: true });
    if (r.error) { results.push(`${pl.p.name}: INSERT ERROR ${r.error.message}`); continue; }
    id = (r.data as any).id;
  }
  const r = await runPartnersRpc('admin_publish', { p_id: id, p_media: media }, ACTOR);
  results.push(`${pl.p.name}: ${r.error ? `PUBLISH ERROR ${r.error.message}` : `${(r.data as any).map_note} (project ${(r.data as any).project_id})`}`);
}
console.log(results.join('\n'));
process.exit(0);
