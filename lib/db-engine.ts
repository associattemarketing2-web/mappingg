import { randomUUID } from 'crypto';
import { getDb, type Db } from './mongodb';
import { MEDIA_FIELDS } from './pin-media';
import { PHONE_ERROR, normalizePhone } from './phone';
import { bustTable } from './data-cache';
import { isLivePin, stageSet, withStaged } from './pin-staging';

// Our documents use string uuid _id values (not ObjectId), so we type
// collections loosely to keep the driver's strict _id typing out of the way.
type AnyDoc = { _id: string;[key: string]: any };
function getColl(db: Db, name: string) {
  return db.collection<AnyDoc>(name);
}

// -----------------------------------------------------------------------------
// MongoDB query engine that reproduces the exact subset of Supabase/PostgREST
// behaviour the original site relies on. The client-side Supabase shim
// (public/supabase-shim.js) serialises every .from().select()/insert()/update()/
// delete() call into one of these operations and POSTs it to /api/db.
// -----------------------------------------------------------------------------

export type Filter =
  | { op: 'eq'; col: string; val: unknown }
  | { op: 'in'; col: string; vals: unknown[] };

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

export interface DbResult {
  data: unknown;
  error: { message: string; code?: string } | null;
  status: number;
}

const PUBLIC_READ = new Set([
  'pins',
  'infra_markers',
  'roads',
  'map_settings',
  'infra_types',
  'area_boundaries',
]);

// ---------------------------------------------------------------------------
// In-memory read cache for PUBLIC tables. The public map data changes rarely
// (only via the editor) but is read by every visitor, so caching it in the Node
// process turns repeat/concurrent reads into RAM lookups instead of Atlas
// round-trips (which measured ~0.25s warm and ~5s cold). Writes invalidate the
// affected table. Private tables (leads/pins_history) are never cached.
// Stored on globalThis so it survives dev hot-reloads.
//
// Two guards keep a burst of visitors (or a crawler opening many pages at once)
// from turning into a pile of identical full-table scans — each `pins` scan
// reads ~40 MB because images live inside the rows, and 20+ of them at once
// queued every other query on the database for 15 s+:
//   - single-flight: concurrent misses for the same read share ONE query;
//   - stale-while-revalidate: for STALE_MS after expiry the last result is
//     served at once while one background query refreshes it.
// A write bumps the table's generation, so a refresh that started before the
// write can never put pre-write data back into the cache.
// Visitors' reads stay fresh 5 min (every write clears them at once, see
// invalidateTable — each DB query is a billed operation); staff reads only 30 s,
// so the editor never looks stale when another server instance made the change.
const CACHE_TTL_MS = 30_000;
const PUBLIC_CACHE_TTL_MS = 300_000;
const STALE_MS = 10 * 60_000;
type CacheEntry = { data: unknown; exp: number };
const g = globalThis as unknown as {
  __pubReadCache?: Map<string, CacheEntry>;
  __pubInflight?: Map<string, Promise<unknown>>;
  __pubGen?: Map<string, number>;
};
const readCache: Map<string, CacheEntry> = g.__pubReadCache || (g.__pubReadCache = new Map());
const inflight: Map<string, Promise<unknown>> = g.__pubInflight || (g.__pubInflight = new Map());
const generation: Map<string, number> = g.__pubGen || (g.__pubGen = new Map());

/** Runs `load` once for all concurrent callers of `key`; caches the result unless the table was written meanwhile. */
function sharedRead<T>(key: string, table: string, load: () => Promise<T>): Promise<T> {
  const running = inflight.get(key) as Promise<T> | undefined;
  if (running) return running;
  const gen = generation.get(table) || 0;
  const p = load()
    .then((data) => {
      const ttl = key.split('|')[1] === 'public' ? PUBLIC_CACHE_TTL_MS : CACHE_TTL_MS; // see cacheKey
      if ((generation.get(table) || 0) === gen) readCache.set(key, { data, exp: Date.now() + ttl });
      return data;
    })
    .finally(() => { inflight.delete(key); });
  inflight.set(key, p);
  return p;
}

function cacheKey(op: DbOp, isAuthed: boolean): string {
  return [
    op.table,
    isAuthed ? 'staff' : 'public', // pins differ: hidden ones are staff-only
    op.columns || '*',
    JSON.stringify(op.filters || []),
    JSON.stringify(op.order || null),
    op.limit ?? '',
    op.single ? '1' : '0',
  ].join('|');
}

/** Drops cached public reads of `table` — call after writing a map table outside runDbOp. */
export function invalidateTable(table: string) {
  generation.set(table, (generation.get(table) || 0) + 1);
  for (const key of readCache.keys()) {
    if (key.startsWith(table + '|')) readCache.delete(key);
  }
  // Also the shared website cache (project pages, site settings) on every instance.
  bustTable(table);
}

