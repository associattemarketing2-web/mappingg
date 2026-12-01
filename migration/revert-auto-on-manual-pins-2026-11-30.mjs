// One-off (30 Nov 2026): take automation-added data back OFF the manually added pins (intake source map_pin / admin /
// excel / none), field by field, so they show only the data that was entered by hand. Scraped pins are not touched.
//
//   node --env-file=.env migration/revert-auto-on-manual-pins-2026-11-30.mjs <plan.json>            (dry run)
//   node --env-file=.env migration/revert-auto-on-manual-pins-2026-11-30.mjs <plan.json> --apply    (backup, write)
//   node --env-file=.env migration/revert-auto-on-manual-pins-2026-11-30.mjs --revert=<backup dir>   (put the removed values back)
//
// plan.json = { plan: [{ kind: 'pins'|'projects'|'submissions', id, pin, title, field, from, to }] }, built from the
// automation backups in migration/backup/pg-snapshot-*, pins_history (hand edits in the app) and submission_events
// (hand edits in the intake form). `to` is the last hand-entered value (or the value before any automation);
// `to` missing = the field did not exist before, so it is removed.
// Safety: a field is written only if its value in the database is still exactly `from` (anything edited by hand since
// the plan was made is left alone). Nothing is deleted; no pin is hidden, moved between tables or renumbered.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pg = require('pg');

const APPLY = process.argv.includes('--apply');
const REVERT = process.argv.find((a) => a.startsWith('--revert='))?.slice(9);
const TABLES = { pins: 'pins', projects: 'projects', submissions: 'project_submissions' };
// the direct host: the pooled one runs out of sessions (see lib/pg.ts)
const url = process.env.DATABASE_URL.replace('pooled.db.prisma.io', 'db.prisma.io').replace(/[?&]sslmode=[^&]*/, '');
const pool = new pg.Pool({ connectionString: url, ssl: { rejectUnauthorized: false }, max: 2 });
const q = (sql, params) => pool.query(sql, params);

const isEmpty = (v) => v == null || v === '' || (Array.isArray(v) && v.length === 0) || (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0);
const sortObj = (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((kk) => [kk, x[kk]])) : x);
const canon = (v) => (isEmpty(v) ? '<empty>' : JSON.stringify(v, sortObj));

async function writeFields(kind, id, sets, unsets) {
  const now = new Date().toISOString();
  await q(`UPDATE ${TABLES[kind]} SET doc = (doc - $3::text[]) || $2::jsonb WHERE doc->>'id' = $1`, [id, JSON.stringify({ ...sets, updated_at: now }), unsets]);
}

if (REVERT) {
  const b = JSON.parse(readFileSync(path.join(REVERT, 'before.json'), 'utf8'));
  let n = 0, skipped = 0;
  for (const r of b.records) {
    const { rows } = await q(`SELECT doc FROM ${TABLES[r.kind]} WHERE doc->>'id' = $1`, [r.id]);
    if (!rows[0]) continue;
    const sets = {}; const unsets = [];
    for (const f of r.fields) {
      if (canon(rows[0].doc[f.field]) !== canon(f.applied)) { skipped++; continue; } // edited by hand since
      if (f.field in r.before) sets[f.field] = r.before[f.field]; else unsets.push(f.field);
      n++;
    }
    if (Object.keys(sets).length || unsets.length) await writeFields(r.kind, r.id, sets, unsets);
  }
  console.log(`reverted ${n} fields, skipped ${skipped} edited since`);
  await pool.end(); process.exit(0);
}

const PLAN = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!PLAN) throw new Error('pass <plan.json>');
const { plan } = JSON.parse(readFileSync(PLAN, 'utf8'));
const byRec = new Map();
for (const p of plan) { const k = `${p.kind}|${p.id}`; if (!byRec.has(k)) byRec.set(k, []); byRec.get(k).push(p); }

const work = []; let stale = 0; const staleRows = [];
for (const [key, items] of byRec) {
  const [kind, id] = key.split('|');
  const { rows } = await q(`SELECT doc FROM ${TABLES[kind]} WHERE doc->>'id' = $1`, [id]);
  if (!rows[0]) { stale += items.length; continue; }
  const doc = rows[0].doc; const sets = {}; const unsets = []; const fields = [];
  for (const it of items) {
    if (canon(doc[it.field]) !== canon(it.from)) { stale++; staleRows.push(`#${it.pin} ${it.kind}.${it.field}`); continue; }
    if (it.to === undefined) unsets.push(it.field); else sets[it.field] = it.to;
    fields.push({ field: it.field, applied: it.to === undefined ? null : it.to });
  }
  if (fields.length) work.push({ kind, id, doc, sets, unsets, fields, pin: items[0].pin, title: items[0].title });
}
const count = work.reduce((n, w) => n + w.fields.length, 0);
console.log(`${work.length} records, ${count} fields to put back; ${stale} skipped (changed since the plan)`);
if (staleRows.length) console.log('skipped:', staleRows.slice(0, 40).join(', '));
if (!APPLY) { console.log('Dry run. Pass --apply to write.'); await pool.end(); process.exit(0); }

const dir = path.resolve(`migration/backup/pg-snapshot-${new Date().toISOString().replace(/[:.]/g, '-')}-before-revert-auto-on-manual`);
mkdirSync(dir, { recursive: true });
writeFileSync(path.join(dir, 'before.json'), JSON.stringify({ records: work.map((w) => ({ kind: w.kind, id: w.id, pin: w.pin, title: w.title, before: Object.fromEntries(w.fields.filter((f) => f.field in w.doc).map((f) => [f.field, w.doc[f.field]])), fields: w.fields })), full: work.map((w) => ({ kind: w.kind, doc: w.doc })) }));
console.log(`backup → ${path.relative(process.cwd(), dir)}/before.json`);
let done = 0;
for (const w of work) { await writeFields(w.kind, w.id, w.sets, w.unsets); done += w.fields.length; }
console.log(`written ${done} fields on ${work.length} records`);

// verify: every planned field now holds the planned value, every other field is unchanged
let bad = 0, otherChanged = 0;
for (const w of work) {
  const { rows } = await q(`SELECT doc FROM ${TABLES[w.kind]} WHERE doc->>'id' = $1`, [w.id]);
  const d = rows[0].doc; const touched = new Set(w.fields.map((f) => f.field));
  for (const f of w.fields) if (canon(d[f.field]) !== canon(f.applied)) bad++;
  for (const k of new Set([...Object.keys(d), ...Object.keys(w.doc)])) if (!touched.has(k) && k !== 'updated_at' && canon(d[k]) !== canon(w.doc[k])) otherChanged++;
}
console.log(`verify: ${bad} planned fields not as planned, ${otherChanged} other fields changed`);
await pool.end();
