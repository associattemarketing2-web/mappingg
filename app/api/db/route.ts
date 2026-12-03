import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentUser, getStaffUser, SUPER_ADMIN_ONLY } from '@/lib/auth';
import { hasPermission, type Permission } from '@/lib/staff';
import { runDbOp, type DbOp } from '@/lib/db-engine';
import { withMediaUrls } from '@/lib/pin-media';
import { logActivity } from '@/lib/activity';
import { canEditProjects } from '@/lib/verification';
import { clientIp, rateLimit } from '@/lib/rate-limit';
import { warmPinThumbs } from '@/lib/media-cache';
import { getDb } from '@/lib/mongodb';
import { notifyAdmin } from '@/lib/mailer';
import { pageOf, pushToCrm, visitorIp } from '@/lib/crm';
import { autoLogo, pinImageDigest } from '@/lib/developers';
import { mapLeadConsent, optInSummary, type ConsentRecord } from '@/lib/consent';
import { siteVisitSlot } from '@/lib/site-visit';
import { guardProjectLimit, siteVisitAllowed } from '@/lib/subscriptions/guards';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const filterSchema = z.union([
  z.object({ op: z.literal('eq'), col: z.string(), val: z.unknown() }),
  z.object({ op: z.literal('in'), col: z.string(), vals: z.array(z.unknown()) }),
]);

const opSchema = z.object({
  table: z.string().regex(/^[a-z_]+$/), // whitelist-safe identifier, blocks injection
  action: z.enum(['select', 'insert', 'update', 'delete', 'upsert']),
  columns: z.string().optional(),
  filters: z.array(filterSchema).optional(),
  order: z.object({ col: z.string(), ascending: z.boolean() }).optional(),
  limit: z.number().int().min(0).max(10000).optional(),
  single: z.boolean().optional(),
  values: z.union([z.record(z.unknown()), z.array(z.record(z.unknown()))]).optional(),
  returning: z.boolean().optional(),
});

const PUBLIC_TABLES = new Set([
  'pins',
  'infra_markers',
  'roads',
  'map_settings',
  'infra_types',
  'area_boundaries',
]);

function withoutHistoryImages(data: unknown): unknown {
  const strip = (h: unknown) => {
    if (!h || typeof h !== 'object') return h;
    const entry = h as Record<string, unknown>;
    const row = entry.row_data as Record<string, unknown> | undefined;
    if (!row || typeof row !== 'object') return h;
    const { image, brochure_image, ...rest } = row;
    return { ...entry, row_data: { ...rest, has_image: !!image, has_brochure: !!brochure_image } };
  };
  return Array.isArray(data) ? data.map(strip) : strip(data);
}

function withoutBrochureUrl(data: unknown): unknown {
  const strip = (p: unknown) => {
    if (!p || typeof p !== 'object' || !('brochure_url' in p)) return p;
    const { brochure_url, ...rest } = p as Record<string, unknown>;
    return { ...rest, has_brochure_file: typeof brochure_url === 'string' && brochure_url.trim() !== '' };
  };
  return Array.isArray(data) ? data.map(strip) : strip(data);
}

// Fields of a pin that only the team's workflow uses (review queue, intake link,
// ownership, enrichment bookkeeping). The public map never reads them, so they are
// not sent to visitors. Staff and a developer's own (dev-editor) reads keep them.
const INTERNAL_PIN_FIELDS = [
  'source', 'rejected', 'pending_review', 'intake_project_id', 'owner_user_id',
  'assigned_at', 'assigned_by', 'reviewed_at', 'reviewed_by', 'review_note', 'submitted_at',
  'enriched_at', 'enriched_batch', 'duplicate_of', 'pending_changes', 'pending_changes_at',
];
// The sourcing manager's contact is for channel partners only (GET /api/sourcing-contact):
// no pin read hands it out except to staff — not visitors, and not a developer's own pins.
const SOURCING_PIN_FIELDS = ['sourcing_manager_name', 'sourcing_manager_phone'];
function withoutSourcingFields(data: unknown): unknown {
  const strip = (p: unknown) => {
    if (!p || typeof p !== 'object') return p;
    const out = { ...(p as Record<string, unknown>) };
    for (const k of SOURCING_PIN_FIELDS) delete out[k];
    return out;
  };
  return Array.isArray(data) ? data.map(strip) : strip(data);
}
function withoutInternalPinFields(data: unknown): unknown {
  const strip = (p: unknown) => {
    if (!p || typeof p !== 'object') return p;
    const out = { ...(p as Record<string, unknown>) };
    for (const k of INTERNAL_PIN_FIELDS) delete out[k];
    return out;
  };
  return Array.isArray(data) ? data.map(strip) : strip(data);
}

