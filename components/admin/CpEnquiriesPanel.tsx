'use client';

import { useEffect, useMemo, useState } from 'react';

// Super admin → Map & Projects → Channel partners: every project a channel partner
// opened with "Know more" on the live map (app/api/admin/cp-enquiries). These are kept
// out of Leads — a partner looking at a project is not a sales lead.

interface Row {
  id: string;
  partner: { id: string; name: string; email: string; mobile: string; agency: string };
  project: { id: string; title: string; number: number | null; location: string; developer: string } | null;
  clicks: number; first_at: string | null; last_at: string | null;
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '—');

export default function CpEnquiriesPanel({ flash }: { flash: (m: string, e?: boolean) => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [q, setQ] = useState('');

  useEffect(() => {
    (async () => {
      try {
        const r = await fetch('/api/admin/cp-enquiries', { credentials: 'same-origin', cache: 'no-store' });
        const b = await r.json();
        if (!r.ok) throw new Error(b?.error?.message || 'Could not load channel partner activity');
        setRows(Array.isArray(b.data) ? b.data : []);
      } catch (e) {
        setRows([]);
        flash((e as Error).message, true);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!rows || !t) return rows || [];
    return rows.filter((r) => [r.partner.name, r.partner.email, r.partner.mobile, r.partner.agency, r.project?.title, r.project?.location, r.project?.developer, r.project?.number]
      .some((v) => String(v ?? '').toLowerCase().includes(t)));
  }, [rows, q]);
  const partners = useMemo(() => new Set((rows || []).map((r) => r.partner.id || r.partner.email)).size, [rows]);

  return (
    <div className="adm-panel">
      <div className="land-tools">
        <input className="crm-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search partner, agency, number or project…" aria-label="Search channel partner activity" />
        {rows && <small className="muted">{rows.length} project{rows.length === 1 ? '' : 's'} opened by {partners} partner{partners === 1 ? '' : 's'}</small>}
      </div>
      {rows === null ? (
        <div className="adm-empty"><i className="fas fa-spinner fa-spin" /><p>Loading…</p></div>
      ) : !shown.length ? (
        <div className="adm-empty"><i className="fas fa-user-tie" /><p>{rows.length ? 'Nothing matches your search.' : 'No channel partner has opened a project with "Know more" yet.'}</p></div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table className="adm-table">
            <thead><tr><th>Channel partner</th><th>Project</th><th>Times</th><th>Last opened</th><th>First opened</th></tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id}>
                  <td>
                    <b>{r.partner.name || r.partner.email || 'Partner'}</b>
                    <div className="muted" style={{ fontSize: 12.5 }}>{[r.partner.agency, r.partner.mobile, r.partner.email].filter(Boolean).join(' · ')}</div>
                  </td>
                  <td>
                    {r.project ? <>
                      <b>{r.project.number != null ? `#${r.project.number} ` : ''}{r.project.title}</b>
                      <div className="muted" style={{ fontSize: 12.5 }}>{[r.project.developer, r.project.location].filter(Boolean).join(' · ')}</div>
                    </> : <span className="muted">Project removed</span>}
                  </td>
                  {/* The labels show only on phones, where the table stacks and loses its header. */}
                  <td><span className="cpe-lbl">Opened </span>{r.clicks}<span className="cpe-lbl"> {r.clicks === 1 ? 'time' : 'times'}</span></td>
                  <td><span className="cpe-lbl">Last opened: </span>{when(r.last_at)}</td>
                  <td><span className="cpe-lbl">First opened: </span>{when(r.first_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
