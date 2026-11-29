// One-off (28 Nov 2026): fill EMPTY possession / configuration / price / RERA no. on live pins from a Google search
// (builder site or RERA registry first; a listing portal only when neither has it — user approved 28 Nov, labelled).
//
//   node --env-file=.env migration/fill-four-fields-2026-11-28.mjs <facts.jsonl>            (dry run)
//   node --env-file=.env migration/fill-four-fields-2026-11-28.mjs <facts.jsonl> --apply    (backup, write)
//   node --env-file=.env migration/fill-four-fields-2026-11-28.mjs --revert=<backup dir>     (restore the changed docs)
//
// facts.jsonl, one line per project:
//   { id, title, poss?: "YYYY-MM", cfg?: ["2 BHK", ...], price?: {min, max?, unit: "Lakh"|"Crore"}, rera?: ["P5..."],
//     src: { poss?: "<url or 'name: url'>", cfg?, price?, rera? } }      // every given field needs a source
//
// Rules: a field is written only when it is empty on the pin AND the project AND the form. Nothing existing is
// changed; additional_details only gets new "<Field> source" rows. Hidden pins are skipped.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pg = require('pg');

const APPLY = process.argv.includes('--apply');
const REVERT = process.argv.find((a) => a.startsWith('--revert='))?.slice(9);
const TODAY = new Date().toISOString().slice(0, 10);
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL.replace(/[?&]sslmode=[^&]*/, ''), ssl: { rejectUnauthorized: false }, max: 2 });
const q = (sql, params) => pool.query(sql, params);

if (REVERT) {
  const b = JSON.parse(readFileSync(path.join(REVERT, 'before.json'), 'utf8'));
  for (const d of b.pins) await q(`UPDATE pins SET doc = $2::jsonb WHERE id = $1`, [d.id, JSON.stringify(d)]);
  for (const d of b.projects) await q(`UPDATE projects SET doc = $2::jsonb WHERE id = $1`, [d.id, JSON.stringify(d)]);
  for (const d of b.submissions) await q(`UPDATE project_submissions SET doc = $2::jsonb WHERE id = $1`, [d.id, JSON.stringify(d)]);
  console.log(`reverted ${b.pins.length} pins, ${b.projects.length} projects, ${b.submissions.length} forms`);
  await pool.end(); process.exit(0);
}

const FACTS = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!FACTS) throw new Error('pass <facts.jsonl>');
const facts = readFileSync(FACTS, 'utf8').trim().split('\n').filter((l) => l.trim() && !l.startsWith('//')).map((l) => JSON.parse(l));
for (const f of facts) {
  if (!f.id) throw new Error(`fact without pin id: ${f.title}`);
  if (f.poss && !/^\d{4}-\d{2}$/.test(f.poss)) throw new Error(`${f.title}: bad possession ${f.poss}`);
  if (f.price && (!['Lakh', 'Crore'].includes(f.price.unit) || !(+f.price.min > 0))) throw new Error(`${f.title}: bad price`);
  for (const k of ['poss', 'cfg', 'price', 'rera', 'sqft', 'mix', 'desc']) if (f[k] && !f.src?.[k]) throw new Error(`${f.title}: ${k} without source`);
}

// Pins don't have a hidden copy of the image here; the image column is big, keep it out of the backup diff
const { rows } = await q(`SELECT p.id AS pin_row, p.doc AS pin, pr.doc AS proj, s.doc AS sub
  FROM pins p LEFT JOIN projects pr ON pr.id = p.doc->>'intake_project_id' LEFT JOIN project_submissions s ON s.id = pr.doc->>'submission_id'
  WHERE p.doc->>'id' = ANY($1)`, [facts.map((f) => f.id)]);
const byId = new Map(rows.map((r) => [r.pin.id, r]));
const empty = (v) => v == null || v === '' || v === 0 || (Array.isArray(v) && v.length === 0);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const priceLabel = (pr) => {
  const u = pr.unit === 'Lakh' ? 'L' : 'Cr';
  return pr.max != null && +pr.max !== +pr.min ? `₹ ${+pr.min} – ${+pr.max} ${u}` : `₹ ${+pr.min} ${u} onwards`;
};
const NAMES = { poss: 'Possession', cfg: 'Configuration', price: 'Price', rera: 'RERA number', sqft: 'Area (sq ft)', mix: 'BHK-wise table', desc: 'Description' };