const SCALAR = (v: unknown) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const COLUMN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/**
 * Visitors (and non-staff accounts) may filter only on plain column names with
 * plain values. Operator objects ({"$regex": …}, {"$ne": …}) were accepted before
 * and passed straight to the query builder — parameterised, so no SQL injection,
 * but anyone could run arbitrary regex scans on the public tables.
 */
function publicOpProblem(op: DbOp): string | null {
  for (const f of op.filters || []) {
    if (!COLUMN.test(f.col)) return `bad filter column`;
    if (f.op === 'eq' && !SCALAR(f.val)) return `filter values must be plain values`;
    if (f.op === 'in' && (!f.vals.every(SCALAR) || f.vals.length > 1000)) return `filter values must be plain values`;
  }
  if (op.order && !COLUMN.test(op.order.col)) return 'bad order column';
  return null;
}

/**
 * The employee permission an op needs (the owner has them all). Reading the
 * public map tables needs none — every visitor can; enquiries need "leads";
 * changing the map or reading its history needs "map".
 */
function permissionFor(op: DbOp): Permission | null {
  if (op.table === 'leads') return op.action === 'insert' ? null : 'leads';
  if (op.table === 'pins_history') return 'map';
  return op.action === 'select' ? null : 'map';
}

function invalid(details?: unknown) {
  return NextResponse.json({ data: null, error: { message: 'Invalid request', details } }, { status: 400 });
}

