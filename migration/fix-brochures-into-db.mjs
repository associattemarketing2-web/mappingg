// node --env-file=.env migration/fix-brochures-into-db.mjs [--apply]
//
// Brochures into the database (3 Dec 2026). Every brochure, floor plan and payment plan the
// super admin uploads in the project form is stored in Postgres (partners_media) and the map
// card reads it from there for every login. Two kinds of projects did not follow that:
//
//   1. Pins whose brochure_url still points at the old Supabase storage
//      (kgnhxtrlccsyxmnmnokc.supabase.co), which no longer exists — the Brochure tile looked
//      available but could not open. Their brochure picture is still in the database (the
//      pin's brochure_image), so it is stored as the project's brochure file, the same way the
//      form stores an upload: submission-media/admin/<submission>/<file> + project-media/
//      <submission>/<file>, the submission's brochure_path and published_media, the live
//      project's brochure_url and the pin's brochure_url.
//   2. A live project whose brochure was uploaded on a duplicate submission whose pin was
//      later removed (Mantra Melange): the live submission, project and pin get that file.
//
// Without --apply it only prints what it would change. Safe to run again: projects that
// already have a brochure in the database are left alone.

import { randomBytes } from 'node:crypto';
import pg from 'pg';

const APPLY = process.argv.includes('--apply');
const DEAD = 'https://kgnhxtrlccsyxmnmnokc.supabase.co/';
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
const publicUrl = (path) => `/api/partners/storage?bucket=project-media&path=${encodeURIComponent(path)}&public=1`;
const log = (...a) => console.log(APPLY ? '[apply]' : '[dry-run]', ...a);

async function saveMedia(bucket, path, type, buf) {
  const filename = `${bucket}/${path}`;
  await db.query('DELETE FROM partners_media WHERE filename = $1', [filename]);
  await db.query('INSERT INTO partners_media (filename, content_type, metadata, data) VALUES ($1, $2, $3::jsonb, $4)',
    [filename, type, JSON.stringify({ bucket, path }), buf]);
}
const setDoc = (table, id, patch) => db.query(`UPDATE ${table} SET doc = doc || $2::jsonb WHERE id::text = $1`, [id, JSON.stringify(patch)]);

/** Point the live submission, project and pin at one stored brochure. */
async function link({ sub, projectId, pinId, subPath, url }) {
  const [s] = await rows('SELECT doc FROM project_submissions WHERE id::text = $1', [sub]);
  const media = { ...(s?.doc?.published_media || {}), [subPath]: url };
  await setDoc('project_submissions', sub, { brochure_path: subPath, published_media: media });
  await setDoc('projects', projectId, { brochure_url: url });
  await setDoc('pins', pinId, { brochure_url: url });
}

let changed = 0;
await db.query('BEGIN');
try {
  // 1. Brochures on the old Supabase storage → the pin's stored brochure picture.
  const dead = await rows(`SELECT p.id, p.doc->>'title' title, p.doc->>'brochure_image' img, pr.id::text project_id, pr.doc->>'submission_id' sub
    FROM pins p LEFT JOIN projects pr ON pr.id::text = p.doc->>'intake_project_id'
    WHERE p.doc->>'brochure_url' LIKE $1`, [DEAD + '%']);
  for (const p of dead) {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/s.exec(p.img || '');
    if (!m) { log(`SKIP ${p.title}: no stored brochure picture`); continue; }
    if (!p.project_id || !p.sub) { log(`SKIP ${p.title}: no project / submission linked to the pin`); continue; }
    const buf = Buffer.from(m[2], 'base64');
    const ext = m[1] === 'image/png' ? 'png' : m[1] === 'image/webp' ? 'webp' : 'jpg';
    const name = `${randomBytes(4).toString('hex')}-brochure.${ext}`;
    const subPath = `admin/${p.sub}/${name}`, pubPath = `${p.sub}/${name}`, url = publicUrl(pubPath);
    log(`${p.title}: brochure picture (${Math.round(buf.length / 1024)} KB) → database, project ${p.project_id}`);
    if (APPLY) {
      await saveMedia('submission-media', subPath, m[1], buf);
      await saveMedia('project-media', pubPath, m[1], buf);
      await link({ sub: p.sub, projectId: p.project_id, pinId: p.id, subPath, url });
    }
    changed++;
  }

  // 2. Live projects with no brochure whose same-name duplicate submission has one stored.
  const orphans = await rows(`SELECT pin.id pin_id, pin.doc->>'title' title, pr.id::text project_id, pr.doc->>'submission_id' sub,
      d.doc->>'brochure_path' path, d.doc->'published_media'->>(d.doc->>'brochure_path') url
    FROM pins pin
    JOIN projects pr ON pr.id::text = pin.doc->>'intake_project_id' AND pr.doc->>'is_live' = 'true'
    JOIN project_submissions d ON lower(d.doc->>'project_name') = lower(pr.doc->>'project_name') AND d.id::text <> pr.doc->>'submission_id'
    WHERE COALESCE(pin.doc->>'hidden', 'false') <> 'true'
      AND COALESCE(pr.doc->>'brochure_url', '') = '' AND COALESCE(pin.doc->>'brochure_url', '') = ''
      AND COALESCE(d.doc->>'brochure_path', '') <> ''
      AND NOT EXISTS (SELECT 1 FROM pins o WHERE o.id::text = d.doc->>'source_pin_id')`);
  for (const o of orphans) {
    if (!o.url) { log(`SKIP ${o.title}: duplicate's brochure was never published`); continue; }
    const [f] = await rows('SELECT 1 FROM partners_media WHERE filename = $1', [`submission-media/${o.path}`]);
    if (!f) { log(`SKIP ${o.title}: duplicate's brochure file is missing`); continue; }
    log(`${o.title}: brochure from its duplicate submission → live project ${o.project_id}`);
    if (APPLY) await link({ sub: o.sub, projectId: o.project_id, pinId: o.pin_id, subPath: o.path, url: o.url });
    changed++;
  }

  await db.query(APPLY ? 'COMMIT' : 'ROLLBACK');
} catch (e) {
  await db.query('ROLLBACK');
  throw e;
} finally {
  await db.end();
}
console.log(`${APPLY ? 'Fixed' : 'Would fix'} ${changed} project(s).${APPLY ? ' The map shows them within 10 minutes (server cache).' : ' Run with --apply to save.'}`);
