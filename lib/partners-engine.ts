import { randomUUID, randomBytes } from 'crypto';
import { getDb, type Db } from './mongodb';
import { deleteProjectPin, hideProjectPin, syncProjectPin } from './intake-pins';
import { pinToSubmission } from './pin-to-intake';
import { moveToTrash } from './trash';
import { bustTable } from './data-cache';
import { PIN_OK, datasetInfo, enrichmentForProject, getScraped, importDataset, listEnriched, listScraped, markAdded, resetScraped, rowsForAdd, setDeleted, updateScraped } from './scraped';

// =============================================================================
// Partners intake engine (MongoDB)
// -----------------------------------------------------------------------------
// Reproduces, on MongoDB, the Supabase schema + RPCs + triggers the original
// "partners.mappingg.com" intake app relied on. The browser app runs verbatim
// against partners-shim.js, which serialises every call into one of:
//   - a generic db op    -> runPartnersDb()          (/api/partners/db)
//   - an RPC             -> RPCS[name]()             (/api/partners/rpc/[name])
//   - a storage/fn call  -> handled by their routes
//
// Collections (mirror the old Postgres tables 1:1, string uuid _id === id):
//   builders, project_submissions, submission_links, submission_events,
//   projects, counters
// =============================================================================

type AnyDoc = { _id: string; [k: string]: any };
function coll(db: Db, name: string) { return db.collection<AnyDoc>(name); }
const now = () => new Date().toISOString();
const genId = () => randomUUID();

export const PARTNER_TABLES = new Set([
  'builders', 'project_submissions', 'submission_links', 'submission_events', 'projects',
]);

function clean<T extends Record<string, any>>(doc: T | null): T | null {
  if (!doc) return doc;
  const { _id, ...rest } = doc as Record<string, any>;
  return rest as T;
}

// ------------------------------------------------------------------ sequences
async function nextSeq(db: Db, key: string): Promise<number> {
  // mongodb driver v6 returns the updated document directly (no ModifyResult
  // wrapper), so the counter lives at doc.value.
  const doc = await coll(db, 'counters').findOneAndUpdate(
    { _id: key },
    { $inc: { value: 1 } },
    { upsert: true, returnDocument: 'after' },
  );
  return ((doc as any) && (doc as any).value) || 1;
}

function pad(n: number, width: number) { return String(n).padStart(width, '0'); }

async function genBuilderCode(db: Db, companyName: string): Promise<string> {
  const prefix = (String(companyName || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4)) || 'BLDR';
  const seq = await nextSeq(db, 'builder_code');
  return `${prefix}-${pad(seq, 3)}`;
}
async function genRefCode(db: Db): Promise<string> {
  const seq = await nextSeq(db, 'submission_ref');
  return `MAP-SUB-${pad(seq, 5)}`;
}
async function genLinkTag(db: Db): Promise<string> {
  const seq = await nextSeq(db, 'link_tag');
  return `LNK-${pad(seq, 4)}`;
}
function genToken(): string {
  // url-safe, ~22 chars
  return randomBytes(18).toString('base64').replace(/[+/=]/g, '').slice(0, 22);
}

function slugify(s: string): string {
  return String(s || '').toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'project';
}
async function uniqueSlug(db: Db, base: string, ownId?: string): Promise<string> {
  let slug = slugify(base);
  let i = 1;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const hit = await coll(db, 'projects').findOne({ slug });
    if (!hit || hit.id === ownId) return slug;
    i += 1;
    slug = `${slugify(base)}-${i}`;
  }
}

// --------------------------------------------------------------------- events
type Actor = 'admin' | 'builder' | 'system';
async function logEvent(db: Db, submissionId: string, action: string, actor: Actor, details: any = {}) {
  await coll(db, 'submission_events').insertOne({
    _id: genId(), id: genId(), submission_id: submissionId, action, actor, details, created_at: now(),
  } as AnyDoc);
}

// ------------------------------------------------------------- embedded joins
// Relationship map for the handful of embedded selects the app issues, e.g.
// project_submissions.select('*, builder:builders(...), link:submission_links(...)')
type Rel = { table: string; local: string; foreign: string; many: boolean };
const JOINS: Record<string, Record<string, Rel>> = {
  project_submissions: {
    builder: { table: 'builders', local: 'builder_id', foreign: 'id', many: false },
    link: { table: 'submission_links', local: 'link_id', foreign: 'id', many: false },
  },
  builders: {
    links: { table: 'submission_links', local: 'id', foreign: 'builder_id', many: true },
    subs: { table: 'project_submissions', local: 'id', foreign: 'builder_id', many: true },
  },
};

