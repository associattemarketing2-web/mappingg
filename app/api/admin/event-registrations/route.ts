import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { getDb } from '@/lib/mongodb';
import { hasPermission } from '@/lib/staff';
import { getCurrentUser } from '@/lib/auth';
import { buildConsent } from '@/lib/consent';
import { EVENT_SOURCE, parseAdminEventInput } from '@/lib/event-registration';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Admin → CRM & Leads → Event registrations. Everyone who registered on the
// Mappingg Events landing site (see app/api/event-registration). Needs the
// 'leads' permission; like the CRM, an employee sees (and edits) only the
// registrations transferred to them.
//   GET    list
//   POST   add a registration by hand (no confirmation email/WhatsApp is sent)
//   PATCH  edit one { id, ...fields } — consent is never changed here
//   DELETE ?id=…  remove one (super admin only)

type Doc = { _id: string; [k: string]: any };
const err = (message: string, status: number) => NextResponse.json({ error: { message } }, { status });

async function ctx() {
  if (!(await hasPermission('leads'))) return null;
  const me = await getCurrentUser();
  const isAdmin = me?.role === 'admin';
  const scope = isAdmin ? {} : { assigned_to: me?.id || '__nobody' };
  const col = (await getDb()).collection<Doc>('contact_leads');
  return { me, isAdmin, scope, col };
}

export async function GET() {
  const c = await ctx();
  if (!c) return err('Not authorized', 401);
  const rows = await c.col
    .find({ source: EVENT_SOURCE, ...c.scope }, { projection: { _id: 0, id: 1, name: 1, email: 1, phone: 1, attendee_type: 1, city: 1, event: 1, status: 1, notes: 1, consent: 1, notified: 1, added_by: 1, created_at: 1, updated_at: 1 } })
    .sort({ created_at: -1 })
    .limit(5000)
    .toArray();
  return NextResponse.json({ data: rows, can_delete: c.isAdmin }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: NextRequest) {
  const c = await ctx();
  if (!c) return err('Not authorized', 401);
  const raw = await req.json().catch(() => null);
  const p = parseAdminEventInput(raw);
  if (!p.ok) return err(p.message, 400);
  const v = p.value;
  if (await c.col.findOne({ source: EVENT_SOURCE, email: v.email, event: v.event })) {
    return err('This email is already registered for that event.', 409);
  }
  const now = new Date();
  const at = now.toISOString();
  const id = randomUUID();
  const consent = { ...buildConsent('event', { enquiry: true, call: v.consent_call, whatsapp: v.consent_whatsapp }, now), source: `Added by admin (${c.me?.email || c.me?.id || 'staff'})` };
  const doc: Doc = {
    _id: id, id,
    name: v.name, email: v.email, phone: v.phone, attendee_type: v.attendee_type, city: v.city, event: v.event,
    subject: `Event: ${v.event}`,
    message: `Registered for ${v.event} as ${v.attendee_type}${v.city ? ` from ${v.city}` : ''}.`,
    consent, source: EVENT_SOURCE, status: v.status, notes: v.notes,
    added_by: c.me?.id || null,
    // An employee's own additions stay visible to them.
    ...(c.isAdmin ? {} : { assigned_to: c.me?.id }),
    created_at: at, updated_at: at,
  };
  await c.col.insertOne(doc);
  const { _id, ...data } = doc;
  return NextResponse.json({ data }, { status: 201 });
}

export async function PATCH(req: NextRequest) {
  const c = await ctx();
  if (!c) return err('Not authorized', 401);
  const raw = await req.json().catch(() => null);
  const id = typeof raw?.id === 'string' ? raw.id : '';
  if (!id) return err('Missing id', 400);
  const cur = await c.col.findOne({ _id: id, source: EVENT_SOURCE, ...c.scope });
  if (!cur) return err('Registration not found', 404);
  const p = parseAdminEventInput({ ...raw, consent_call: undefined, consent_whatsapp: undefined });
  if (!p.ok) return err(p.message, 400);
  const v = p.value;
  if ((v.email !== cur.email || v.event !== cur.event)
    && await c.col.findOne({ _id: { $ne: id }, source: EVENT_SOURCE, email: v.email, event: v.event })) {
    return err('This email is already registered for that event.', 409);
  }
  const patch = {
    name: v.name, email: v.email, phone: v.phone, attendee_type: v.attendee_type, city: v.city, event: v.event,
    status: v.status, notes: v.notes,
    subject: `Event: ${v.event}`,
    message: `Registered for ${v.event} as ${v.attendee_type}${v.city ? ` from ${v.city}` : ''}.`,
    updated_at: new Date().toISOString(), updated_by: c.me?.id || null,
  };
  await c.col.updateOne({ _id: id }, { $set: patch });
  return NextResponse.json({ data: { ...cur, ...patch, _id: undefined } });
}

export async function DELETE(req: NextRequest) {
  const c = await ctx();
  if (!c) return err('Not authorized', 401);
  if (!c.isAdmin) return err('Only the super admin can delete registrations.', 403);
  const id = req.nextUrl.searchParams.get('id') || '';
  if (!id) return err('Missing id', 400);
  const r = await c.col.deleteOne({ _id: id, source: EVENT_SOURCE });
  if (!r.deletedCount) return err('Registration not found', 404);
  return NextResponse.json({ data: { ok: true } });
}
