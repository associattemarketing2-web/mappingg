// One-off (4 Dec 2026): upload "Dosti Project Preview - Nerul.pdf" as the brochure of Dosti Heartland Phase-1
// (submission 7775e9f8…, pin #946), add five of its pages as cover + gallery photos, fill two empty fields
// from it (add-only), and re-publish. The pin keeps its highlight, size and Dosti logo.
//   node --env-file=.env --experimental-transform-types --import ./tests/register.mjs migration/dosti-heartland-brochure-2026-12-04.mts <pdf> <img-dir> [--apply]
// <img-dir> holds hq_p01/15/16/10/11.jpg — brochure pages rendered at 1600 px wide (pypdfium2).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { getDb } from '../lib/mongodb';
import { query } from '../lib/pg';
import { runPartnersRpc } from '../lib/partners-engine';

const [PDF, IMG_DIR] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const APPLY = process.argv.includes('--apply');
const SUB = '7775e9f8-9c4c-454a-a016-48ac2515468b';
const PAGES = ['hq_p01.jpg', 'hq_p15.jpg', 'hq_p16.jpg', 'hq_p10.jpg', 'hq_p11.jpg']; // cover first

const publicUrl = (p: string) => `/api/partners/storage?bucket=project-media&path=${encodeURIComponent(p)}&public=1`;
async function putFile(bucket: string, p: string, buf: Buffer, type: string) {
  const filename = `${bucket}/${p}`;
  await query(`DELETE FROM "partners_media" WHERE filename = $1`, [filename]);
  await query(`INSERT INTO "partners_media" (filename, content_type, metadata, data) VALUES ($1, $2, $3::jsonb, $4)`,
    [filename, type, JSON.stringify({ bucket, path: p }), buf]);
}

const db = await getDb();
const subs = db.collection<any>('project_submissions');
const projects = db.collection<any>('projects');
const sub = await subs.findOne({ id: SUB });
if (!sub) throw new Error('submission missing');
const pdf = readFileSync(PDF);
const imgs = PAGES.map((f) => readFileSync(path.join(IMG_DIR, f)));

const paths = PAGES.map((f) => `${SUB}/brochure-${f.replace('hq_', '')}`);
const brochurePath = `${SUB}/dosti-heartland-project-preview-nerul.pdf`;
const add = [
  { label: 'Location (developer)', value: 'Nerul, directly opposite the D.Y. Patil Stadium, with hills at the rear' },
  { label: 'Photos', value: 'Brochure images; the developer marks them as AI-generated, for representational purposes only' },
];
const details = [...(sub.additional_details || []).filter((d: any) => !add.some((a) => a.label === d.label)), ...add];
const patch: Record<string, unknown> = {
  cover_image_path: paths[0], gallery_paths: paths.slice(1), brochure_path: brochurePath,
  additional_details: details, updated_at: new Date().toISOString(),
};
if (sub.land_area_acres == null) patch.land_area_acres = 10; // "10 ACRES" (brochure p15)
console.log(JSON.stringify({ ...patch, additional_details: add }, null, 1), `pdf ${Math.round(pdf.length / 1024)} KB`);
if (!APPLY) { console.log('Dry run. Pass --apply.'); process.exit(0); }

const live = sub.published_project_id ? await projects.findOne({ id: sub.published_project_id }) : null;
const dir = path.resolve(`migration/backup/pg-snapshot-${new Date().toISOString().replace(/[:.]/g, '-')}-before-dosti-brochure`);
mkdirSync(dir, { recursive: true });
writeFileSync(path.join(dir, 'before.json'), JSON.stringify({ submission: sub, project: live }, null, 1));

const published: Record<string, string> = { ...(sub.published_media || {}) };
for (const [i, p] of paths.entries()) {
  await putFile('submission-media', p, imgs[i], 'image/jpeg');
  await putFile('project-media', p, imgs[i], 'image/jpeg');
  published[p] = publicUrl(p);
}
await putFile('submission-media', brochurePath, pdf, 'application/pdf');
await putFile('project-media', brochurePath, pdf, 'application/pdf');
published[brochurePath] = publicUrl(brochurePath);

await subs.updateOne({ id: SUB }, { $set: { ...patch, published_media: published } });
const media = {
  cover_image_url: published[paths[0]], gallery_urls: paths.slice(1).map((p) => published[p]),
  brochure_url: published[brochurePath], rera_qr_url: live?.rera_qr_url ?? null,
  floor_plan_urls: live?.floor_plan_urls || [], payment_plan_url: live?.payment_plan_url ?? null,
};
const r = await runPartnersRpc('admin_publish', { p_id: SUB, p_media: media }, { authed: true, userEmail: 'script:dosti-heartland-brochure' });
console.log(r.error ? `PUBLISH ERROR ${r.error.message}` : `Published: ${(r.data as any).map_note}`, '| backup', path.relative(process.cwd(), dir));
process.exit(0);