// Split a PostgREST-style select list at top level, respecting parentheses.
function splitSelect(columns: string): string[] {
  const parts: string[] = [];
  let depth = 0, cur = '';
  for (const ch of columns) {
    if (ch === '(') { depth++; cur += ch; }
    else if (ch === ')') { depth--; cur += ch; }
    else if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

type Embed = { alias: string; cols: string };
function parseEmbeds(columns: string | undefined): Embed[] {
  if (!columns || columns === '*') return [];
  const embeds: Embed[] = [];
  for (const seg of splitSelect(columns)) {
    const m = /^([a-z0-9_]+)\s*(?::\s*([a-z0-9_]+))?\s*\((.*)\)$/i.exec(seg);
    if (m) embeds.push({ alias: m[2] ? m[1] : m[1], cols: m[3] });
  }
  return embeds;
}

async function attachJoins(db: Db, table: string, rows: AnyDoc[], columns?: string): Promise<AnyDoc[]> {
  const embeds = parseEmbeds(columns);
  const relMap = JOINS[table] || {};
  for (const e of embeds) {
    const rel = relMap[e.alias];
    if (!rel) { rows.forEach((r) => { r[e.alias] = null; }); continue; }
    const keys = Array.from(new Set(rows.map((r) => r[rel.local]).filter((v) => v != null)));
    if (!keys.length) { rows.forEach((r) => { r[e.alias] = rel.many ? [] : null; }); continue; }
    const related = (await coll(db, rel.table).find({ [rel.foreign]: { $in: keys } }).toArray())
      .map((d) => clean(d as AnyDoc)!);
    if (rel.many) {
      const grouped = new Map<any, any[]>();
      for (const rr of related) {
        const k = (rr as any)[rel.foreign];
        if (!grouped.has(k)) grouped.set(k, []);
        grouped.get(k)!.push(rr);
      }
      rows.forEach((r) => { r[e.alias] = grouped.get(r[rel.local]) || []; });
    } else {
      const byKey = new Map(related.map((rr) => [(rr as any)[rel.foreign], rr]));
      rows.forEach((r) => { r[e.alias] = byKey.get(r[rel.local]) || null; });
    }
  }
  return rows;
}

// ------------------------------------------------------------- generic db ops
export type Filter = { op: 'eq'; col: string; val: unknown } | { op: 'in'; col: string; vals: unknown[] };
export interface DbOp {
  table: string;
  action: 'select' | 'insert' | 'update' | 'delete' | 'upsert';
  columns?: string;
  filters?: Filter[];
  order?: { col: string; ascending: boolean };
  limit?: number;
  single?: boolean;
  values?: Record<string, unknown> | Record<string, unknown>[];
  returning?: boolean;
}
export interface DbResult { data: unknown; error: { message: string; code?: string } | null; status: number; }
const err = (message: string, status: number, code?: string): DbResult => ({ data: null, error: { message, code }, status });

function buildQuery(filters?: Filter[]): Record<string, unknown> {
  const q: Record<string, unknown> = {};
  for (const f of filters || []) {
    if (f.op === 'eq') q[f.col] = f.val;
    else if (f.op === 'in') q[f.col] = { $in: f.vals };
  }
  return q;
}

async function prepareInsertDoc(db: Db, table: string, v: Record<string, any>): Promise<AnyDoc> {
  const doc: Record<string, any> = { ...v };
  if (doc.id == null) doc.id = genId();
  doc._id = String(doc.id);
  if (doc.created_at == null) doc.created_at = now();
  doc.updated_at = now();

  if (table === 'project_submissions') {
    if (!doc.ref_code) doc.ref_code = await genRefCode(db);
    if (!doc.status) doc.status = 'draft';
    if (!doc.source) doc.source = 'admin';
    if (doc.flags == null) doc.flags = {};
    if (doc.has_unpublished_changes == null) doc.has_unpublished_changes = false;
  } else if (table === 'builders') {
    if (!doc.code) doc.code = await genBuilderCode(db, doc.company_name || '');
    if (!doc.country) doc.country = 'India';
  } else if (table === 'submission_links') {
    if (!doc.token) doc.token = genToken();
    if (!doc.tag) doc.tag = await genLinkTag(db);
    if (doc.is_active == null) doc.is_active = true;
    if (doc.open_count == null) doc.open_count = 0;
  }
  return doc as AnyDoc;
}

export async function runPartnersDb(op: DbOp): Promise<DbResult> {
  if (!PARTNER_TABLES.has(op.table)) return err('Unknown table', 400);
  const db = await getDb();
  const c = coll(db, op.table);
  try {
    switch (op.action) {
      case 'select': {
        const query = buildQuery(op.filters);
        let cursor = c.find(query);
        if (op.order) cursor = cursor.sort({ [op.order.col]: op.order.ascending ? 1 : -1 });
        if (op.limit != null) cursor = cursor.limit(op.limit);
        let rows = (await cursor.toArray()).map((d) => clean(d as AnyDoc)!) as AnyDoc[];
        rows = await attachJoins(db, op.table, rows, op.columns);
        if (op.single) {
          if (!rows.length) return err('No rows found', 406, 'PGRST116');
          return { data: rows[0], error: null, status: 200 };
        }
        return { data: rows, error: null, status: 200 };
      }
      case 'insert': {
        const input = Array.isArray(op.values) ? op.values : [op.values || {}];
        const docs: AnyDoc[] = [];
        for (const v of input) docs.push(await prepareInsertDoc(db, op.table, v as Record<string, any>));
        await c.insertMany(docs);
        if (op.table === 'project_submissions') {
          for (const d of docs) {
            const actor: Actor = d.source === 'link' ? 'builder' : 'admin';
            await logEvent(db, d.id, 'created', actor, { source: d.source });
          }
        }
        if (op.returning || op.single) {
          const out = docs.map((d) => clean(d));
          return { data: op.single ? out[0] : out, error: null, status: 201 };
        }
        return { data: null, error: null, status: 201 };
      }
      case 'update': {
        const query = buildQuery(op.filters);
        const patch = { ...(op.values as Record<string, any>) };
        delete patch.id; delete patch._id;
        patch.updated_at = now();

        if (op.table === 'project_submissions') {
          const affected = await c.find(query).toArray();
          for (const existing of affected) {
            const changed: Record<string, unknown> = {};
            for (const [k, nv] of Object.entries(patch)) {
              if (k === 'updated_at' || k === 'flags') continue;
              if (JSON.stringify((existing as any)[k]) !== JSON.stringify(nv)) changed[k] = nv;
            }
            if (Object.keys(changed).length) await logEvent(db, (existing as any).id, 'edited', 'admin', changed);
          }
        }
        await c.updateMany(query, { $set: patch });
        if (op.returning || op.single) {
          let rows = (await c.find(query).toArray()).map((d) => clean(d as AnyDoc)!) as AnyDoc[];
          rows = await attachJoins(db, op.table, rows, op.columns);
          return { data: op.single ? rows[0] ?? null : rows, error: null, status: 200 };
        }
        return { data: null, error: null, status: 200 };
      }
      case 'delete': {
        await c.deleteMany(buildQuery(op.filters));
        return { data: null, error: null, status: 200 };
      }
      case 'upsert': {
        const input = Array.isArray(op.values) ? op.values : [op.values || {}];
        for (const v of input) {
          const doc = await prepareInsertDoc(db, op.table, v as Record<string, any>);
          await c.replaceOne({ _id: doc._id }, doc, { upsert: true });
        }
        return { data: null, error: null, status: 200 };
      }
      default:
        return err('Unsupported action', 400);
    }
  } catch (e) {
    console.error('[partners-engine]', op.table, op.action, e);
    return err('Database error', 500);
  }
}

// ================================================================= RPCs =======
export interface RpcCtx { authed: boolean; userEmail?: string | null; }
type RpcFn = (params: any, ctx: RpcCtx) => Promise<DbResult>;

function formatPrice(sub: any): string {
  if (sub.price_on_request) return 'Price on request';
  const sym: Record<string, string> = { INR: '₹', AED: 'AED', USD: '$', GBP: '£', EUR: '€' };
  const s = sym[sub.currency || 'INR'] || (sub.currency || '');
  const unit: Record<string, string> = { Crore: 'Cr', Lakh: 'L', Million: 'M', Thousand: 'K' };
  const u = unit[sub.price_unit as string] || (sub.price_unit || '');
  const a = sub.price_min, b = sub.price_max;
  if (a == null && b == null) return '';
  if (a != null && b != null && +a !== +b) return `${s} ${+a} – ${+b} ${u}`.trim();
  return `${s} ${+(a ?? b)} ${u}${b == null ? ' onwards' : ''}`.trim();
}

/** A submission's payment plans as clean {type, details, image_url} rows; `images` maps each
 *  row's uploaded image to its published link (older saves only had a list of types). */
function paymentPlansOf(sub: any, images: Record<string, string> = {}): { type: string; details: string; image_url: string | null }[] {
  const clean = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const rows = Array.isArray(sub.payment_plans)
    ? sub.payment_plans.map((r: any) => ({ type: clean(r?.type, 60), details: clean(r?.details, 300), image_url: (r?.image && images[r.image]) || null }))
    : (Array.isArray(sub.payment_plan_types) ? sub.payment_plan_types : []).map((t: unknown) => ({ type: clean(t, 60), details: '', image_url: null }));
  return rows.filter((r: { type: string; details: string; image_url: string | null }) => r.type || r.details || r.image_url).slice(0, 10);
}

const BUILDER_KEYS = [
  'project_name', 'project_type', 'construction_status', 'sales_status', 'developer_name',
  'country', 'state', 'city', 'locality', 'address', 'google_maps_link',
  'currency', 'price_min', 'price_max', 'price_unit', 'price_on_request',
  'configurations', 'area_unit', 'carpet_area_min', 'carpet_area_max',
  'launch_date', 'possession_date_rera', 'possession_date_target', 'rera_numbers',
  'key_usps', 'youtube_url', 'cover_image_path', 'gallery_paths', 'brochure_path',
  'rera_qr_path', 'media_folder_link', 'additional_details', 'builder_remarks',
  'unit_mix', 'floor_plan_paths', 'payment_plan_path', 'tour_360_url',
  'lat', 'lng', 'declaration_accepted',
];

async function findActiveLink(db: Db, token: string) {
  if (!token) return null;
  const link = await coll(db, 'submission_links').findOne({ token });
  return link ? (clean(link as AnyDoc) as any) : null;
}
function linkError(link: any): string | null {
  if (!link) return 'This link could not be found. Ask the Mappingg team for a new one.';
  if (!link.is_active) return 'This link has been switched off. Please contact the Mappingg team.';
  if (link.expires_at && new Date(link.expires_at) < new Date()) return 'This link has expired. Please ask the Mappingg team for a new one.';
  return null;
}

const RPCS: Record<string, RpcFn> = {
  // -------------------------------------------------------------- is_admin
  async is_admin(_p, ctx) {
    return { data: !!ctx.authed, error: null, status: 200 };
  },

  // -------------------------------------------------------------- admin_counts
  async admin_counts(_p, _ctx) {
    const db = await getDb();
    const subs = await coll(db, 'project_submissions').find({}, { projection: { status: 1, has_unpublished_changes: 1 } }).toArray();
    const by_status: Record<string, number> = {};
    let pending_updates = 0;
    for (const s of subs) {
      const st = (s as any).status || 'draft';
      by_status[st] = (by_status[st] || 0) + 1;
      if ((s as any).has_unpublished_changes) pending_updates += 1;
    }
    const builders = await coll(db, 'builders').countDocuments({});
    const live = await coll(db, 'projects').countDocuments({ is_live: true });
    const links = await coll(db, 'submission_links').find({ is_active: true }).toArray();
    const nowTs = Date.now();
    const active_links = links.filter((l) => !(l as any).expires_at || new Date((l as any).expires_at).getTime() > nowTs).length;
    return { data: { by_status, builders, live, pending_updates, active_links }, error: null, status: 200 };
  },

  // -------------------------------------------------------- admin_set_status
  async admin_set_status(p, _ctx) {
    const db = await getDb();
    const c = coll(db, 'project_submissions');
    const sub = await c.findOne({ id: p.p_id });
    if (!sub) return err('Submission not found', 404);
    const from = (sub as any).status;
    await c.updateOne({ id: p.p_id }, { $set: { status: p.p_status, updated_at: now() } });
    await logEvent(db, p.p_id, 'status_changed', 'admin', { from, to: p.p_status, note: p.p_note || null });
    if (p.p_note) await logEvent(db, p.p_id, 'note', 'admin', { note: p.p_note });
    const updated = clean(await c.findOne({ id: p.p_id }) as AnyDoc);
    return { data: updated, error: null, status: 200 };
  },

  // ---------------------------------------------------- admin_request_changes
  async admin_request_changes(p, _ctx) {
    const db = await getDb();
    const c = coll(db, 'project_submissions');
    const sub = await c.findOne({ id: p.p_id });
    if (!sub) return err('Submission not found', 404);
    await c.updateOne({ id: p.p_id }, {
      $set: {
        status: 'changes_requested',
        flags: p.p_flags || {},
        previous_flags: p.p_flags || {},
        change_request_message: p.p_message || null,
        updated_at: now(),
      },
    });
    await logEvent(db, p.p_id, 'changes_requested', 'admin', { flags: p.p_flags || {}, message: p.p_message || null });
    return { data: true, error: null, status: 200 };
  },

  // -------------------------------------------------------------- admin_publish
  async admin_publish(p, _ctx) {
    const db = await getDb();
    const c = coll(db, 'project_submissions');
    const sub = clean(await c.findOne({ id: p.p_id }) as AnyDoc) as any;
    if (!sub) return err('Submission not found', 404);
    if (!sub.project_name) return err('Project name is required before publishing.', 422);

    const media = p.p_media || {};
    const projectId = sub.published_project_id || genId();
    const existingProject = await coll(db, 'projects').findOne({ id: projectId });
    const slug = sub.slug || (existingProject as any)?.slug || (await uniqueSlug(db, `${sub.project_name}-${sub.city || ''}`, projectId));
    const nowTs = now();

    const projectDoc: AnyDoc = {
      _id: projectId, id: projectId, submission_id: sub.id, slug, is_live: true,
      featured: !!sub.featured,
      project_name: sub.project_name, project_type: sub.project_type,
      developer_name: sub.developer_name,
      construction_status: sub.construction_status, sales_status: sub.sales_status,
      country: sub.country, state: sub.state, city: sub.city, locality: sub.locality, address: sub.address,
      lat: sub.lat ?? null, lng: sub.lng ?? null,
      currency: sub.currency, price_min: sub.price_min ?? null, price_max: sub.price_max ?? null,
      price_unit: sub.price_unit, price_on_request: !!sub.price_on_request, price_label: formatPrice(sub),
      configurations: sub.configurations || [], area_unit: sub.area_unit,
      carpet_area_min: sub.carpet_area_min ?? null, carpet_area_max: sub.carpet_area_max ?? null,
      launch_date: sub.launch_date, possession_date_rera: sub.possession_date_rera, possession_date_target: sub.possession_date_target,
      rera_numbers: sub.rera_numbers || [], rera_verified_on: sub.rera_verified_on || null,
      short_description: sub.short_description, key_usps: sub.key_usps, amenities: sub.amenities || [],
      green_certification: sub.green_certification, green_rating: sub.green_rating,
      land_area_acres: sub.land_area_acres ?? null, towers: sub.towers ?? null, floors: sub.floors ?? null, total_units: sub.total_units ?? null,
      sales_contact_name: sub.sales_contact_name, sales_contact_phone: sub.sales_contact_phone,
      mandate_company: sub.mandate_company || null,
      // Channel partners only (app/api/sourcing-contact); stripped from every other pin read.
      sourcing_manager_name: sub.sourcing_manager_name || null, sourcing_manager_phone: sub.sourcing_manager_phone || null,
      youtube_url: sub.youtube_url, media_folder_link: sub.media_folder_link,
      // Google Drive links to the brochure / floor plans — shown to everyone, view only.
      brochure_link: sub.brochure_link || null, floor_plan_link: sub.floor_plan_link || null,
      payment_plan_link: sub.payment_plan_link || null,
      // Payment plans — one row per plan: its type (CLP, 20:80, 10:90, 25x4, 20x5, 10x10 or the
      // team's own) and details. Public (the details panel lists them).
      payment_plans: paymentPlansOf(sub, media.payment_plan_images && typeof media.payment_plan_images === 'object' ? media.payment_plan_images : {}),
      cover_image_url: media.cover_image_url || null, gallery_urls: media.gallery_urls || [],
      brochure_url: media.brochure_url || null, rera_qr_url: media.rera_qr_url || null,
      // Details panel extras: unit-type table, floor plans, payment plan, 360° tour.
      unit_mix: Array.isArray(sub.unit_mix) ? sub.unit_mix : [],
      floor_plan_urls: Array.isArray(media.floor_plan_urls) ? media.floor_plan_urls : [],
      payment_plan_url: media.payment_plan_url || null,
      // CP ladder (commission slabs) — approved channel partners only (app/api/project-quickview).
      cp_ladder_urls: Array.isArray(media.cp_ladder_urls) ? media.cp_ladder_urls : [],
      tour_360_url: sub.tour_360_url || null,
      additional_details: sub.additional_details || [],
      published_at: (existingProject as any)?.published_at || nowTs, updated_at: nowTs,
    };
    await coll(db, 'projects').replaceOne({ _id: projectId }, projectDoc, { upsert: true });
    // The details panel (lib/home/quickview.ts) caches live projects: drop that cache
    // so new Configuration / Area / Price rows show the moment this is published.
    bustTable('projects');

    await c.updateOne({ id: sub.id }, {
      $set: {
        status: 'published', published_project_id: projectId, published_at: nowTs,
        has_unpublished_changes: false, flags: {}, slug, updated_at: nowTs,
      },
    });
    await logEvent(db, sub.id, 'published', 'admin', {});

    // Put the project on the live map (the map reads `pins`, not `projects`).
    let map: { pin_id: string | null; pin_number: number | null; on_map: boolean; map_note: string };
    try {
      // A submission opened from an existing pin (admin_open_for_pin) updates that pin,
      // and never blanks a pin value its form left empty.
      const r = await syncProjectPin(
        // The pin it was opened from wins: that is the pin people click on the map.
        { ...projectDoc, pin_id: sub.source_pin_id || (existingProject as any)?.pin_id },
        sub.google_maps_link || undefined,
        { keepPinValues: !!sub.source_pin_id },
      );
      map = { pin_id: r.pinId, pin_number: r.number, on_map: r.onMap, map_note: r.note };
    } catch (e) {
      map = { pin_id: null, pin_number: null, on_map: false, map_note: `Published, but the map pin could not be created: ${e instanceof Error ? e.message : 'error'}` };
    }
    return { data: { project_id: projectId, ...map }, error: null, status: 200 };
  },

  // ------------------------------------------------------------ admin_unpublish
  async admin_unpublish(p, _ctx) {
    const db = await getDb();
    const c = coll(db, 'project_submissions');
    const sub = await c.findOne({ id: p.p_id });
    if (!sub) return err('Submission not found', 404);
    const pid = (sub as any).published_project_id;
    if (pid) {
      await coll(db, 'projects').updateOne({ id: pid }, { $set: { is_live: false, updated_at: now() } });
      bustTable('projects');
      await hideProjectPin(pid).catch(() => {}); // off the live map too
    }
    await c.updateOne({ id: p.p_id }, { $set: { updated_at: now() } });
    await logEvent(db, p.p_id, 'unpublished', 'admin', { note: p.p_note || null });
    return { data: true, error: null, status: 200 };
  },

  // --------------------------------------------------- admin_delete_submissions
  // Permanently delete submissions (bulk). A published one also loses its live
  // project and map pin — the pin delete is recorded, so Backups can restore it.
  async admin_delete_submissions(p, ctx) {
    const ids: string[] = Array.isArray(p.p_ids) ? p.p_ids.map(String).filter(Boolean) : [];
    if (!ids.length) return err('No projects selected', 400);
    const db = await getDb();
    const c = coll(db, 'project_submissions');
    const subs = await c.find({ id: { $in: ids } }).toArray();
    for (const sub of subs as any[]) {
      // Everything that belongs to the project goes to Backups → Recycle bin as
      // one entry (submission, its history, the live project and its map pin).
      const pid = sub.published_project_id;
      const events = await coll(db, 'submission_events').find({ submission_id: sub.id }).toArray();
      const project = pid ? await coll(db, 'projects').findOne({ id: pid }) : null;
      const pin = pid ? await db.collection('pins').findOne({ intake_project_id: String(pid) }) : null;
      await moveToTrash({
        kind: 'intake_project', label: sub.project_name || sub.ref_code || 'Untitled project',
        sub: [sub.ref_code, [sub.locality, sub.city].filter(Boolean).join(', '), sub.status].filter(Boolean).join(' · '),
        docs: [
          { collection: 'project_submissions', doc: sub },
          ...events.map((e) => ({ collection: 'submission_events', doc: e as Record<string, unknown> })),
          ...(project ? [{ collection: 'projects', doc: project as Record<string, unknown> }] : []),
          ...(pin ? [{ collection: 'pins', doc: pin as Record<string, unknown> }] : []),
        ],
        deletedBy: ctx.userEmail || undefined,
      });
      if (pid) {
        await deleteProjectPin(pid);
        await coll(db, 'projects').deleteOne({ id: pid });
        bustTable('projects');
      }
      await c.deleteOne({ id: sub.id });
      await coll(db, 'submission_events').deleteMany({ submission_id: sub.id });
    }
    return { data: { deleted: subs.length }, error: null, status: 200 };
  },

  // ------------------------------------------------------ admin_delete_builders
  // Delete builders (bulk) with their submission links; their projects stay.
  // Each builder goes to Backups → Recycle bin first, links included.
  async admin_delete_builders(p, ctx) {
    const ids: string[] = Array.isArray(p.p_ids) ? p.p_ids.map(String).filter(Boolean) : [];
    if (!ids.length) return err('No builders selected', 400);
    const db = await getDb();
    const builders = await coll(db, 'builders').find({ id: { $in: ids } }).toArray();
    for (const b of builders as any[]) {
      const links = await coll(db, 'submission_links').find({ builder_id: b.id }).toArray();
      await moveToTrash({
        kind: 'builder', label: b.company_name || b.code || 'Builder', sub: [b.code, b.contact_name, b.city].filter(Boolean).join(' · '),
        docs: [{ collection: 'builders', doc: b }, ...links.map((l) => ({ collection: 'submission_links', doc: l as Record<string, unknown> }))],
        deletedBy: ctx.userEmail || undefined,
      });
      await coll(db, 'submission_links').deleteMany({ builder_id: b.id });
      await coll(db, 'builders').deleteOne({ id: b.id });
    }
    return { data: { deleted: builders.length }, error: null, status: 200 };
  },

  // --------------------------------------------------------- admin_find_duplicates
  async admin_find_duplicates(p, _ctx) {
    const db = await getDb();
    const sub = clean(await coll(db, 'project_submissions').findOne({ id: p.p_id }) as AnyDoc) as any;
    if (!sub) return { data: [], error: null, status: 200 };
    const name = (sub.project_name || '').trim();
    const rera: string[] = Array.isArray(sub.rera_numbers) ? sub.rera_numbers : [];
    const out: any[] = [];

    const nameRe = name ? new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') : null;
    const subOr: any[] = [];
    if (nameRe) subOr.push({ project_name: { $regex: nameRe } });
    if (rera.length) subOr.push({ rera_numbers: { $in: rera } });
    if (subOr.length) {
      const subs = await coll(db, 'project_submissions').find({ id: { $ne: p.p_id }, $or: subOr }).limit(10).toArray();
      for (const s of subs) {
        const sc = clean(s as AnyDoc) as any;
        const reason = nameRe && nameRe.test(sc.project_name || '') ? 'Same project name' : 'Shared RERA number';
        out.push({ id: sc.id, name: sc.project_name, city: sc.city, reason, kind: 'submission', ref: sc.ref_code, status: sc.status });
      }
      const projs = await coll(db, 'projects').find({ submission_id: { $ne: p.p_id }, $or: subOr }).limit(10).toArray();
      for (const pr of projs) {
        const pc = clean(pr as AnyDoc) as any;
        const reason = nameRe && nameRe.test(pc.project_name || '') ? 'Same project name' : 'Shared RERA number';
        out.push({ id: pc.id, name: pc.project_name, city: pc.city, reason, kind: 'project', ref: pc.slug, status: pc.is_live ? 'live' : 'offline' });
      }
    }
    return { data: out.slice(0, 12), error: null, status: 200 };
  },

  // ------------------------------------------------------- admin_regenerate_link
  async admin_regenerate_link(p, _ctx) {
    const db = await getDb();
    const c = coll(db, 'submission_links');
    const link = await c.findOne({ id: p.p_link_id });
    if (!link) return err('Link not found', 404);
    await c.updateOne({ id: p.p_link_id }, {
      $set: {
        token: genToken(), is_active: true, open_count: 0,
        first_opened_at: null, last_opened_at: null, updated_at: now(),
      },
    });
    const updated = clean(await c.findOne({ id: p.p_link_id }) as AnyDoc);
    return { data: updated, error: null, status: 200 };
  },

  // -------------------------------------------------------------- link_open
  async link_open(p, _ctx) {
    const db = await getDb();
    const link = await findActiveLink(db, p.p_token);
    const e = linkError(link);
    if (e) return { data: null, error: { message: `LINK_INVALID: ${e}` }, status: 403 };

    const nowTs = now();
    await coll(db, 'submission_links').updateOne({ id: link.id }, {
      $set: { last_opened_at: nowTs, last_activity_at: nowTs, updated_at: nowTs, ...(link.first_opened_at ? {} : { first_opened_at: nowTs }) },
      $inc: { open_count: 1 },
    });
    const builder = clean(await coll(db, 'builders').findOne({ id: link.builder_id }) as AnyDoc);
    const subs = (await coll(db, 'project_submissions').find({ builder_id: link.builder_id })
      .sort({ updated_at: -1 }).toArray()).map((d) => clean(d as AnyDoc));
    const linkOut = clean(await coll(db, 'submission_links').findOne({ id: link.id }) as AnyDoc);
    return { data: { link: linkOut, builder, submissions: subs }, error: null, status: 200 };
  },

  // ------------------------------------------------------- link_save_submission
  async link_save_submission(p, _ctx) {
    const db = await getDb();
    const link = await findActiveLink(db, p.p_token);
    const e = linkError(link);
    if (e) return { data: null, error: { message: `LINK_INVALID: ${e}` }, status: 403 };

    const c = coll(db, 'project_submissions');
    const data: Record<string, any> = {};
    for (const k of BUILDER_KEYS) if (k in (p.p_data || {})) data[k] = p.p_data[k];

    let sub: any;
    if (p.p_id) {
      sub = clean(await c.findOne({ id: p.p_id }) as AnyDoc);
      if (!sub || sub.builder_id !== link.builder_id) return err('This project is not available on your link.', 403);
      const editable = ['draft', 'changes_requested', 'published'].includes(sub.status);
      if (!editable) return err('This project is being reviewed and cannot be edited right now.', 409);
    }

    const nowTs = now();
    if (!sub) {
      const doc = await prepareInsertDoc(db, 'project_submissions', {
        ...data, source: 'link', status: 'draft', builder_id: link.builder_id, link_id: link.id,
      });
      await c.insertOne(doc);
      await logEvent(db, doc.id, 'created', 'builder', { source: 'link' });
      sub = clean(doc);
    } else {
      await c.updateOne({ id: sub.id }, { $set: { ...data, link_id: sub.link_id || link.id, updated_at: nowTs } });
      await logEvent(db, sub.id, 'edited', 'builder', data);
      sub = clean(await c.findOne({ id: sub.id }) as AnyDoc);
    }

    if (p.p_submit) {
      const wasPublished = sub.status === 'published' || !!sub.published_project_id;
      const patch: Record<string, any> = {
        status: 'submitted', submitted_at: nowTs, flags: {}, updated_at: nowTs,
      };
      if (wasPublished) patch.has_unpublished_changes = true;
      await c.updateOne({ id: sub.id }, { $set: patch });
      await logEvent(db, sub.id, 'status_changed', 'builder', { from: sub.status, to: 'submitted' });
      sub = clean(await c.findOne({ id: sub.id }) as AnyDoc);
    }

    await coll(db, 'submission_links').updateOne({ id: link.id }, { $set: { last_activity_at: nowTs, updated_at: nowTs } });
    return { data: sub, error: null, status: 200 };
  },

  // ------------------------------------------------------------ scraped data
  // Projects collected from official RERA registries (see lib/scraped.ts).
  async admin_scraped_info() {
    try { return { data: await datasetInfo(), error: null, status: 200 }; } catch (e) { return err(e instanceof Error ? e.message : 'Dataset not found', 500); }
  },
  async admin_scraped_import() {
    try { return { data: await importDataset(), error: null, status: 200 }; } catch (e) { return err(e instanceof Error ? e.message : 'Import failed', 500); }
  },
  async admin_scraped_list() {
    try { return { data: await listScraped(), error: null, status: 200 }; } catch (e) { return err(e instanceof Error ? e.message : 'Could not load', 500); }
  },
  async admin_scraped_enriched() {
    try { return { data: await listEnriched(), error: null, status: 200 }; } catch (e) { return err(e instanceof Error ? e.message : 'Could not load', 500); }
  },
  async admin_scraped_get(p) {
    const doc = await getScraped(String(p.p_id || ''));
    return doc ? { data: doc, error: null, status: 200 } : err('Record not found', 404);
  },
  async admin_scraped_update(p, ctx) {
    try { return { data: await updateScraped(String(p.p_id || ''), p.p_patch || {}, ctx.userEmail), error: null, status: 200 }; }
    catch (e) { return err(e instanceof Error ? e.message : 'Could not save', 422); }
  },
  async admin_scraped_reset(p) {
    await resetScraped(String(p.p_id || ''));
    return { data: true, error: null, status: 200 };
  },
  async admin_scraped_delete(p) {
    const ids: string[] = Array.isArray(p.p_ids) ? p.p_ids.map(String).filter(Boolean) : [];
    if (!ids.length) return err('Nothing selected', 400);
    return { data: { changed: await setDeleted(ids, !p.p_restore) }, error: null, status: 200 };
  },
  // Each record becomes a submission in the review queue (status "in_review",
  // source "scraped"). With p_publish it is also published, which puts it on the map.
  async admin_scraped_add(p, ctx) {
    const ids: string[] = Array.isArray(p.p_ids) ? p.p_ids.map(String).filter(Boolean) : [];
    if (!ids.length) return err('Nothing selected', 400);
    const db = await getDb();
    const subs = coll(db, 'project_submissions');
    const CITY_LABEL: Record<string, string> = { Kalyan_Dombivli: 'Kalyan-Dombivli' };
    const out = { added: 0, published: 0, skipped: [] as { id: string; name: string; reason: string }[], notes: [] as string[] };
    for (const doc of await rowsForAdd(ids)) {
      const d = doc.data || {}, o = doc.original || {}, name = d.project_name || 'Untitled';
      const skip = (reason: string) => out.skipped.push({ id: doc.id, name, reason });
      if (doc.deleted) { skip('Deleted'); continue; }
      if (!PIN_OK.has(d.pin_check)) { skip(`Location not verified (${d.pin_check || 'unknown'})`); continue; }
      if (doc.submission_id && (await subs.findOne({ id: doc.submission_id }))) { skip('Already added to Projects'); continue; }
      if (d.rera_number) {
        const dup = (await subs.findOne({ rera_numbers: { $in: [d.rera_number] } })) || (await coll(db, 'projects').findOne({ rera_numbers: { $in: [d.rera_number] } }));
        if (dup) { skip(`RERA ${d.rera_number} is already in Projects (${(dup as any).ref_code || (dup as any).slug || (dup as any).project_name})`); continue; }
        const onMap = (await db.collection<AnyDoc>('pins').find({}, { projection: { number: 1, rera_number: 1, title: 1 } }).toArray())
          .find((pin: any) => String(pin.rera_number || '').split(/[\s,;]+/).includes(d.rera_number));
        if (onMap) { skip(`RERA ${d.rera_number} is already on the map (pin #${(onMap as any).number ?? '—'} ${(onMap as any).title || ''})`); continue; }
      }
      const month = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}/.test(v) ? v.slice(0, 7) : null);
      const details = [
        { label: 'Promoter legal name (registry)', value: o.developer_name && o.developer_name !== d.developer_name ? o.developer_name : '' },
        { label: 'Source (official registry)', value: o.source_url || '' },
        { label: 'Registry project page', value: o.project_url || '' },
        { label: 'Registry status', value: [d.status, o.status_category].filter(Boolean).join(' — ') },
        { label: 'Registration date', value: d.registration_date || 'Not shown by the registry' },
        { label: 'Location check', value: d.pin_reason || '' },
      ].filter((x) => x.value);
      // Facts from the official registry project page (Scraped data → Added data), reviewed by the team before adding.
      const enr = enrichmentForProject(doc.enrichment);
      details.push(...enr.details);
      const sub = await prepareInsertDoc(db, 'project_submissions', {
        project_name: d.project_name, developer_name: d.developer_name || null, project_type: d.project_type || null,
        country: o.country || 'India', state: o.state || null, city: CITY_LABEL[d.city] || d.city || null, locality: d.locality || null,
        address: [d.address, d.pincode].filter(Boolean).join(' - ') || null, lat: d.lat, lng: d.lng,
        rera_numbers: d.rera_number ? [d.rera_number] : [], rera_verified_on: o.verified_on || null,
        possession_date_rera: month(d.revised_completion || d.original_completion),
        ...enr.patch,
        additional_details: details, status: 'in_review', source: 'scraped', scraped_id: doc.id,
        builder_remarks: doc.enrichment
          ? 'Added from Scraped data (official RERA registry, with facts from the registry project page). No images or price in the source - add them before publishing.'
          : 'Added from Scraped data (official RERA registry). No images, price or configuration in the source - add them before publishing.',
      });
      await subs.insertOne(sub);
      await logEvent(db, sub.id, 'created', 'admin', { source: 'scraped', scraped_id: doc.id });
      await markAdded(doc.id, sub.id);
      out.added++;
      if (p.p_publish) {
        const r = await RPCS.admin_publish({ p_id: sub.id }, ctx);
        if (!r.error) { out.published++; const m = r.data as any; if (m && !m.on_map) out.notes.push(`${name}: ${m.map_note}`); }
        else out.notes.push(`${name}: ${r.error.message}`);
      }
    }
    return { data: out, error: null, status: 200 };
  },

  // ------------------------------------------------------- admin_open_for_pin
  // The full Projects Intake form for a map pin, so every project can be edited
  // with all intake fields from anywhere in the super-admin (Map Editor,
  // Developers, Developer projects). Returns the submission to open:
  //  - a pin published from intake → its existing submission;
  //  - any other pin → a new "in review" submission prefilled from the pin and
  //    linked to it (source_pin_id), so publishing updates that same pin. A
  //    second call returns the same submission. Nothing on the map changes here.
  async admin_open_for_pin(p, _ctx) {
    const pinId = String(p.p_pin_id || '');
    if (!pinId) return err('No pin given', 400);
    const db = await getDb();
    const pin = (await db.collection<AnyDoc>('pins').findOne({ id: pinId })) as any;
    if (!pin) return err('Pin not found', 404);
    const subs = coll(db, 'project_submissions');

    if (pin.intake_project_id) {
      const project = (await coll(db, 'projects').findOne({ id: String(pin.intake_project_id) })) as any;
      const sub = (project?.submission_id && (await subs.findOne({ id: project.submission_id })))
        || (await subs.findOne({ published_project_id: String(pin.intake_project_id) }));
      if (sub) return { data: { submission_id: (sub as any).id, created: false }, error: null, status: 200 };
    }
    const linked = await subs.findOne({ source_pin_id: pinId });
    if (linked) return { data: { submission_id: (linked as any).id, created: false }, error: null, status: 200 };

    const { fields, kept } = pinToSubmission(pin);
    const sub = await prepareInsertDoc(db, 'project_submissions', {
      ...fields,
      additional_details: kept,
      status: 'in_review',
      source: 'map_pin',
      source_pin_id: pinId,
      builder_remarks: `Opened from map pin #${pin.number ?? '—'} to edit all details. Publishing updates that same pin (same number and page). `
        + 'Values the form could not hold exactly are listed under Additional details and stay on the pin unless you fill the matching field.',
    });
    await subs.insertOne(sub);
    await logEvent(db, sub.id, 'created', 'admin', { source: 'map_pin', pin_id: pinId, pin_number: pin.number ?? null });
    return { data: { submission_id: sub.id, created: true }, error: null, status: 200 };
  },

  // --------------------------------------------------------- link_delete_draft
  async link_delete_draft(p, _ctx) {
    const db = await getDb();
    const link = await findActiveLink(db, p.p_token);
    const e = linkError(link);
    if (e) return { data: null, error: { message: `LINK_INVALID: ${e}` }, status: 403 };
    const c = coll(db, 'project_submissions');
    const sub = await c.findOne({ id: p.p_id });
    if (!sub || (sub as any).builder_id !== link.builder_id) return err('Draft not found.', 404);
    if ((sub as any).status !== 'draft') return err('Only drafts can be deleted.', 409);
    await c.deleteOne({ id: p.p_id });
    await coll(db, 'submission_events').deleteMany({ submission_id: p.p_id });
    return { data: true, error: null, status: 200 };
  },
};

