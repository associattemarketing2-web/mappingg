// One-off (29 Nov 2026), approved by the user: delete the 3 hidden pins that have no data at all (#920, #921, #936)
// and set developer "Associatte Proptech Pvt Ltd" + configuration "Land" on the two land listings (#73, #74).
// Goes through runDbOp, so the old version of every pin is kept in pins_history (Deleted pins / Backups can restore).
//   npx tsx --env-file=.env migration/pins-cleanup-2026-11-29.mts           (dry run)
//   npx tsx --env-file=.env migration/pins-cleanup-2026-11-29.mts --apply
import { runDbOp } from '../lib/db-engine';
import { query } from '../lib/pg';

const APPLY = process.argv.includes('--apply');
const t = (v: unknown) => String(v ?? '').trim();
const { rows } = await query<{ id: string; doc: Record<string, unknown> }>(`SELECT id, doc - 'image' AS doc FROM pins WHERE doc->>'number' = ANY($1)`, [['920', '921', '936', '73', '74']]);
for (const r of rows) {
  const d = r.doc; const n = t(d.number);
  if (['920', '921', '936'].includes(n)) {
    const empty = !t(d.title) && !t(d.developer) && !t(d.location) && d.hidden === true;
    console.log(`#${n} empty hidden=${empty}`);
    if (!empty) continue;
    if (APPLY) console.log((await runDbOp({ table: 'pins', action: 'delete', filters: [{ op: 'eq', col: 'id', val: r.id }] }, true)).error ?? 'deleted');
  } else {
    const patch: Record<string, string> = {};
    if (!t(d.developer)) patch.developer = 'Associatte Proptech Pvt Ltd';
    if (!t(d.configuration)) patch.configuration = 'Land';
    console.log(`#${n} ${t(d.title)}:`, patch);
    if (APPLY && Object.keys(patch).length) console.log((await runDbOp({ table: 'pins', action: 'update', filters: [{ op: 'eq', col: 'id', val: r.id }], values: patch }, true)).error ?? 'updated');
  }
}
process.exit(0);
