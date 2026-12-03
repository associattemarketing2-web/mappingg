import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getDb } from '@/lib/mongodb';
import { hasPermission } from '@/lib/staff';
import { localitiesOf } from '@/lib/locality';
import { getCurrentUser } from '@/lib/auth';
import { idsParam, moveToTrash } from '@/lib/trash';
import { addBuyerSignupLead, buyerLeadDoc, buyersWithoutLead, syncBuyerLeads } from '@/lib/signup-leads';
import { listEmployees } from '@/lib/staff';
import { siteVisitSlot } from '@/lib/site-visit';
import { EVENT_SOURCE } from '@/lib/event-registration';
import { CP_SOURCE } from '@/lib/cp-enquiries';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Loading buyer accounts also adds any missing buyer leads first — give it room on a slow database.
export const maxDuration = 60;

// CRM leads. Admin-only; needs the 'leads' permission (the owner always has it).
// Three sources:
//   contact (default) → contact-form submissions (`contact_leads`)
//   map               → "Enquire" requests from project cards on the live map
//                       (`leads`), from buyers/investors, agents and developers.
//   signup            → buyers who created an account (also in `contact_leads`,
//                       marked source "Buyer sign-up" — see lib/signup-leads.ts)
// Event registrations (also `contact_leads`) are left out: they have their own
// admin tab (app/api/admin/event-registrations).
// Real-estate pipeline. 'won' is shown as "Booked". 'not_answered' and 'call_back'
// are call outcomes that stay open for follow-up; 'spam' closes the lead like 'lost'.
const STATUSES = ['new', 'contacted', 'not_answered', 'call_back', 'site_visit', 'negotiation', 'won', 'lost', 'spam'] as const;
const SOURCES = { contact: 'contact_leads', map: 'leads', signup: 'contact_leads' } as const;
type Source = keyof typeof SOURCES;
const SIGNUP = 'Buyer sign-up';
/** Which rows of the table belong to each source. */
const SOURCE_FILTER: Record<Source, Record<string, unknown>> = {
  contact: { source: { $nin: [SIGNUP, EVENT_SOURCE] } },
  // Channel partners' "Know more" clicks have their own tab (lib/cp-enquiries).
  map: { source: { $ne: CP_SOURCE } },
  signup: { source: SIGNUP },
};

// The CRM filters and counts in the browser, so it loads the newest leads in one go.
const LEADS_LIMIT = 5000;

const sourceOf = (v: string | null | undefined): Source => (v === 'map' ? 'map' : v === 'signup' ? 'signup' : 'contact');
/** The super admin sees every lead; an employee only the leads transferred to them. */
async function leadScope(): Promise<Record<string, unknown>> {
  const me = await getCurrentUser();
  return me?.role === 'admin' ? {} : { assigned_to: me?.id || '__nobody' };
}
const unauthorized = () => NextResponse.json({ error: { message: 'Not authorized' } }, { status: 401 });

function strip<T extends Record<string, any>>(doc: T) {
  const { _id, ...rest } = doc;
  return rest;
}

type Pin = {
  id: string; title?: string; number?: number; location?: string; developer?: string; status?: string; type?: string;
  price?: string; configuration?: string; sqft?: string; possession_timeline?: string;
};
// Project fields shown with a map enquiry in the CRM.
const PIN_FIELDS = { id: 1, title: 1, number: 1, location: 1, developer: 1, status: 1, type: 1, price: 1, configuration: 1, sqft: 1, possession_timeline: 1 };