// Tables staff may read through runDbOp: the map tables, its enquiries and the pin history.
const STAFF_READ = new Set([...PUBLIC_READ, 'leads', 'pins_history']);

// Tables the client is never allowed to write to directly (history is captured
// server-side, mirroring the original database trigger).
const CLIENT_WRITABLE = new Set([
  'pins',
  'infra_markers',
  'roads',
  'map_settings',
  'infra_types',
  'area_boundaries',
  'leads',
]);

function err(message: string, status: number, code?: string): DbResult {
  return { data: null, error: { message, code }, status };
}

/** Strip Mongo's internal _id so rows look exactly like the Supabase originals. */
function clean<T extends Record<string, unknown>>(doc: T | null): T | null {
  if (!doc) return doc;
  const { _id, ...rest } = doc as Record<string, unknown>;
  return rest as T;
}

function buildQuery(filters?: Filter[]): Record<string, unknown> {
  const q: Record<string, unknown> = {};
  for (const f of filters || []) {
    if (f.op === 'eq') q[f.col] = f.val;
    else if (f.op === 'in') q[f.col] = { $in: f.vals };
  }
  return q;
}

function buildProjection(columns?: string): Record<string, 0 | 1> | undefined {
  if (!columns || columns.trim() === '*' || columns.includes('*')) return undefined;
  const cols = columns
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean);
  if (!cols.length) return undefined;
  const proj: Record<string, 0 | 1> = {};
  for (const c of cols) proj[c] = 1;
  proj.id = 1; // always keep the primary key
  return proj;
}

function authorize(op: DbOp, isAuthed: boolean, developerId?: string): DbResult | null {
  const { table, action } = op;

  if (action === 'select') {
    if (PUBLIC_READ.has(table)) return null;
    // leads + pins_history are private.
    if (!isAuthed) return err('Not authorized', 401);
    // Staff read only the map tables through this generic API. Everything else
    // (users with password hashes, payments, WhatsApp, HR…) has its own route
    // that checks the employee's permission — reading it here would bypass that.
    if (!STAFF_READ.has(table)) return err('Table is not readable', 403);
    return null;
  }

  // Writes:
  if (table === 'leads' && action === 'insert') return null; // public lead capture
  // A developer may create/edit/delete ONLY their own pins (ownership and the
  // pending-review/hidden flags are forced server-side below, and every write
  // is scoped to their owner_user_id). No other table, and no blind upsert.
  if (developerId && table === 'pins' && (action === 'insert' || action === 'update' || action === 'delete')) {
    return null;
  }
  if (!CLIENT_WRITABLE.has(table)) return err('Table is not writable', 403);
  if (!isAuthed) return err('Not authorized', 401);
  return null;
}

/** Snapshot a pin into pins_history before it is changed or removed. */
async function captureHistory(
  db: Awaited<ReturnType<typeof getDb>>,
  pinDoc: Record<string, unknown> | null,
  operation: 'update' | 'delete',
) {
  if (!pinDoc) return;
  const row = clean(pinDoc as Record<string, unknown>);
  await getColl(db, 'pins_history').insertOne({
    _id: randomUUID(),
    history_id: randomUUID(),
    pin_id: (pinDoc as { id?: unknown }).id,
    operation,
    row_data: row,
    changed_at: new Date().toISOString(),
  });
}

/** Saves a pin's current version to pins_history before it is changed — used
 *  outside runDbOp (the developer's project form) so the super admin can see
 *  exactly what a developer changed when reviewing an edit. */
export async function snapshotPin(pinDoc: Record<string, unknown> | null): Promise<void> {
  try {
    const db = await getDb();
    await captureHistory(db, pinDoc, 'update');
  } catch { /* never block the edit itself */ }
}

export interface RunDbOpts {
  // When set, every `pins` operation is scoped to this developer:
  //  - select  → only their own pins (incl. hidden / pending-review ones);
  //  - insert  → stamped with their owner_user_id + forced pending/hidden;
  //  - update/delete → restricted to rows they own.
  // Used so a developer sees and edits only their own projects — on the live
  // map and in the map editor — while everything else stays untouched.
  developerId?: string;
}

