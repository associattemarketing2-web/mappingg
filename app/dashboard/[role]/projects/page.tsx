import { redirect } from 'next/navigation';
import '@/app/dashboard/s-admin/admin.css';
import { getCurrentUser, homePathFor } from '@/lib/auth';
import { getDb } from '@/lib/mongodb';
import { verificationOf } from '@/lib/verification';
import AgentProjects from '@/components/dashboard/AgentProjects';

export const dynamic = 'force-dynamic';

// /dashboard/agent/projects — a channel partner's "missing project" submissions
// (see /api/my/cp-projects). They wait for the super admin before going live.
export default async function CpProjectsPage({ params }: { params: { role: string } }) {
  const session = await getCurrentUser();
  if (!session) redirect('/?signin=1');
  const db = await getDb();
  const doc = await db.collection('users').findOne({ id: session.id });
  if (!doc) redirect('/?signin=1');
  const role = String(doc.role || '');
  if (role !== 'agent' || params.role !== 'agent') redirect(homePathFor(role));
  if (verificationOf(doc) !== 'approved') redirect('/dashboard/agent');
  return <AgentProjects name={String(doc.name || '')} />;
}
