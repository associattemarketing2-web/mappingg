import { randomUUID } from 'node:crypto';
import { headers } from 'next/headers';
import { query } from './pg';
import { getDb, getMongoDb, usingMongo } from './mongodb';
import { touchBuyerLead } from './signup-leads';
import { notifyActivity } from './notify';

// Account activity log for the super admin's Accounts page: sign-ups, logins,
// sign-outs, compare-list changes, developer project edits and staff actions on
// an account. Stored in its own (id, doc) table, created on first use.
//
// Logging must never break the request it describes, so every write swallows
// its own errors.

export type ActivityType =
  | 'signup' | 'login' | 'logout'
  | 'compare' | 'favorite' | 'enquiry' | 'contact'
  | 'project_added' | 'project_edited' | 'project_deleted' | 'project_approved' | 'project_rejected'
  | 'project_delete_requested' | 'project_delete_approved' | 'project_delete_rejected'
  | 'approved' | 'rejected' | 'reset' | 'password_reset' | 'notes' | 'deleted' | 'access' | 'project_admin_edit' | 'profile_edited' | 'role_changed'
  | 'project_assigned' | 'project_unassigned'
  | 'land_added' | 'land_edited' | 'land_deleted' | 'land_approved' | 'land_rejected' | 'land_access'
  | 'land_delete_requested' | 'land_delete_kept';

export interface ActivityEvent {
  id: string;
  user_id: string;
  email: string;
  name?: string;
  role?: string;
  type: ActivityType;
  detail?: string;
  /** Staff member who did it (for admin actions on an account). */
  actor?: string;
  at: string;
  ip?: string;
  device?: string;
  /** True for events rebuilt from existing data rather than logged live. */
  derived?: boolean;
}

let ready: Promise<void> | null = null;
function ensureTable(): Promise<void> {
  if (usingMongo()) {
    ready ??= getMongoDb().then(async (db) => {
      await db.collection('account_activity').createIndex({ user_id: 1, at: -1 });
      await db.collection('account_activity').createIndex({ at: -1 });
    }).catch((e) => { ready = null; throw e; });
    return ready;
  }
  ready ??= query(`
    CREATE TABLE IF NOT EXISTS "account_activity" (id text PRIMARY KEY, doc jsonb NOT NULL DEFAULT '{}'::jsonb);
    CREATE INDEX IF NOT EXISTS account_activity_user ON "account_activity" ((doc->>'user_id'));
    CREATE INDEX IF NOT EXISTS account_activity_at ON "account_activity" ((doc->>'at') DESC);
  `).then(() => undefined).catch((e) => { ready = null; throw e; });
  return ready;
}

/** Short "Chrome on Android"-style label from a user-agent string. */
function deviceOf(ua: string): string {
  if (!ua) return '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows'
    : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

function requestInfo(): { ip?: string; device?: string } {
  try {
    const h = headers();
    const ip = (h.get('x-forwarded-for') || '').split(',')[0].trim() || h.get('x-real-ip') || undefined;
    return { ip, device: deviceOf(h.get('user-agent') || '') || undefined };
  } catch {
    return {};
  }
}

export async function logActivity(e: {
  user_id: string; email: string; name?: string; role?: string;
  type: ActivityType; detail?: string; actor?: string;
}): Promise<void> {
  try {
    await ensureTable();
    const id = randomUUID();
    const doc: ActivityEvent = { id, ...e, email: e.email.toLowerCase(), at: new Date().toISOString(), ...requestInfo() };
    if (usingMongo()) await (await getMongoDb()).collection('account_activity').insertOne({ _id: id as never, ...doc });
    else await query(`INSERT INTO "account_activity" (id, doc) VALUES ($1, $2::jsonb)`, [id, JSON.stringify(doc)]);
  } catch (err) {
    console.warn('[activity] could not log', e.type, err instanceof Error ? err.message : err);
  }
  // Email the account holder + the Mappingg team (in the background).
  void notifyActivity(e);
}

/** Records a successful sign-in: an activity row plus last_login_at / login_count on the account. */
export async function recordLogin(user: { id: string; email: string; name?: string; role?: string }, method: 'password' | 'google' | 'whatsapp') {
  try {
    const db = await getDb();
    await db.collection('users').updateOne(
      { id: user.id },
      { $set: { last_login_at: new Date().toISOString() }, $inc: { login_count: 1 } },
    );
  } catch { /* never block sign-in */ }
  await logActivity({ ...user, user_id: user.id, type: 'login', detail: method === 'google' ? 'Signed in with Google' : method === 'whatsapp' ? 'Signed in with a WhatsApp code' : 'Signed in with email' });
  // Buyers: keep their lead in the Leads section up to date with this login.
  if (user.role === 'buyer') await touchBuyerLead(user.id);
}

export async function listActivity(opts: { userId?: string; limit?: number } = {}): Promise<ActivityEvent[]> {
  try {
    await ensureTable();
    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 1000);
    if (usingMongo()) {
      const docs = await (await getMongoDb()).collection('account_activity')
        .find(opts.userId ? { user_id: opts.userId } : {}, { projection: { _id: 0 } })
        .sort({ at: -1 }).limit(limit).toArray();
      return docs as unknown as ActivityEvent[];
    }
    const res = opts.userId
      ? await query<{ doc: ActivityEvent }>(`SELECT doc FROM "account_activity" WHERE doc->>'user_id' = $1 ORDER BY doc->>'at' DESC LIMIT ${limit}`, [opts.userId])
      : await query<{ doc: ActivityEvent }>(`SELECT doc FROM "account_activity" ORDER BY doc->>'at' DESC LIMIT ${limit}`);
    return res.rows.map((r) => r.doc);
  } catch {
    return [];
  }
}

/** Most recent logged activity time per account. */
export async function lastActivityByUser(): Promise<Map<string, string>> {
  try {
    await ensureTable();
    if (usingMongo()) {
      const rows = await (await getMongoDb()).collection('account_activity')
        .aggregate<{ _id: string; at: string }>([{ $group: { _id: '$user_id', at: { $max: '$at' } } }]).toArray();
      return new Map(rows.map((r) => [r._id, r.at]));
    }
    const res = await query<{ uid: string; at: string }>(
      `SELECT doc->>'user_id' AS uid, max(doc->>'at') AS at FROM "account_activity" GROUP BY 1`,
    );
    return new Map(res.rows.map((r) => [r.uid, r.at]));
  } catch {
    return new Map();
  }
}
