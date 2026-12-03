import { NextResponse } from 'next/server';
import { mandateCompanyNames } from '@/lib/developers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Mandate company names in use (A–Z) for the project form's suggestions, so one company
// holding many projects is always spelt the same way.
export async function GET() {
  try {
    return NextResponse.json({ data: await mandateCompanyNames() }, { headers: { 'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=3600' } });
  } catch (e) {
    console.error('[mandate-companies]', e);
    return NextResponse.json({ data: [], error: { message: 'Could not load mandate companies' } }, { status: 500 });
  }
}
