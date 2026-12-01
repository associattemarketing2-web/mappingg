'use client';

import { useEffect, useMemo, useState } from 'react';
import { PageHead, StatCard } from './PageHead';

// Admin → CRM & Leads → Event registrations. Everyone who registered on the
// Mappingg Events landing site (the separate `mappinggevent` site, which posts
// to /api/event-registration). List with search, attendee-type filter and CSV
// export, plus add / edit / delete (delete is super-admin only).

type Flash = (m: string, e?: boolean) => void;
interface Row {
  id: string; name: string; email: string; phone: string; attendee_type: string; city?: string; event: string;
  status: string; notes?: string; created_at: string; consent?: { call?: boolean; whatsapp?: boolean };
  notified?: { email?: boolean; admin_email?: boolean; whatsapp?: boolean; whatsapp_error?: string };
}

const TYPES: [string, 'violet' | 'blue' | 'teal' | 'amber' | 'rose'][] = [
  ['Home buyer', 'blue'], ['Investor', 'teal'], ['Developer', 'violet'], ['Channel partner', 'amber'], ['Other', 'rose'],
];
// Which confirmations went out (saved by app/api/event-registration). Older rows have none.
function Sent({ n }: { n?: Row['notified'] }) {
  if (!n) return <span className="muted">—</span>;
  const tick = (ok: boolean | undefined, icon: string, label: string, why?: string) => (
    <i className={`fas ${icon}`} title={`${label}: ${ok ? 'sent' : `not sent${why ? ` (${why})` : ''}`}`}
      style={{ color: ok ? '#15803d' : '#b91c1c', marginRight: 8 }} />
  );
  return <span style={{ whiteSpace: 'nowrap' }}>
    {tick(n.email, 'fa-envelope', 'Email to attendee')}
    {tick(n.whatsapp, 'fa-comment-dots', 'WhatsApp to attendee', n.whatsapp_error)}
    {tick(n.admin_email, 'fa-inbox', 'Email to team')}
  </span>;
}

const STATUSES: [string, string][] = [
  ['new', 'New'], ['contacted', 'Contacted'], ['not_answered', 'Not answered'], ['call_back', 'Call back'],
  ['site_visit', 'Site visit'], ['negotiation', 'Negotiation'], ['won', 'Booked'], ['lost', 'Lost'], ['spam', 'Spam'],
];
const DEFAULT_EVENT = 'Mappingg App Launch — Pune';