const plans = []; const log = [];
for (const f of facts) {
  const r = byId.get(f.id);
  if (!r) { console.log(`skip ${f.title}: pin not found`); continue; }
  const { pin, proj, sub } = r; const P = proj || {}; const S = sub || {};
  if (pin.hidden === true || pin.rejected === true) { console.log(`skip #${pin.number}: hidden`); continue; }
  if (f.title && f.title !== pin.title) { console.log(`skip #${pin.number}: title changed (${f.title} → ${pin.title})`); continue; }
  const pinSet = {}; const projSet = {}; const used = [];
  if (f.poss && empty(pin.possession_timeline) && empty(P.possession_date_target) && empty(P.possession_date_rera) && empty(S.possession_date_target) && empty(S.possession_date_rera)) {
    pinSet.possession_timeline = monthLabel(f.poss); if (proj) projSet.possession_date_target = f.poss; used.push('poss');
  }
  if (f.cfg?.length && empty(pin.configuration) && empty(P.configurations) && empty(S.configurations)) {
    pinSet.configuration = f.cfg.join(' / '); if (proj) projSet.configurations = f.cfg; used.push('cfg');
  }
  if (f.price && empty(pin.price) && empty(P.price_min) && empty(P.price_max) && empty(S.price_min) && empty(S.price_max) && !P.price_on_request && !S.price_on_request) {
    const label = priceLabel(f.price);
    pinSet.price = label;
    if (proj) Object.assign(projSet, { currency: 'INR', price_min: +f.price.min, price_max: f.price.max != null ? +f.price.max : null, price_unit: f.price.unit, price_on_request: false, price_label: label });
    used.push('price');
  }
  if (f.rera?.length && empty(pin.rera_number) && empty(P.rera_numbers) && empty(S.rera_numbers)) {
    pinSet.rera_number = f.rera.join(' '); if (proj) projSet.rera_numbers = f.rera; used.push('rera');
  }
  // area: the pin's sqft text; the project's carpet range only when the figure is carpet area and both are empty
  if (f.sqft && empty(pin.sqft)) {
    const fmt = (n) => Number(n).toLocaleString('en-IN');
    const b = f.sqft.basis ? ` ${f.sqft.basis}` : '';
    pinSet.sqft = f.sqft.max && +f.sqft.max !== +f.sqft.min ? `${fmt(f.sqft.min)} – ${fmt(f.sqft.max)} sq ft${b}` : `${fmt(f.sqft.min)} sq ft${b}`;
    if (proj && f.sqft.basis === 'carpet' && empty(P.carpet_area_min) && empty(P.carpet_area_max) && empty(S.carpet_area_min) && empty(S.carpet_area_max)) {
      Object.assign(projSet, { carpet_area_min: +f.sqft.min, carpet_area_max: +(f.sqft.max ?? f.sqft.min) });
      if (empty(P.area_unit)) projSet.area_unit = 'sq ft';
    }
    used.push('sqft');
  }
  // BHK-wise table: only when the project and the form have no rows yet
  if (f.mix?.length && proj && empty(P.unit_mix) && empty(S.unit_mix)) {
    projSet.unit_mix = f.mix.map((m) => ({ config: m.config, area: m.area || '', price: m.price || '' }));
    used.push('mix');
  }
  if (f.desc && empty(pin.description)) {
    pinSet.description = f.desc; if (proj && empty(P.short_description) && empty(S.short_description)) projSet.short_description = f.desc; used.push('desc');
  }
  if (!used.length) { console.log(`#${pin.number} ${pin.title}: nothing empty to fill`); continue; }
  const rowsAdd = used.map((k) => ({ label: `${NAMES[k]} source`, value: `${f.src[k]} (Google search, checked ${TODAY})` }));
  plans.push({ r, pinSet, projSet, rowsAdd });
  for (const k of used) log.push([pin.number, pin.title, NAMES[k], k === 'poss' ? pinSet.possession_timeline : k === 'cfg' ? pinSet.configuration : k === 'price' ? pinSet.price : k === 'rera' ? pinSet.rera_number : k === 'sqft' ? pinSet.sqft : k === 'mix' ? JSON.stringify(projSet.unit_mix) : pinSet.description, f.src[k]]);
}

for (const p of plans) console.log(`#${p.r.pin.number} ${p.r.pin.title}: ${JSON.stringify(p.pinSet)}`);
const by = {}; for (const c of log) by[c[2]] = (by[c[2]] || 0) + 1;
console.log(`\n${plans.length} projects, ${log.length} fields`, JSON.stringify(by));
if (!APPLY) { console.log('Dry run. Pass --apply to write.'); await pool.end(); process.exit(0); }

const dir = path.resolve(`migration/backup/pg-snapshot-${new Date().toISOString().replace(/[:.]/g, '-')}-before-four-fields`);
mkdirSync(dir, { recursive: true });
writeFileSync(path.join(dir, 'before.json'), JSON.stringify({ pins: plans.map((p) => p.r.pin), projects: plans.map((p) => p.r.proj).filter(Boolean), submissions: plans.map((p) => p.r.sub).filter(Boolean) }));
console.log(`backup → ${path.relative(process.cwd(), dir)}/before.json`);
const now = new Date().toISOString();
for (const { r, pinSet, projSet, rowsAdd } of plans) {
  await q(`UPDATE pins SET doc = doc || $2::jsonb WHERE id = $1`, [r.pin_row, JSON.stringify({ ...pinSet, updated_at: now })]);
  if (r.proj) await q(`UPDATE projects SET doc = doc || $2::jsonb WHERE id = $1`, [r.proj.id, JSON.stringify({ ...projSet, additional_details: [...(r.proj.additional_details || []), ...rowsAdd], updated_at: now })]);
  if (r.sub) await q(`UPDATE project_submissions SET doc = doc || $2::jsonb WHERE id = $1`, [r.sub.id, JSON.stringify({ ...projSet, additional_details: [...(r.sub.additional_details || []), ...rowsAdd], updated_at: now })]);
}
const LOG = path.resolve(`seo-doc/enrichment/live-project-enrichment/FOUR-FIELDS-${TODAY}-${Date.now()}.csv`);
mkdirSync(path.dirname(LOG), { recursive: true });
const cell = (x) => `"${String(x).replace(/"/g, '""')}"`;
writeFileSync(LOG, ['pin_number,project,field,new_value,source,checked_on', ...log.map((c) => [...c, TODAY].map(cell).join(','))].join('\n') + '\n');
console.log(`log → ${path.relative(process.cwd(), LOG)} (${log.length} rows)`);
await pool.end();