/** A map enquiry in the CRM's lead shape, with the project it was about. */
function mapLead(doc: Record<string, any>, pin?: Pin) {
  const l = strip(doc);
  return {
    ...l,
    source: 'map',
    status: STATUSES.includes(l.status) ? l.status : 'new',
    phone: l.whatsapp || l.phone || '',
    role: ['buyer', 'agent', 'developer'].includes(l.role) ? l.role : 'buyer',
    project: pin ? {
      id: pin.id, title: pin.title || '', number: pin.number ?? null, location: pin.location || '',
      developer: pin.developer || '', status: pin.status || '', type: pin.type || '', price: pin.price || '',
      configuration: pin.configuration || '', sqft: pin.sqft || '', possession: pin.possession_timeline || '',
    } : null,
    enquiry_clicks: Number(l.enquiry_clicks) || 1,
    site_visit_slot: l.site_visit_requested_at ? siteVisitSlot(l.site_visit_date, l.site_visit_time) : '',
    last_enquired_at: l.last_enquired_at || l.created_at || null,
    locations: localitiesOf(pin?.location),
  };
}

async function withProjects(rows: Record<string, any>[]) {
  const db = await getDb();
  const ids = Array.from(new Set(rows.map((r) => String(r.pin_id || '')).filter(Boolean)));
  const pins = ids.length
    ? ((await db.collection('pins').find({ id: { $in: ids } }, { projection: PIN_FIELDS }).toArray()) as unknown as Pin[])
    : [];
  const byId = new Map(pins.map((p) => [String(p.id), p]));
  return withAccounts(rows.map((r) => mapLead(r, byId.get(String(r.pin_id)))));
}

/** Map enquiries from people with an account (buyer, agent or developer — matched
 *  by account or email) get that account's details, login data and preferences;
 *  everyone else is a guest. */
async function withAccounts(rows: Record<string, any>[]) {
  const db = await getDb();
  const ids = Array.from(new Set(rows.map((r) => String(r.account_id || '')).filter(Boolean)));
  const emails = Array.from(new Set(rows.map((r) => String(r.email || '').trim().toLowerCase()).filter(Boolean)));
  if (!ids.length && !emails.length) return rows.map((r) => ({ ...r, account: null }));
  const users = await db.collection('users').find(
    { role: { $in: ['buyer', 'agent', 'developer'] }, $or: [{ id: { $in: ids } }, { email: { $in: emails } }] },
    { projection: { id: 1, email: 1, name: 1, mobile: 1, role: 1, last_login_at: 1, login_count: 1, profile: 1, compare_pins: 1, created_at: 1 } },
  ).toArray() as Record<string, any>[];
  const byId = new Map(users.map((u) => [String(u.id), u]));
  const byEmail = new Map(users.map((u) => [String(u.email || '').toLowerCase(), u]));
  // How many map enquiries each buyer has made in total.
  const countFor = (u: Record<string, any>) => rows.filter((r) => String(r.account_id || '') === String(u.id) || String(r.email || '').toLowerCase() === String(u.email || '').toLowerCase()).length;
  return rows.map((r) => {
    const u = byId.get(String(r.account_id || '')) || byEmail.get(String(r.email || '').trim().toLowerCase());
    return {
      ...r,
      account: u ? {
        id: String(u.id), signed_in: !!r.account_id, role: String(u.role || 'buyer'), name: String(u.name || ''),
        email: String(u.email || ''), mobile: String(u.mobile || ''),
        last_login_at: u.last_login_at || null, login_count: Number(u.login_count || 0),
        profile: u.profile || {}, compare_count: Array.isArray(u.compare_pins) ? u.compare_pins.length : 0,
        enquiry_count: countFor(u), member_since: u.created_at || null,
      } : null,
    };
  });
}