// "Edit all details" for a developer's own pin (Developer panel). Developers have
// no access to the admin intake, so they get the builder form (/submit) through a
// private link of their own: one builder record + one link per developer account.
// The submission is linked to the pin (source_pin_id), so when the super admin
// publishes it, that same pin is updated — nothing goes live without review.
// The caller must already have checked the developer owns `pin`.
export async function openForDeveloperPin(
  user: { id: string; email: string; name?: string | null },
  pin: Record<string, any>,
  company: string,
): Promise<{ token: string; submission_id: string; created: boolean }> {
  const db = await getDb();
  const pinId = String(pin.id);

  const builders = coll(db, 'builders');
  let builder = (await builders.findOne({ owner_user_id: user.id })) as any;
  if (!builder) {
    builder = await prepareInsertDoc(db, 'builders', {
      company_name: company || user.name || user.email, contact_name: user.name || null, email: user.email,
      owner_user_id: user.id, notes: 'Developer account (created by "Edit all details" in the Developer panel)',
    });
    await builders.insertOne(builder);
  }

  const links = coll(db, 'submission_links');
  let link = (await links.findOne({ builder_id: builder.id, owner_user_id: user.id })) as any;
  if (!link) {
    link = await prepareInsertDoc(db, 'submission_links', { builder_id: builder.id, owner_user_id: user.id, label: 'Developer panel', expires_at: null });
    await links.insertOne(link);
  } else if (!link.is_active || (link.expires_at && new Date(link.expires_at) < new Date())) {
    await links.updateOne({ id: link.id }, { $set: { is_active: true, expires_at: null, updated_at: now() } });
  }

  const subs = coll(db, 'project_submissions');
  let sub: any = null;
  if (pin.intake_project_id) {
    const project = (await coll(db, 'projects').findOne({ id: String(pin.intake_project_id) })) as any;
    sub = (project?.submission_id && (await subs.findOne({ id: project.submission_id })))
      || (await subs.findOne({ published_project_id: String(pin.intake_project_id) }));
  }
  if (!sub) sub = await subs.findOne({ source_pin_id: pinId });

  if (sub) {
    if (sub.builder_id && sub.builder_id !== builder.id) throw new Error('This project is managed by the Mappingg team. Please contact them to change it.');
    const patch: Record<string, any> = {};
    if (!sub.builder_id) { patch.builder_id = builder.id; patch.link_id = link.id; }
    // Opened earlier by the super admin from the pin but never sent anywhere:
    // hand it to the developer as a draft so they can edit it.
    if (sub.source === 'map_pin' && sub.status === 'in_review' && !sub.published_project_id) patch.status = 'draft';
    if (Object.keys(patch).length) await subs.updateOne({ id: sub.id }, { $set: { ...patch, updated_at: now() } });
    return { token: link.token, submission_id: sub.id, created: false };
  }

  const { fields, kept } = pinToSubmission(pin);
  const doc = await prepareInsertDoc(db, 'project_submissions', {
    ...fields,
    additional_details: kept,
    status: 'draft',
    source: 'developer',
    source_pin_id: pinId,
    builder_id: builder.id,
    link_id: link.id,
  });
  await subs.insertOne(doc);
  await logEvent(db, doc.id, 'created', 'builder', { source: 'developer', pin_id: pinId, pin_number: pin.number ?? null });
  return { token: link.token, submission_id: doc.id, created: true };
}

export const ADMIN_RPCS = new Set([
  'is_admin', 'admin_counts', 'admin_set_status', 'admin_request_changes', 'admin_publish',
  'admin_unpublish', 'admin_find_duplicates', 'admin_regenerate_link', 'admin_delete_submissions', 'admin_delete_builders',
  'admin_scraped_info', 'admin_scraped_import', 'admin_scraped_list', 'admin_scraped_get', 'admin_scraped_update',
  'admin_scraped_reset', 'admin_scraped_delete', 'admin_scraped_add', 'admin_scraped_enriched', 'admin_open_for_pin',
]);
export const PUBLIC_RPCS = new Set(['link_open', 'link_save_submission', 'link_delete_draft']);

export async function runPartnersRpc(name: string, params: any, ctx: RpcCtx): Promise<DbResult> {
  const fn = RPCS[name];
  if (!fn) return err('Unknown function', 404);
  return fn(params, ctx);
}

// A builder (no login) proves ownership of an upload target by supplying a
// valid active link token whose builder owns the submission path.
export async function tokenIsValid(token: string | null): Promise<boolean> {
  if (!token) return false;
  const db = await getDb();
  const link = await findActiveLink(db, token);
  return !linkError(link);
}