async function handle(op: DbOp, devEditorView = false, ip = '', visitor = ip, page = '') {
  const staff = await getStaffUser();
  const current = staff ? null : await getCurrentUser();
  if (!staff) {
    const problem = publicOpProblem(op);
    if (problem) return invalid(problem);
  } else {
    const need = permissionFor(op);
    if (need && !(await hasPermission(need))) {
      return NextResponse.json({ data: null, error: { message: 'You do not have access to this section.' } }, { status: 403 });
    }
    // Projects go public and get deleted only by the super admin. Employees with map
    // access may still edit existing pins, but can't add one (developers and channel
    // partners add projects, for approval), publish one, or delete one.
    if (op.table === 'pins' && staff.role !== 'admin') {
      const rows = (Array.isArray(op.values) ? op.values : op.values ? [op.values] : []) as Record<string, unknown>[];
      // The editor sends `hidden: false` with every save of a public pin; that is only
      // publishing when one of the pins it hits is not public (hidden / in review) yet.
      let publishes = false;
      if (op.action === 'update' && rows.some((v) => v.hidden === false || v.pending_review === false || v.rejected === false)) {
        const q: Record<string, unknown> = {};
        for (const f of op.filters || []) q[f.col] = f.op === 'eq' ? f.val : { $in: f.vals };
        publishes = !!(await (await getDb()).collection('pins').findOne(
          { ...q, $or: [{ hidden: true }, { pending_review: true }, { rejected: true }] }, { projection: { id: 1 } },
        ));
      }
      if (op.action === 'insert' || op.action === 'upsert' || op.action === 'delete' || publishes) {
        return NextResponse.json({ data: null, error: { message: SUPER_ADMIN_ONLY } }, { status: 403 });
      }
    }
  }
  // The one write open to anonymous visitors is a map enquiry (leads insert) —
  // cap it per IP so it can't be used to flood the CRM.
  if (!staff && op.table === 'leads' && op.action === 'insert') {
    const limited = rateLimit(`lead:${ip}`, 20, 10 * 60_000);
    if (limited) return limited;
    // Consent is recorded by the server from the visitor's actual choices
    // (lib/consent.ts); the required privacy/enquiry box must be ticked.
    const rows = (Array.isArray(op.values) ? op.values : op.values ? [op.values] : []) as Record<string, unknown>[];
    // One enquiry per request (every form sends one): the per-IP limit counts
    // requests, so an array of rows would bypass it and flood the CRM and inbox.
    if (rows.length !== 1) return invalid('one enquiry per request');
    // The server sets the record's id and time, not the visitor.
    const { id: _id, created_at: _at, ...row } = rows[0]!;
    void _id; void _at;
    const checked = [mapLeadConsent(row)];
    if (!checked.length || checked.some((c) => !c.ok)) {
      return NextResponse.json({ data: null, error: { message: 'Please agree to the Privacy Policy and Terms to continue.' } }, { status: 400 });
    }
    // "Book Site Visit" from the project panel: recorded by the server as a timestamp.
    const now = new Date().toISOString();
    // A developer's own project offers site-visit booking only on plans that
    // include it (lib/subscriptions); the enquiry is still saved either way.
    const visitOk = new Map<string, boolean>();
    for (const c of checked) {
      const pid = String(c.values.pin_id || '');
      if (c.values.site_visit === true && pid && !visitOk.has(pid)) visitOk.set(pid, await siteVisitAllowed(pid));
    }
    const vals = checked.map(({ values: { site_visit, site_visit_requested_at, site_visit_date, site_visit_time, visit_date, visit_time, ...v } }) => {
      void site_visit_requested_at; void site_visit_date; void site_visit_time;
      if (site_visit !== true || visitOk.get(String(v.pin_id || '')) === false) return v;
      const day = typeof visit_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(visit_date) ? visit_date : null;
      const time = typeof visit_time === 'string' && visit_time.trim() ? visit_time.trim().slice(0, 40) : null;
      return { ...v, site_visit_requested_at: now, site_visit_date: day, site_visit_time: time };
    });
    op = { ...op, values: Array.isArray(op.values) ? vals : vals[0] };
  }
  // A signed-in developer is scoped to their own pins everywhere: they see only
  // their projects on the live map and in the map editor, and any pin they
  // create/edit/delete is owner-stamped and held for super-admin review. Buyers,
  // agents and anonymous visitors are unaffected.
  // Developers with editing access are limited to their own pins in their
  // dashboard's Map Editor (it sends X-Mg-Scope: dev-editor) and for every
  // write. On the public live map they read every live pin, like any visitor.
  // View-only developers (access: 'viewer') are always treated as a visitor.
  const isEditorDev = current?.role === 'developer' && (await canEditProjects(current.id));
  const developerId = isEditorDev && (devEditorView || op.action !== 'select') ? current!.id : undefined;
  const scopedPins = !!developerId && op.table === 'pins';
  // Developers adding pins in their Map Editor: the plan's project-listing limit applies.
  if (scopedPins && (op.action === 'insert' || op.action === 'upsert') && current) {
    const adding = Array.isArray(op.values) ? op.values.length : op.values ? 1 : 0;
    const gate = op.action === 'insert' && adding ? await guardProjectLimit(current, adding) : null;
    if (gate) {
      const b = await gate.json();
      return NextResponse.json({ data: null, error: b.error }, { status: 402 });
    }
  }

  // Developer name on a pin → that developer's logo from Super admin → Developers.
  if (op.table === 'pins' && (op.action === 'insert' || op.action === 'update') && op.values && !Array.isArray(op.values) && 'developer' in op.values) {
    const v = op.values as Record<string, unknown>;
    const idf = op.filters?.find((f) => f.col === 'id' && f.op === 'eq');
    const current = 'image' in v ? v.image
      : op.action === 'update' && idf && 'val' in idf ? await pinImageDigest(String(idf.val)).catch(() => '') : null;
    const logo = await autoLogo(v.developer, current);
    if (logo) op = { ...op, values: { ...v, image: logo } };
  }

  const result = await runDbOp(op, !!staff, { developerId });

  // A visitor's enquiry from the live map → email the Mappingg team.
  if (!staff && op.table === 'leads' && op.action === 'insert' && !result.error) {
    for (const v of (Array.isArray(op.values) ? op.values : op.values ? [op.values] : []) as Record<string, unknown>[]) {
      const pin = v.pin_id ? await (await getDb()).collection('pins').findOne({ id: String(v.pin_id) }, { projection: { title: 1, number: 1, developer: 1 } }).catch(() => null) : null;
      const project = pin ? String(pin.title || `#${pin.number ?? ''}`) : '';
      pushToCrm({
        name: String(v.name || ''), mobile: String(v.whatsapp || ''), email: String(v.email || ''), project, builder: String(pin?.developer || ''),
        source: v.site_visit_requested_at ? 'Map "Book Site Visit" form' : 'Map enquiry form', page, extra: [['Role', v.role], ['Opted in to', optInSummary(v.consent as ConsentRecord)], ...(v.site_visit_requested_at ? [['Site visit', siteVisitSlot(v.site_visit_date, v.site_visit_time) || 'Not chosen'] as [string, string]] : [])], message: String(v.message || ''), ip: visitor,
      });
      const visit = !!v.site_visit_requested_at;
      notifyAdmin(`${visit ? 'Site visit request' : 'New enquiry'}${project ? `: ${project}` : ''} — ${String(v.name || 'visitor')}`, {
        title: visit ? 'Site visit request from the live map' : 'New enquiry from the live map',
        body: [],
        rows: [['Name', v.name], ['WhatsApp', v.whatsapp], ['Email', v.email], ['Role', v.role], ['Project', project], ...(visit ? [['Site visit', siteVisitSlot(v.site_visit_date, v.site_visit_time) || 'Not chosen'] as [string, string]] : []), ['Message', v.message]],
        cta: { label: 'Open leads', href: '/dashboard/s-admin' },
      }, typeof v.email === 'string' && v.email ? v.email : undefined);
    }
  }

  // A developer adding / editing / removing a pin on their dashboard map is
  // recorded for the super admin (Developer projects tab + notification bell).
  if (scopedPins && current && !result.error && op.action !== 'select') {
    const vals = Array.isArray(op.values) ? op.values : op.values ? [op.values] : [];
    let title = vals.length === 1 && vals[0].title ? `“${String(vals[0].title)}”` : vals.length > 1 ? `${vals.length} projects` : 'a project';
    if (op.action === 'delete') {
      // A developer's delete is only a request (see db-engine) — name the project in the log.
      const idf = op.filters?.find((f) => f.col === 'id' && f.op === 'eq');
      const pin = idf && 'val' in idf ? await (await getDb()).collection('pins').findOne({ id: String(idf.val) }, { projection: { title: 1 } }) : null;
      if (pin?.title) title = `“${String(pin.title)}”`;
    }
    const type = op.action === 'delete' ? 'project_delete_requested' : op.action === 'insert' ? 'project_added' : 'project_edited';
    const verb = type === 'project_delete_requested' ? 'Asked to delete' : type === 'project_added' ? 'Added' : 'Edited';
    await logActivity({
      user_id: current.id, email: current.email, role: current.role, type,
      detail: `${verb} ${title}${type === 'project_delete_requested' ? ' — waiting for super admin approval' : ' on the map — waiting for approval'}`,
    });
  }
  // A map is loading its pins: pre-encode the marker thumbnails it is about to
  // request, in a few batched queries (no-op if done in the last few minutes).
  // Skipped on Vercel: every new serverless instance re-encoded all thumbnails (CPU), and
  // /api/media responses are cached by the CDN forever anyway.
  if (!process.env.VERCEL && op.table === 'pins' && op.action === 'select' && !result.error && !scopedPins) warmPinThumbs();

  // Stored images (pin logos, brochures, infra icons) go out as cacheable URLs, not inline base64.
  let data = result.data ? withMediaUrls(op.table, result.data) : result.data;
  // History lists only show each entry's number/name; the stored copy keeps its
  // images in the database (and backups), and restores happen server-side.
  if (op.table === 'pins_history' && op.action === 'select' && data) data = withoutHistoryImages(data);
  // Only staff get a pin's brochure file URL; the live map gets a flag and opens
  // it through /api/brochure, which decides who may download it.
  if (op.table === 'pins' && op.action === 'select' && !staff && data) data = withoutBrochureUrl(data);
  // Workflow-only fields stay with the team (a developer's own scoped reads keep them,
  // so they can follow the review status of their projects).
  if (op.table === 'pins' && op.action === 'select' && !staff && !scopedPins && data) data = withoutInternalPinFields(data);
  if (op.table === 'pins' && op.action === 'select' && !staff && data) data = withoutSourcingFields(data);
  const res = NextResponse.json({ data, error: result.error }, { status: result.status });

  // Cache only shared, non-personalised reads of public tables. A developer's
  // owner-scoped pins are personal, so they are never publicly cached.
  if (op.action === 'select' && PUBLIC_TABLES.has(op.table) && !staff && !scopedPins) {
    // A day of stale-while-revalidate: after a quiet hour the CDN still answers at once
    // with the last copy and refreshes it in the background, instead of a ~5 s cold
    // database read for whoever opens the map first.
    res.headers.set('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=86400');
  } else {
    res.headers.set('Cache-Control', 'private, no-store');
  }
  return res;
}

// Reads — cacheable by the browser/CDN. The op is passed as a JSON query param.
export async function GET(req: NextRequest) {
  const raw = req.nextUrl.searchParams.get('op');
  if (!raw) return invalid('missing op');
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return invalid('bad op json');
  }
  const parsed = opSchema.safeParse(parsedJson);
  if (!parsed.success) return invalid(parsed.error.flatten());
  if (parsed.data.action !== 'select') return invalid('GET only supports select');
  const devEditor = req.headers.get('x-mg-scope') === 'dev-editor' || req.nextUrl.searchParams.get('scope') === 'dev-editor';
  return handle(parsed.data as DbOp, devEditor);
}

// Writes (and any non-select op).
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ data: null, error: { message: 'Invalid JSON' } }, { status: 400 });
  }
  const parsed = opSchema.safeParse(body);
  if (!parsed.success) return invalid(parsed.error.flatten());
  return handle(parsed.data as DbOp, req.headers.get('x-mg-scope') === 'dev-editor', clientIp(req), visitorIp(req), pageOf(req));
}