/** Buyer sign-up leads + that buyer's account activity: logins, enquiries, compare list. */
async function withBuyerActivity(rows: Record<string, any>[]) {
  const db = await getDb();
  const ids = Array.from(new Set(rows.map((r) => String(r.account_id || '')).filter(Boolean)));
  if (!ids.length) return rows.map((r) => strip(r));
  const users = await db.collection('users').find({ id: { $in: ids } }, {
    projection: { id: 1, last_login_at: 1, login_count: 1, compare_pins: 1, profile: 1, mobile: 1, created_at: 1 },
  }).toArray() as Record<string, any>[];
  const byUser = new Map(users.map((u) => [String(u.id), u]));
  // Their map enquiries: made while signed in (account_id) or with the same email.
  const emails = rows.map((r) => String(r.email || '').toLowerCase()).filter(Boolean);
  const enq = await db.collection('leads').find(
    { $or: [{ account_id: { $in: ids } }, { email: { $in: emails } }] },
    { projection: { account_id: 1, email: 1, pin_id: 1, created_at: 1, site_visit_requested_at: 1, site_visit_date: 1, site_visit_time: 1 } },
  ).sort({ created_at: -1 }).toArray() as Record<string, any>[];
  const pinIds = Array.from(new Set([...enq.map((e) => String(e.pin_id)), ...users.flatMap((u) => (Array.isArray(u.compare_pins) ? u.compare_pins.map(String) : []))]));
  const pins = pinIds.length
    ? (await db.collection('pins').find({ id: { $in: pinIds } }, { projection: { id: 1, title: 1, number: 1, location: 1 } }).toArray() as unknown as Pin[])
    : [];
  const pinById = new Map(pins.map((p) => [String(p.id), p]));
  const proj = (id: string) => { const p = pinById.get(id); return p ? { id: p.id, title: p.title || 'Untitled project', number: p.number ?? null, location: p.location || '' } : null; };
  return rows.map((r) => {
    const u = byUser.get(String(r.account_id));
    const email = String(r.email || '').toLowerCase();
    const mine = enq.filter((e) => String(e.account_id) === String(r.account_id) || (email && String(e.email || '').toLowerCase() === email));
    return {
      ...strip(r),
      buyer: {
        last_login_at: u?.last_login_at || r.last_login_at || null,
        login_count: Number(u?.login_count ?? r.login_count ?? 0),
        profile: u?.profile || {},
        enquiries: mine.map((e) => ({ at: e.created_at, site_visit: !!e.site_visit_requested_at, site_visit_slot: siteVisitSlot(e.site_visit_date, e.site_visit_time), project: proj(String(e.pin_id)) })).filter((e) => e.project),
        compare: (Array.isArray(u?.compare_pins) ? u!.compare_pins.map(String) : []).map(proj).filter(Boolean),
        account_exists: !!u,
      },
    };
  });
}

