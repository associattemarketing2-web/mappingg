import { NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { hasPermission } from '@/lib/staff';
import { CP_SOURCE } from '@/lib/cp-enquiries';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// S-admin → Map & Projects → Channel partners: which projects each channel partner
// opened with "Know more" on the live map (lib/cp-enquiries). Newest first.
// Needs the 'accounts' permission (the owner always has it).

const LIMIT = 5000;

export async function GET() {
  if (!(await hasPermission('accounts'))) return NextResponse.json({ error: { message: 'Not authorized' } }, { status: 401 });
  const db = await getDb();
  const rows = await db.collection('leads').find({ source: CP_SOURCE }, {
    projection: { id: 1, pin_id: 1, account_id: 1, name: 1, email: 1, whatsapp: 1, enquiry_clicks: 1, created_at: 1, last_enquired_at: 1 },
  }).sort({ last_enquired_at: -1 }).limit(LIMIT).toArray() as Record<string, any>[];

  const pinIds = Array.from(new Set(rows.map((r) => String(r.pin_id || '')).filter(Boolean)));
  const userIds = Array.from(new Set(rows.map((r) => String(r.account_id || '')).filter(Boolean)));
  const [pins, users] = await Promise.all([
    pinIds.length ? db.collection('pins').find({ id: { $in: pinIds } }, { projection: { id: 1, title: 1, number: 1, location: 1, developer: 1 } }).toArray() : [],
    userIds.length ? db.collection('users').find({ id: { $in: userIds } }, { projection: { id: 1, name: 1, email: 1, mobile: 1, profile: 1 } }).toArray() : [],
  ]) as [Record<string, any>[], Record<string, any>[]];
  const pinById = new Map(pins.map((p) => [String(p.id), p]));
  const userById = new Map(users.map((u) => [String(u.id), u]));

  const data = rows.map((r) => {
    const p = pinById.get(String(r.pin_id));
    const u = userById.get(String(r.account_id));
    return {
      id: String(r.id),
      partner: {
        id: String(r.account_id || ''),
        name: String(u?.name || r.name || ''),
        email: String(u?.email || r.email || ''),
        mobile: String(u?.mobile || r.whatsapp || ''),
        agency: String(u?.profile?.agency || u?.profile?.company || ''),
      },
      project: p ? { id: String(p.id), title: String(p.title || 'Untitled project'), number: p.number ?? null, location: String(p.location || ''), developer: String(p.developer || '') } : null,
      clicks: Number(r.enquiry_clicks) || 1,
      first_at: r.created_at || null,
      last_at: r.last_enquired_at || r.created_at || null,
    };
  });
  return NextResponse.json({ data }, { headers: { 'Cache-Control': 'private, no-store' } });
}
