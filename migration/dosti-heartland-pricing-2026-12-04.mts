// One-off (4 Dec 2026): add the launch pricing from "Dosti Project Preview - Nerul.pdf" to Dosti Heartland Phase-1
// (submission 7775e9f8…, pin #946) and re-publish with its current media. Add-only: other fields are kept.
//   node --env-file=.env --experimental-transform-types --import ./tests/register.mjs migration/dosti-heartland-pricing-2026-12-04.mts [--apply]
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { getDb } from '../lib/mongodb';
import { runPartnersRpc } from '../lib/partners-engine';

const APPLY = process.argv.includes('--apply');
const SUB = '7775e9f8-9c4c-454a-a016-48ac2515468b';
const db = await getDb();
const subs = db.collection<any>('project_submissions');
const projects = db.collection<any>('projects');
const sub = await subs.findOne({ id: SUB });
if (!sub) throw new Error('submission missing');

const pricing = [
  { label: 'Launch pricing', value: '2 BHK (800–850 sq ft carpet): ₹2.09 Cr++ · 3 BHK (950–1,000 sq ft carpet): ₹2.59 Cr++' },
  { label: 'Special EOI pricing', value: '2 BHK: ₹1.99 Cr++ · 3 BHK: ₹2.49 Cr++ (EOI benefit ₹10 Lakhs; first 99 units/EOIs only)' },
  { label: 'EOI token amount', value: '₹99,000 for 2 BHK · ₹1.44 Lakh for 3 BHK (100% refundable, limited-time offer)' },
  { label: 'Pricing note', value: 'Indicative starting prices; govt. taxes and other charges extra. Varies by unit. T&C apply.' },
  { label: 'Pricing source', value: 'Dosti Project Preview – Nerul (developer presentation), Dec 2026' },
];
const patch = {
  configurations: ['2 BHK', '3 BHK'],
  price_min: 2.09, price_max: 2.59, price_unit: 'Crore', price_on_request: false,
  carpet_area_min: 800, carpet_area_max: 1000, area_unit: 'sq ft',
  unit_mix: [
    { config: '2 BHK', area: '800–850 sq ft', price: '₹2.09 Cr++ (EOI ₹1.99 Cr++)' },
    { config: '3 BHK', area: '950–1,000 sq ft', price: '₹2.59 Cr++ (EOI ₹2.49 Cr++)' },
  ],
  additional_details: [...(sub.additional_details || []).filter((d: any) => !pricing.some((p) => p.label === d.label)), ...pricing],
  updated_at: new Date().toISOString(),
};
console.log(JSON.stringify(patch, null, 1));
if (!APPLY) { console.log('Dry run. Pass --apply.'); process.exit(0); }

const dir = path.resolve(`migration/backup/pg-snapshot-${new Date().toISOString().replace(/[:.]/g, '-')}-before-dosti-pricing`);
mkdirSync(dir, { recursive: true });
const live = sub.published_project_id ? await projects.findOne({ id: sub.published_project_id }) : null;
writeFileSync(path.join(dir, 'before.json'), JSON.stringify({ submission: sub, project: live }, null, 1));
await subs.updateOne({ id: SUB }, { $set: patch });
const media = live ? {
  cover_image_url: live.cover_image_url ?? null, gallery_urls: live.gallery_urls || [], brochure_url: live.brochure_url ?? null,
  rera_qr_url: live.rera_qr_url ?? null, floor_plan_urls: live.floor_plan_urls || [], payment_plan_url: live.payment_plan_url ?? null,
} : undefined;
const r = await runPartnersRpc('admin_publish', { p_id: SUB, p_media: media }, { authed: true, userEmail: 'script:dosti-heartland-pricing' });
console.log(r.error ? `PUBLISH ERROR ${r.error.message}` : `Published: ${(r.data as any).map_note}`);
process.exit(0);