export async function GET(req: NextRequest) {
  if (!(await hasPermission('leads'))) return unauthorized();
  // Who a lead can be transferred to: employees who can open Leads.
  if (req.nextUrl.searchParams.get('staff')) {
    if ((await getCurrentUser())?.role !== 'admin') return NextResponse.json({ data: [] }); // only the super admin transfers
    const staff = (await listEmployees()).filter((e) => e.permissions.includes('leads'));
    return NextResponse.json({ data: staff.map((e) => ({ id: e.id, name: e.name || e.email, email: e.email, mobile: e.mobile || '' })) });
  }
  // Super admin: what everyone did on leads (notes, status, follow-ups, transfers), newest first.
  if (req.nextUrl.searchParams.get('activity')) {
    if ((await getCurrentUser())?.role !== 'admin') return unauthorized();
    const db = await getDb();
    const proj = { projection: { id: 1, name: 1, source: 1, activity: 1 } };
    const [contact, map] = await Promise.all([
      db.collection('contact_leads').find({ last_activity_at: { $exists: true }, source: { $ne: EVENT_SOURCE } }, proj).toArray() as Promise<Record<string, any>[]>,
      db.collection('leads').find({ last_activity_at: { $exists: true }, source: { $ne: CP_SOURCE } }, proj).toArray() as Promise<Record<string, any>[]>,
    ]);
    const tab = (l: Record<string, any>, isMap: boolean): Source => (isMap ? 'map' : l.source === SIGNUP ? 'signup' : 'contact');
    const items = [...contact.map((l) => [l, false] as const), ...map.map((l) => [l, true] as const)]
      .flatMap(([l, isMap]) => (Array.isArray(l.activity) ? l.activity : []).map((e: LeadEvent) => ({ ...e, lead_id: l.id, lead_name: l.name || '', lead_source: tab(l, isMap) })))
      .sort((x, y) => String(y.at).localeCompare(String(x.at)))
      .slice(0, 500);
    return NextResponse.json({ data: items });
  }
  const source = sourceOf(req.nextUrl.searchParams.get('source'));
  // Employees work buyer-account leads and map enquiries transferred to them; the contact form stays with the super admin.
  if (source === 'contact' && (await getCurrentUser())?.role !== 'admin') return NextResponse.json({ data: [], total: 0, truncated: false });
  // Every buyer account is a lead — add any that are missing (older accounts etc.).
  if (source === 'signup') await syncBuyerLeads();
  const db = await getDb();
  const coll = db.collection(SOURCES[source]);
  const filter = { ...SOURCE_FILTER[source], ...(await leadScope()) };
  let [rows, total] = await Promise.all([
    coll.find(filter).sort({ created_at: -1 }).limit(LEADS_LIMIT).toArray() as Promise<Record<string, any>[]>,
    coll.countDocuments(filter),
  ]);
  // The super admin sees every buyer account here — also one whose lead row
  // could not be written (it is listed from the account and saved on first edit).
  if (source === 'signup' && (await getCurrentUser())?.role === 'admin') {
    const unsaved = (await buyersWithoutLead().catch(() => [])).map(buyerLeadDoc);
    if (unsaved.length) {
      rows = [...unsaved, ...rows].sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
      total += unsaved.length;
    }
  }
  const data = source === 'map' ? await withProjects(rows) : source === 'signup' ? await withBuyerActivity(rows) : rows.map((r) => strip(r));
  // `total` lets the panel say so if older leads were left out (never silently).
  return NextResponse.json({ data, total, truncated: total > rows.length });
}

const patchSchema = z.object({
  id: z.string().min(1),
  source: z.enum(['contact', 'map', 'signup']).optional(),
  status: z.enum(STATUSES).optional(),
  // The super admin's free-text internal notes (one field, overwritten).
  notes: z.string().max(4000).optional(),
  // A note added to the lead's timeline (super admin or the employee working it).
  add_note: z.string().trim().min(1).max(2000).optional(),
  // Next follow-up (ISO date/time), or null to clear.
  follow_up_at: z.string().max(40).nullable().optional(),
  // Transfer the lead to an employee (their user id), or null to unassign. Super admin only.
  assigned_to: z.string().min(1).nullable().optional(),
});

/** One entry in a lead's timeline — what was done, by whom, when. */
interface LeadEvent {
  id: string; at: string; type: 'note' | 'status' | 'follow_up' | 'assigned' | 'unassigned';
  text?: string; from?: string; to?: string; by_id?: string; by_name?: string; by_role?: string;
}
const MAX_EVENTS = 300;