async function api(method: string, body?: unknown, id?: string) {
  const r = await fetch(`/api/admin/event-registrations${id ? `?id=${encodeURIComponent(id)}` : ''}`, {
    method, credentials: 'same-origin', cache: 'no-store',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(b?.error?.message || `Request failed (${r.status})`);
  return b.data;
}

type Form = { id?: string; name: string; email: string; phone: string; attendee_type: string; city: string; event: string; status: string; notes: string; consent_call: boolean; consent_whatsapp: boolean };
const blank = (): Form => ({ name: '', email: '', phone: '', attendee_type: 'Home buyer', city: '', event: DEFAULT_EVENT, status: 'new', notes: '', consent_call: false, consent_whatsapp: false });

function EditModal({ initial, flash, onClose, onSaved }: { initial: Form; flash: Flash; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Form>(initial);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((p) => ({ ...p, [k]: v }));
  async function save() {
    setBusy(true);
    try {
      await api(f.id ? 'PATCH' : 'POST', f);
      flash(f.id ? 'Registration updated' : 'Registration added');
      onSaved(); onClose();
    } catch (e) { flash(e instanceof Error ? e.message : 'Failed', true); } finally { setBusy(false); }
  }
  return (
    <div className="bl-modal" role="dialog" aria-modal="true" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="bl-modal-box" style={{ maxWidth: 640 }}>
        <div className="adm-panel-head"><h3>{f.id ? `Edit — ${initial.name}` : 'Add a registration'}</h3><button className="adm-btn ghost sm" onClick={onClose}><i className="fas fa-xmark" /></button></div>
        <div className="adm-grid2">
          <div className="adm-field"><label>Full name *</label><input value={f.name} onChange={(e) => set('name', e.target.value)} /></div>
          <div className="adm-field"><label>Email *</label><input type="email" value={f.email} onChange={(e) => set('email', e.target.value)} /></div>
          <div className="adm-field"><label>Mobile *</label><input value={f.phone} onChange={(e) => set('phone', e.target.value)} placeholder="+91 98765 43210" /></div>
          <div className="adm-field"><label>Attendee type *</label>
            <select value={f.attendee_type} onChange={(e) => set('attendee_type', e.target.value)}>
              {TYPES.map(([t]) => <option key={t} value={t}>{t}</option>)}
            </select></div>
          <div className="adm-field"><label>City</label><input value={f.city} onChange={(e) => set('city', e.target.value)} /></div>
          <div className="adm-field"><label>Status</label>
            <select value={f.status} onChange={(e) => set('status', e.target.value)}>
              {STATUSES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select></div>
        </div>
        <div className="adm-field"><label>Event</label><input value={f.event} onChange={(e) => set('event', e.target.value)} /></div>
        <div className="adm-field"><label>Notes</label><textarea rows={3} value={f.notes} onChange={(e) => set('notes', e.target.value)} /></div>
        {!f.id && (
          <div className="adm-field">
            <label>Opt-ins <small>(tick only if the person agreed)</small></label>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 400 }}><input type="checkbox" checked={f.consent_call} onChange={(e) => set('consent_call', e.target.checked)} /> Calls about matching projects</label>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 400 }}><input type="checkbox" checked={f.consent_whatsapp} onChange={(e) => set('consent_whatsapp', e.target.checked)} /> WhatsApp / SMS about matching projects</label>
          </div>
        )}
        <p className="adm-note"><i className="fas fa-circle-info" /><span>{f.id ? 'Opt-ins are kept as the person gave them and cannot be changed here.' : 'Adding by hand does not send the confirmation email or WhatsApp.'}</span></p>
        <div className="adm-actions" style={{ marginTop: 12 }}>
          <button className="adm-btn primary" disabled={busy} onClick={save}><i className="fas fa-floppy-disk" /> {busy ? 'Saving…' : 'Save'}</button>
          <button className="adm-btn ghost" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

const fmt = (d: string) => (d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

export default function EventRegistrationsPanel({ flash, onOpenLeads }: { flash: Flash; onOpenLeads: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [canDelete, setCanDelete] = useState(false);
  const [editing, setEditing] = useState<Form | null>(null);

  const load = () => {
    setErr('');
    fetch('/api/admin/event-registrations', { credentials: 'same-origin', cache: 'no-store' })
      .then(async (r) => {
        const b = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(b?.error?.message || `Could not load (${r.status})`);
        setRows(b.data || []);
        setCanDelete(!!b.can_delete);
      })
      .catch((e) => setErr(e.message));
  };

  const edit = (r: Row) => setEditing({
    id: r.id, name: r.name, email: r.email, phone: r.phone, attendee_type: r.attendee_type, city: r.city || '',
    event: r.event, status: r.status || 'new', notes: r.notes || '', consent_call: !!r.consent?.call, consent_whatsapp: !!r.consent?.whatsapp,
  });
  async function remove(r: Row) {
    if (!confirm(`Delete the registration of ${r.name} (${r.email})? This cannot be undone.`)) return;
    try { await api('DELETE', undefined, r.id); flash('Registration deleted'); setRows((p) => (p || []).filter((x) => x.id !== r.id)); }
    catch (e) { flash(e instanceof Error ? e.message : 'Failed', true); }
  }
  useEffect(load, []);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (rows || []).filter((r) => (!type || r.attendee_type === type)
      && (!s || [r.name, r.email, r.phone, r.city, r.event].some((v) => String(v || '').toLowerCase().includes(s))));
  }, [rows, q, type]);

  const today = new Date().toDateString();
  const todayN = (rows || []).filter((r) => new Date(r.created_at).toDateString() === today).length;

  function exportCsv() {
    if (!shown.length) return flash('Nothing to export', true);
    const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const head = ['Registered at', 'Name', 'Email', 'Mobile', 'Attendee type', 'City', 'Event', 'Status', 'Call opt-in', 'WhatsApp opt-in', 'Email sent', 'WhatsApp sent', 'Team email sent'];
    const lines = shown.map((r) => [fmt(r.created_at), r.name, r.email, r.phone, r.attendee_type, r.city, r.event, r.status, r.consent?.call ? 'Yes' : 'No', r.consent?.whatsapp ? 'Yes' : 'No', ...(['email', 'whatsapp', 'admin_email'] as const).map((k) => (!r.notified ? '' : r.notified[k] ? 'Yes' : 'No'))].map(cell).join(','));
    const blob = new Blob([[head.map(cell).join(','), ...lines].join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `event-registrations-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <div>
      <PageHead icon="fa-champagne-glasses" title="Event registrations" sub="Sign-ups from the Mappingg Events / app launch landing page">
        <button className="adm-btn ghost" onClick={load}><i className="fas fa-rotate" /> Refresh</button>
        <button className="adm-btn ghost" onClick={onOpenLeads}><i className="fas fa-address-book" /> Open in CRM</button>
        <button className="adm-btn" onClick={exportCsv}><i className="fas fa-file-csv" /> Export CSV</button>
        <button className="adm-btn primary" onClick={() => setEditing(blank())}><i className="fas fa-plus" /> Add registration</button>
      </PageHead>
      {editing && <EditModal initial={editing} flash={flash} onClose={() => setEditing(null)} onSaved={load} />}

      {err && <div className="adm-panel" style={{ color: '#a9532d' }}><i className="fas fa-triangle-exclamation" /> {err}</div>}
      {!rows && !err && <div className="adm-panel"><i className="fas fa-spinner fa-spin" /> Loading…</div>}

      {rows && (
        <>
          <div className="sc-row four">
            <StatCard icon="fa-ticket" tone="violet" value={rows.length} label="Total registrations" on={!type} onClick={() => setType('')} />
            <StatCard icon="fa-calendar-day" tone="green" value={todayN} label="Registered today" />
            {TYPES.slice(0, 2).map(([t, tone]) => (
              <StatCard key={t} icon="fa-user" tone={tone} value={rows.filter((r) => r.attendee_type === t).length} label={t} on={type === t} onClick={() => setType(type === t ? '' : t)} />
            ))}
          </div>

          <div className="adm-panel">
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
              <input className="crm-search" style={{ flex: '1 1 240px' }} placeholder="Search name, email, mobile, city…" value={q} onChange={(e) => setQ(e.target.value)} />
              <select className="ov-select" value={type} onChange={(e) => setType(e.target.value)}>
                <option value="">All attendee types</option>
                {TYPES.map(([t]) => <option key={t} value={t}>{t} ({rows.filter((r) => r.attendee_type === t).length})</option>)}
              </select>
            </div>
            {shown.length ? (
              <div style={{ overflowX: 'auto' }}>
                <table className="adm-table">
                  <thead><tr><th>#</th><th>Name</th><th>Email</th><th>Mobile</th><th>Attendee type</th><th>City</th><th>Event</th><th>Status</th><th>Sent</th><th>Registered</th><th>Actions</th></tr></thead>
                  <tbody>{shown.map((r, i) => (
                    <tr key={r.id}>
                      <td className="muted">{shown.length - i}</td>
                      <td><b>{r.name}</b></td>
                      <td><a href={`mailto:${r.email}`}>{r.email}</a></td>
                      <td><a href={`tel:${r.phone.replace(/\s/g, '')}`}>{r.phone}</a></td>
                      <td><span className="adm-badge">{r.attendee_type}</span></td>
                      <td>{r.city || <span className="muted">—</span>}</td>
                      <td>{r.event}</td>
                      <td><span className="adm-badge">{r.status === 'won' ? 'Booked' : r.status.replace(/_/g, ' ')}</span></td>
                      <td><Sent n={r.notified} /></td>
                      <td className="muted">{fmt(r.created_at)}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button className="adm-btn ghost sm" title="Edit" onClick={() => edit(r)}><i className="fas fa-pen" /></button>
                        {canDelete && <button className="adm-btn ghost sm" title="Delete" style={{ color: '#b91c1c', marginLeft: 6 }} onClick={() => remove(r)}><i className="fas fa-trash" /></button>}
                      </td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            ) : <div className="adm-empty"><i className="fas fa-ticket" /><p>{rows.length ? 'No registrations match.' : 'No event registrations yet.'}</p></div>}
          </div>
        </>
      )}
    </div>
  );
}
