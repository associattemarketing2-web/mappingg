import { NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Payment plan types already used on any project (A–Z), for the project form's
// "Payment plan type" dropdown: a type the team types once (e.g. 30:70) is then offered on
// every project. The standard ones (CLP, 20:80…) are in the form itself.
export async function GET() {
  try {
    const db = await getDb();
    const seen = new Map<string, string>();
    const add = (t: unknown) => {
      const name = String(t || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      if (name && name !== 'Other' && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
    };
    const rows = await db.collection<{ _id: string; payment_plans?: unknown; payment_plan_types?: unknown }>('project_submissions')
      .find({}, { projection: { payment_plans: 1, payment_plan_types: 1 } }).toArray();
    for (const r of rows) {
      for (const p of Array.isArray(r.payment_plans) ? r.payment_plans : []) add((p as { type?: unknown })?.type);
      for (const t of Array.isArray(r.payment_plan_types) ? r.payment_plan_types : []) add(t); // older saves
    }
    const data = [...seen.values()].sort((a, b) => a.localeCompare(b));
    return NextResponse.json({ data }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (e) {
    console.error('[payment-plan-types]', e);
    return NextResponse.json({ data: [], error: { message: 'Could not load payment plan types' } }, { status: 500 });
  }
}