export async function PATCH(req: NextRequest) {
  if (!(await hasPermission('leads'))) return unauthorized();
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: { message: 'Invalid request' } }, { status: 400 });
  }
  const me = await getCurrentUser();
  if (!me) return unauthorized();
  const isOwner = me.role === 'admin';
  const { id, status, notes, add_note, follow_up_at, assigned_to } = parsed.data;
  // Employees work their own leads like a CRM (status, notes, follow-ups) but
  // can't overwrite the internal notes or move leads to someone else.
  if (!isOwner && (notes !== undefined || assigned_to !== undefined)) {
    return NextResponse.json({ error: { message: 'Only the super admin can do that.' } }, { status: 403 });
  }
  if (follow_up_at && Number.isNaN(Date.parse(follow_up_at))) {
    return NextResponse.json({ error: { message: 'Invalid follow-up date' } }, { status: 400 });
  }
  const source = sourceOf(parsed.data.source);
  const db = await getDb();
  const coll = db.collection(SOURCES[source]);
  let cur = (await coll.findOne({ id, ...(await leadScope()) })) as Record<string, any> | null;
  // A buyer listed straight from their account (no lead row yet): save the row now.
  if (!cur && source === 'signup' && isOwner && id.startsWith('buyer-')) {
    const u = await db.collection('users').findOne({ id: id.slice('buyer-'.length), role: 'buyer' }) as Record<string, any> | null;
    if (u && await addBuyerSignupLead({
      id: String(u.id), name: u.name, email: String(u.email || ''), mobile: u.mobile, profile: u.profile,
      provider: u.provider === 'google' ? 'google' : 'password', created_at: u.created_at,
    })) cur = (await coll.findOne({ account_id: String(u.id) })) as Record<string, any> | null;
  }
  if (!cur) return NextResponse.json({ error: { message: 'Lead not found' } }, { status: 404 });

  const now = new Date().toISOString();
  const meDoc = await db.collection('users').findOne({ id: me.id }, { projection: { name: 1 } });
  const by = { by_id: me.id, by_name: String(meDoc?.name || me.email), by_role: isOwner ? 'admin' : 'employee' };
  const events: LeadEvent[] = [];
  const ev = (e: Omit<LeadEvent, 'id' | 'at'>) => events.push({ id: randomUUID(), at: now, ...by, ...e });

  const patch: Record<string, unknown> = { updated_at: now };
  if (status && status !== (cur.status || 'new')) {
    patch.status = status;
    ev({ type: 'status', from: String(cur.status || 'new'), to: status });
  }
  if (typeof notes === 'string') patch.notes = notes;
  if (add_note) ev({ type: 'note', text: add_note });
  if (follow_up_at !== undefined && (follow_up_at || null) !== (cur.follow_up_at || null)) {
    patch.follow_up_at = follow_up_at || null;
    ev({ type: 'follow_up', to: follow_up_at || '' });
  }
  if (assigned_to !== undefined) {
    if (source === 'contact') return NextResponse.json({ error: { message: 'Contact-form leads cannot be transferred.' } }, { status: 400 });
    if (assigned_to === null) {
      if (cur.assigned_to) ev({ type: 'unassigned', from: String(cur.assigned_name || '') });
      Object.assign(patch, { assigned_to: null, assigned_name: null, assigned_email: null, assigned_at: null, assigned_by: me.email });
    } else {
      const emp = await db.collection('users').findOne({ id: assigned_to, role: 'employee' }, { projection: { id: 1, name: 1, email: 1, permissions: 1 } });
      if (!emp) return NextResponse.json({ error: { message: 'That employee no longer exists.' } }, { status: 404 });
      if (!(Array.isArray(emp.permissions) && emp.permissions.includes('leads'))) {
        return NextResponse.json({ error: { message: 'This employee has no access to Leads — give them the Leads permission first.' } }, { status: 400 });
      }
      if (String(cur.assigned_to || '') !== String(emp.id)) ev({ type: 'assigned', to: String(emp.name || emp.email), from: String(cur.assigned_name || '') });
      Object.assign(patch, {
        assigned_to: String(emp.id), assigned_name: String(emp.name || emp.email), assigned_email: String(emp.email),
        assigned_at: now, assigned_by: me.email,
      });
    }
  }
  if (events.length) {
    const prev: LeadEvent[] = Array.isArray(cur.activity) ? cur.activity : [];
    patch.activity = [...events, ...prev].slice(0, MAX_EVENTS); // newest first
    patch.last_activity_at = now;
    patch.last_activity_by = by.by_name;
  }
  await coll.updateOne({ id: cur.id }, { $set: patch });
  const row = (await coll.findOne({ id: cur.id })) as Record<string, any> | null;
  if (!row) return NextResponse.json({ data: null });
  const data = source === 'map' ? (await withProjects([row]))[0] : strip(row);
  return NextResponse.json({ data });
}

