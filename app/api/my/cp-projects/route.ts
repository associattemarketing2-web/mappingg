import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getCurrentUser } from '@/lib/auth';
import { getDb } from '@/lib/mongodb';
import { logActivity } from '@/lib/activity';
import { invalidateTable } from '@/lib/db-engine';
import { verificationOf } from '@/lib/verification';
import { developerLogo } from '@/lib/developers';
import { notifyAdmin } from '@/lib/mailer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// A channel partner (agent) telling us about a project that is missing from the map.
// It is stored as a normal map `pin` stamped with `owner_user_id`, so it lands in the
// super admin's Developer projects review queue (GET/POST /api/admin/submissions)
// exactly like a developer's — held as `pending_review` + `hidden` until approved.
// Channel partners can't edit or delete: once sent, only the super admin decides.
type PinDoc = { _id?: string; [k: string]: unknown };

const STATUSES = ['available', 'under_construction', 'upcoming', 'sold'] as const;

const createSchema = z.object({
  title: z.string().trim().min(2).max(160),
  developer: z.string().trim().max(120).optional().default(''),
  location: z.string().trim().min(2).max(160),
  type: z.string().trim().max(60).optional().default('Residential'),
  status: z.enum(STATUSES).optional().default('under_construction'),
  rera_number: z.string().trim().max(60).optional().default(''),
  price: z.string().trim().max(80).optional().default(''),
  configuration: z.string().trim().max(120).optional().default(''),
  description: z.string().trim().max(2000).optional().default(''),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

/** An approved channel partner, or null. */
async function partner() {
  const user = await getCurrentUser();
  if (!user || user.role !== 'agent') return null;
  const doc = await (await getDb()).collection('users').findOne({ id: user.id }, { projection: { role: 1, verification: 1, verified: 1, name: 1 } });
  return doc && verificationOf(doc) === 'approved' ? { ...user, name: String(doc.name || '') } : null;
}
const denied = () => NextResponse.json({ error: { message: 'Only approved channel partners can add projects.' } }, { status: 401 });
const noStore = { 'Cache-Control': 'private, no-store' };

function reviewOf(p: PinDoc): 'pending' | 'rejected' | 'live' {
  if (p.rejected) return 'rejected';
  if (p.pending_review) return 'pending';
  return 'live';
}

export async function GET() {
  const user = await partner();
  if (!user) return denied();
  const rows = (await (await getDb())
    .collection<PinDoc>('pins')
    .find(
      { owner_user_id: user.id },
      { projection: { id: 1, number: 1, title: 1, developer: 1, location: 1, status: 1, rera_number: 1, price: 1, configuration: 1, pending_review: 1, rejected: 1, created_at: 1, review_note: 1, reviewed_at: 1 } },
    )
    .sort({ created_at: -1 })
    .toArray()) as PinDoc[];
  const data = rows.map((p) => ({
    id: String(p.id), number: p.number ?? null, title: String(p.title || ''), developer: String(p.developer || ''),
    location: String(p.location || ''), status: String(p.status || ''), rera_number: String(p.rera_number || ''),
    price: String(p.price || ''), configuration: String(p.configuration || ''),
    review: reviewOf(p), review_note: String(p.review_note || ''),
    created_at: String(p.created_at || ''), reviewed_at: String(p.reviewed_at || ''),
  }));
  return NextResponse.json({ data }, { headers: noStore });
}

export async function POST(req: NextRequest) {
  const user = await partner();
  if (!user) return denied();
  const parsed = createSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: { message: 'Please fill in the project name and location.' } }, { status: 400 });
  }
  const d = parsed.data;
  const db = await getDb();
  const pins = db.collection<PinDoc>('pins');

  // Ten waiting projects at a time is plenty for a missing-project tip, and stops floods.
  const waiting = await pins.countDocuments({ owner_user_id: user.id, pending_review: true });
  if (waiting >= 10) {
    return NextResponse.json({ error: { message: 'You already have 10 projects waiting for approval. Please wait for the Mappingg team to review them.' } }, { status: 429 });
  }

  // Next free map number — the same lowest-unused scheme the map editor uses.
  const used = new Set<number>();
  for (const r of (await pins.find({}, { projection: { number: 1 } }).toArray()) as PinDoc[]) {
    const n = Number(r.number); if (Number.isInteger(n) && n > 0) used.add(n);
  }
  let number = 1; while (used.has(number)) number++;

  const id = randomUUID();
  const now = new Date().toISOString();
  const doc: PinDoc = {
    _id: id, id, number,
    title: d.title, developer: d.developer, location: d.location, type: d.type, status: d.status,
    rera_number: d.rera_number, price: d.price, configuration: d.configuration, description: d.description,
    image: (d.developer && (await developerLogo(d.developer))) || null,
    ...(d.lat != null && d.lng != null ? { lat: d.lat, lng: d.lng } : {}),
    owner_user_id: user.id, source: 'channel_partner',
    // Not on the public map until the super admin approves it.
    pending_review: true, rejected: false, hidden: true, highlighted: false,
    created_at: now, updated_at: now, submitted_at: now,
  };
  await pins.insertOne(doc);
  invalidateTable('pins');

  const detail = `Channel partner added missing project “${d.title}” (#${number}) — waiting for super admin approval`;
  await logActivity({ user_id: user.id, email: user.email, role: user.role, type: 'project_added', detail });
  notifyAdmin(`Missing project from a channel partner: ${d.title}`, {
    title: 'A channel partner added a missing project',
    body: ['It is hidden from the live map until you approve it in Super admin → Developer projects.'],
    rows: [['Project', d.title], ['Developer', d.developer], ['Location', d.location], ['RERA no.', d.rera_number], ['Added by', user.name || user.email]],
    cta: { label: 'Review it', href: '/dashboard/s-admin' },
  });

  return NextResponse.json({ data: { id, number, review: 'pending' } }, { status: 201, headers: noStore });
}

// Channel partners never delete or edit — that is the super admin's call.
export async function DELETE() {
  return NextResponse.json({ error: { message: 'Only the super admin can delete projects.' } }, { status: 403 });
}
