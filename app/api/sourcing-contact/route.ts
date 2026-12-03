import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { getDb } from '@/lib/mongodb';
import { verificationOf } from '@/lib/verification';
import { guardProjectAccess } from '@/lib/subscriptions/guards';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// GET /api/sourcing-contact?n=<pin number> — the project's sourcing manager (name +
// phone, set by the team in the project form) for the live map's details panel.
// Only approved Channel partner / Agent / Broker accounts get it; everyone else —
// visitors, buyers, developers, accounts still waiting for approval — gets 403,
// and every other pin read strips these fields (app/api/db).
const noStore = { 'Cache-Control': 'private, no-store' };

export async function GET(req: NextRequest) {
  const n = Number(req.nextUrl.searchParams.get('n'));
  if (!Number.isInteger(n) || n <= 0 || n > 1_000_000) return NextResponse.json({ data: null, error: { message: 'Unknown project' } }, { status: 400, headers: noStore });
  const user = await getCurrentUser();
  if (!user || user.role !== 'agent') return NextResponse.json({ data: null, error: { message: 'For channel partners only' } }, { status: 403, headers: noStore });
  const db = await getDb();
  const account = await db.collection('users').findOne({ email: user.email.toLowerCase() }, { projection: { verified: 1, verification: 1 } });
  if (verificationOf(account) !== 'approved') return NextResponse.json({ data: null, error: { message: 'Your account is waiting for approval' } }, { status: 403, headers: noStore });

  const pin = await db.collection<{ id: string; sourcing_manager_name?: string; sourcing_manager_phone?: string }>('pins')
    .findOne({ number: n, hidden: { $ne: true } }, { projection: { id: 1, sourcing_manager_name: 1, sourcing_manager_phone: 1 } });
  if (!pin) return NextResponse.json({ data: null, error: { message: 'Project not found' } }, { status: 404, headers: noStore });
  // Same plan limit as opening the project's details (counted once per project).
  const gate = await guardProjectAccess(user, String(pin.id));
  if (gate) return gate;
  const name = String(pin.sourcing_manager_name || '').trim(), phone = String(pin.sourcing_manager_phone || '').trim();
  return NextResponse.json({ data: phone || name ? { name, phone } : null }, { headers: noStore });
}