// A lead the super admin adds by hand (phone call, walk-in, referral, ad…). It is
// kept with the contact-form leads (`contact_leads`) under the source picked.
// Keep in step with MANUAL_SOURCES in components/admin/AdminApp.tsx (the Add Lead form).
const MANUAL_SOURCES = ['Phone call', 'Walk-in', 'Referral', 'WhatsApp', 'Website', 'Google Ads', 'Facebook Ads', 'Instagram', 'Other'] as const;
const createSchema = z.object({
  name: z.string().trim().min(1).max(120),
  phone: z.string().trim().max(30).optional().default(''),
  email: z.string().trim().max(160).optional().default(''),
  source: z.enum(MANUAL_SOURCES),
  subject: z.string().trim().max(200).optional().default(''),
  location: z.string().trim().max(120).optional().default(''),
  message: z.string().trim().max(2000).optional().default(''),
  status: z.enum(STATUSES).optional().default('new'),
  follow_up_at: z.string().max(40).nullable().optional(),
}).refine((d) => d.phone || d.email, { message: 'Add a phone number or an email.' })
  .refine((d) => !d.email || z.string().email().safeParse(d.email).success, { message: 'That email address does not look right.' });

export async function POST(req: NextRequest) {
  if (!(await hasPermission('leads'))) return unauthorized();
  const me = await getCurrentUser();
  if (me?.role !== 'admin') return NextResponse.json({ error: { message: 'Only the super admin can add leads.' } }, { status: 403 });
  const parsed = createSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: { message: parsed.error.issues[0]?.message || 'Invalid request' } }, { status: 400 });
  }
  const d = parsed.data;
  if (d.follow_up_at && Number.isNaN(Date.parse(d.follow_up_at))) {
    return NextResponse.json({ error: { message: 'Invalid follow-up date' } }, { status: 400 });
  }
  const db = await getDb();
  const now = new Date().toISOString();
  const meDoc = await db.collection('users').findOne({ id: me.id }, { projection: { name: 1 } });
  const byName = String(meDoc?.name || me.email);
  const id = randomUUID();
  const event: LeadEvent = { id: randomUUID(), at: now, type: 'note', text: `Lead added by hand (${d.source})`, by_id: me.id, by_name: byName, by_role: 'admin' };
  const doc = {
    _id: id, id,
    name: d.name, phone: d.phone, email: d.email.toLowerCase(), subject: d.subject, location: d.location, message: d.message,
    source: d.source, status: d.status, notes: '', follow_up_at: d.follow_up_at || null,
    added_by: me.email, created_at: now, updated_at: now,
    activity: [event], last_activity_at: now, last_activity_by: byName,
  };
  await db.collection<{ _id: string; [k: string]: any }>('contact_leads').insertOne(doc);
  return NextResponse.json({ data: strip(doc) }, { status: 201 });
}

export async function DELETE(req: NextRequest) {
  if (!(await hasPermission('leads'))) return unauthorized();
  if ((await getCurrentUser())?.role !== 'admin') return NextResponse.json({ error: { message: 'Leads are view-only for employees.' } }, { status: 403 });
  const ids = idsParam(req.nextUrl.searchParams);
  if (!ids.length) return NextResponse.json({ error: { message: 'Missing id' } }, { status: 400 });
  const source = sourceOf(req.nextUrl.searchParams.get('source'));
  const db = await getDb();
  const coll = db.collection(SOURCES[source]);
  const actor = (await getCurrentUser())?.email;
  const scope = await leadScope();
  let deleted = 0;
  for (const id of ids) {
    const lead = await coll.findOne({ id, ...scope });
    if (!lead) continue;
    // Kept in Backups → Recycle bin so it can be restored.
    await moveToTrash({
      kind: 'lead', label: String(lead.name || lead.email || lead.phone || 'Lead'),
      sub: [lead.email, lead.phone || lead.mobile, lead.project_title || lead.project].filter(Boolean).map(String).join(' · '),
      docs: [{ collection: SOURCES[source], doc: lead }], deletedBy: actor,
    });
    await coll.deleteOne({ id });
    deleted++;
  }
  return NextResponse.json({ data: { ok: true, deleted } });
}