export async function runDbOp(op: DbOp, isAuthed: boolean, opts: RunDbOpts = {}): Promise<DbResult> {
  const denied = authorize(op, isAuthed, opts.developerId);
  if (denied) return denied;
  // An update/delete needs a real filter: with none (or a value that was undefined
  // and dropped from the JSON, e.g. a pin opened without an id) the WHERE clause
  // would be TRUE and the write would hit every row of the table.
  if ((op.action === 'update' || op.action === 'delete') &&
      (!op.filters?.length || op.filters.some((f) => (f.op === 'eq' ? f.val === undefined || f.val === null || f.val === '' : !f.vals?.length)))) {
    return err('This item has no id — reload the page and try again', 400);
  }

  const devPins = !!opts.developerId && op.table === 'pins';
  const db = await getDb();
  const coll = getColl(db, op.table);

  try {
    switch (op.action) {
      case 'select': {
        // Developer-scoped pin reads are per-user, so never served from the
        // shared public cache.
        const canCache = PUBLIC_READ.has(op.table) && !devPins;
        const key = canCache ? cacheKey(op, isAuthed) : '';
        const answer = (rows: unknown[]): DbResult => {
          if (!op.single) return { data: rows, error: null, status: 200 };
          return rows.length ? { data: rows[0], error: null, status: 200 } : err('No rows found', 406, 'PGRST116');
        };

        const query = buildQuery(op.filters);
        if (op.table === 'pins') {
          if (devPins) {
            // A developer sees ONLY their own projects on the map — including
            // their not-yet-approved (hidden) ones, so they can track status.
            query.owner_user_id = opts.developerId;
          } else if (!isAuthed) {
            // Pins switched off in the editor ("Show on public map") are staff-only.
            query.hidden = { $ne: true };
          }
        }
        const projection = buildProjection(op.columns);
        // A developer's own pins come back with their staged edits on top (lib/pin-staging).
        if (devPins && projection) projection.pending_changes = 1;
        // Inline base64 images come back as md5 digests computed in Postgres
        // (callers turn them into /api/media URLs), never as megabytes of data.
        const mediaDigest = MEDIA_FIELDS[op.table]
          ? { fields: MEDIA_FIELDS[op.table] }
          : op.table === 'pins_history'
            ? { nested: { field: 'row_data', keys: MEDIA_FIELDS.pins } }
            : undefined;
        const load = async () => {
          let cursor = coll.find(query, { ...(projection ? { projection } : {}), mediaDigest });
          if (op.order) cursor = cursor.sort({ [op.order.col]: op.order.ascending ? 1 : -1 });
          if (op.limit != null) cursor = cursor.limit(op.limit);
          const rows = (await cursor.toArray()).map((d) => clean(d as Record<string, unknown>));
          return devPins ? rows.map((r) => withStaged(r as Record<string, unknown>)) : rows;
        };
        if (!canCache) return answer(await load());

        const hit = readCache.get(key);
        const now = Date.now();
        if (hit && hit.exp > now) return answer(hit.data as unknown[]);
        if (hit && hit.exp + STALE_MS > now) {
          // Slightly old: answer now, refresh in the background (one query, however many callers).
          sharedRead(key, op.table, load).catch((e) => console.error(`[db-engine] ${op.table} refresh`, e));
          return answer(hit.data as unknown[]);
        }
        return answer(await sharedRead(key, op.table, load));
      }

      case 'insert': {
        const input = Array.isArray(op.values) ? op.values : [op.values || {}];
        const now = new Date().toISOString();
        // Map enquiries: the WhatsApp number must be a country code + 10 digits.
        if (op.table === 'leads') {
          for (const v of input as Record<string, unknown>[]) {
            const w = normalizePhone(v.whatsapp, { required: true });
            if (!w) return err(PHONE_ERROR, 400);
            v.whatsapp = w;
          }
        }
        const docs = input.map((v) => {
          const doc: Record<string, any> = { ...(v as Record<string, unknown>) };
          if (doc.id == null) doc.id = randomUUID();
          if (doc.created_at == null) doc.created_at = now;
          if ('updated_at' in doc === false && op.table !== 'leads') doc.updated_at = now;
          // A developer's new pin is always owned by them and held for review —
          // these flags are forced here so the client can't bypass approval.
          if (devPins) {
            doc.owner_user_id = opts.developerId;
            doc.submitted_at = now;
            doc.pending_review = true;
            doc.rejected = false;
            doc.hidden = true;
            // Highlighting (blinking pin) is a super-admin choice only.
            doc.highlighted = false;
          }
          doc._id = String(doc.id);
          return doc as AnyDoc;
        });
        await coll.insertMany(docs);
        invalidateTable(op.table);
        if (op.returning || op.single) {
          const out = docs.map((d) => clean(d));
          return { data: op.single ? out[0] : out, error: null, status: 201 };
        }
        return { data: null, error: null, status: 201 };
      }

      case 'update': {
        const query = buildQuery(op.filters);
        const patch = { ...(op.values as Record<string, unknown>) };
        delete patch.id;
        delete patch._id;
        if (op.table !== 'leads') patch.updated_at = new Date().toISOString();
        if (devPins) {
          // Scope the update to rows this developer owns, and force every edit
          // back through review before it can be public again. Ownership can
          // never be reassigned by the client.
          query.owner_user_id = opts.developerId;
          delete patch.owner_user_id;
          // Developers can't turn highlighting on or off; the admin's setting stays.
          delete patch.highlighted;
          // A live project keeps its approved version on the map: the edit is staged
          // (lib/pin-staging) until the super admin approves it. A project that is not
          // live yet is edited directly and stays hidden until approved.
          const stamp = String(patch.updated_at);
          const mine = await coll.find(query).toArray();
          for (const doc of mine as Record<string, unknown>[]) {
            if (isLivePin(doc)) {
              await coll.updateOne({ _id: String(doc._id) }, { $set: stageSet(doc, patch, stamp) });
            } else {
              await captureHistory(db, doc, 'update');
              await coll.updateOne({ _id: String(doc._id) }, { $set: { ...patch, submitted_at: stamp, pending_review: true, rejected: false, hidden: true } });
            }
          }
          invalidateTable(op.table);
          if (op.returning || op.single) {
            const rows = (await coll.find(query).toArray()).map((d) => withStaged(clean(d as Record<string, unknown>) as Record<string, unknown>));
            return { data: op.single ? rows[0] ?? null : rows, error: null, status: 200 };
          }
          return { data: null, error: null, status: 200 };
        } else if (op.table === 'pins' && patch.hidden === false) {
          // Staff publishing a pin from the Map Editor ("Show on public map")
          // doubles as approving a developer's pending submission: making it
          // public clears the review flags so it goes live and leaves the queue.
          patch.pending_review = false;
          patch.rejected = false;
        }

        // History capture for pins (mirrors the original DB trigger).
        if (op.table === 'pins') {
          const affected = await coll.find(query).toArray();
          for (const doc of affected) await captureHistory(db, doc as Record<string, unknown>, 'update');
        }

        await coll.updateMany(query, { $set: patch });
        invalidateTable(op.table);
        if (op.returning || op.single) {
          const rows = (await coll.find(query).toArray()).map((d) => clean(d as Record<string, unknown>));
          return { data: op.single ? rows[0] ?? null : rows, error: null, status: 200 };
        }
        return { data: null, error: null, status: 200 };
      }

      case 'delete': {
        const query = buildQuery(op.filters);
        if (devPins) {
          // Developers can't delete projects themselves: it becomes a request the
          // super admin approves (Developer projects tab). The project stays exactly
          // as it is — still live if it was — until then. Only their own pins.
          query.owner_user_id = opts.developerId;
          await coll.updateMany(query, { $set: { delete_requested_at: new Date().toISOString(), delete_review_note: '' } });
          invalidateTable(op.table);
          return { data: { delete_requested: true }, error: null, status: 200 };
        }
        if (op.table === 'pins') {
          const affected = await coll.find(query).toArray();
          for (const doc of affected) await captureHistory(db, doc as Record<string, unknown>, 'delete');
        }
        await coll.deleteMany(query);
        invalidateTable(op.table);
        return { data: null, error: null, status: 200 };
      }

      case 'upsert': {
        const input = Array.isArray(op.values) ? op.values : [op.values || {}];
        const now = new Date().toISOString();
        for (const v of input) {
          const doc: Record<string, any> = { ...(v as Record<string, unknown>) };
          if (doc.id == null) doc.id = randomUUID();
          if (doc.created_at == null) doc.created_at = now;
          if (op.table !== 'leads') doc.updated_at = now;
          doc._id = String(doc.id);
          await coll.replaceOne({ _id: doc._id }, doc, { upsert: true });
        }
        invalidateTable(op.table);
        return { data: null, error: null, status: 200 };
      }

      default:
        return err('Unsupported action', 400);
    }
  } catch (e) {
    console.error('[db-engine]', op.table, op.action, e);
    return err('Database error', 500);
  }
}

/** Server-side equivalent of the Supabase RPC restore_pin_from_history. */
export async function restorePinFromHistory(historyId: string, isAuthed: boolean): Promise<DbResult> {
  if (!isAuthed) return err('Not authorized', 401);
  const db = await getDb();
  const entry = await getColl(db, 'pins_history').findOne({ history_id: historyId });
  if (!entry) return err('History entry not found', 404);
  const row = (entry.row_data || {}) as Record<string, unknown>;
  if (!row.id) return err('History entry has no pin data', 422);
  const doc = { ...row, _id: row.id as string, updated_at: new Date().toISOString() };
  await getColl(db, 'pins').replaceOne({ _id: row.id as string }, doc, { upsert: true });
  invalidateTable('pins');
  return { data: clean(doc), error: null, status: 200 };
}
