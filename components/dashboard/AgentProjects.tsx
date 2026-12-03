'use client';

import { useEffect, useState } from 'react';
import SignOutButton from './SignOutButton';

// /dashboard/agent/projects — a channel partner tells us about projects missing
// from the live map (POST /api/my/cp-projects). Each one waits for the super
// admin's approval before it goes live; partners can't edit or delete them.

type Review = 'pending' | 'rejected' | 'live';
interface CpProject {
  id: string; number: number | null; title: string; developer: string; location: string;
  status: string; rera_number: string; price: string; configuration: string;
  review: Review; review_note: string; created_at: string;
}

const STATUSES = [
  ['under_construction', 'Under construction'], ['upcoming', 'Upcoming / new launch'],
  ['available', 'Ready to move'], ['sold', 'Sold out'],
] as const;
const EMPTY = { title: '', developer: '', location: '', status: 'under_construction', rera_number: '', configuration: '', price: '', description: '', maps: '' };

/** "18.59, 73.74" or a Google Maps link with @lat,lng / q=lat,lng → coordinates. */
function coordsOf(s: string): { lat: number; lng: number } | null {
  const m = s.match(/(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/);
  if (!m) return null;
  const lat = Number(m[1]), lng = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

function ReviewPill({ review }: { review: Review }) {
  const [cls, icon, label] = review === 'live' ? ['won', 'fa-circle-check', 'Approved · live']
    : review === 'rejected' ? ['lost', 'fa-circle-xmark', 'Not approved'] : ['new', 'fa-hourglass-half', 'Waiting approval'];
  return <span className={`crm-pill ${cls}`}><i className={`fas ${icon}`} /> {label}</span>;
}
const fmtDate = (s: string) => (s ? new Date(s).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

export default function AgentProjects({ name }: { name: string }) {
  const [rows, setRows] = useState<CpProject[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ text: string; err?: boolean } | null>(null);

  async function load() {
    try {
      const r = await fetch('/api/my/cp-projects', { credentials: 'same-origin' });
      const b = await r.json();
      if (!r.ok) throw new Error(b?.error?.message || 'Could not load your projects');
      setRows(Array.isArray(b.data) ? b.data : []);
    } catch (e) { setRows([]); setMsg({ text: e instanceof Error ? e.message : 'Could not load your projects', err: true }); }
  }
  useEffect(() => { load(); }, []);

  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const ok = f.title.trim().length >= 2 && f.location.trim().length >= 2;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!ok || saving) return;
    setSaving(true); setMsg(null);
    const { maps, ...rest } = f;
    try {
      const r = await fetch('/api/my/cp-projects', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...rest, ...(coordsOf(maps) || {}) }),
      });
      const b = await r.json();
      if (!r.ok) throw new Error(b?.error?.message || 'Could not send the project');
      setF(EMPTY); setAdding(false);
      setMsg({ text: 'Project sent — it goes live on the map once the Mappingg team approves it.' });
      load();
    } catch (err) { setMsg({ text: err instanceof Error ? err.message : 'Could not send the project', err: true }); } finally { setSaving(false); }
  }

  const pending = rows?.filter((p) => p.review === 'pending').length ?? 0;
  const live = rows?.filter((p) => p.review === 'live').length ?? 0;

  return (
    <div className="dsh bp">
      <header className="bp-top">
        <a className="bp-brand" href="/" aria-label="Mappingg.com home"><span className="mark" aria-hidden="true" /><b>Mappingg<em>.com</em></b></a>
        <div className="bp-top-actions">
          <a className="bp-btn ghost" href="/dashboard/agent"><i className="fas fa-arrow-left" /> <span className="bp-hide-sm">My profile</span></a>
          <SignOutButton className="bp-btn ghost" />
        </div>
      </header>

      <main className="bp-main">
        <section className="bp-hero">
          <span className="bp-av" aria-hidden="true"><i className="fas fa-map-pin" /></span>
          <div>
            <h1>Add a missing project</h1>
            <p>{name ? `${name} · ` : ''}Know a project that isn&apos;t on the map? Send it here — it goes live once the Mappingg team approves it.</p>
          </div>
        </section>

        {msg && (
          <div className="dsh-notice" role={msg.err ? 'alert' : 'status'} style={msg.err ? { background: '#fdecec', color: '#b42318' } : undefined}>
            <i className={`fas ${msg.err ? 'fa-triangle-exclamation' : 'fa-circle-check'}`} /> <span>{msg.text}</span>
          </div>
        )}

        {adding ? (
          <section className="dsh-card">
            <h2><i className="fas fa-map-pin" /> New project</h2>
            <form className="land-form" onSubmit={submit}>
              <div className="adm-grid2">
                <div className="adm-field"><label>Project name *</label><input value={f.title} onChange={set('title')} maxLength={160} placeholder="e.g. Kolte Patil Life Republic" /></div>
                <div className="adm-field"><label>Developer / builder</label><input value={f.developer} onChange={set('developer')} maxLength={120} placeholder="e.g. Kolte Patil" /></div>
              </div>
              <div className="adm-grid2">
                <div className="adm-field"><label>Location *</label><input value={f.location} onChange={set('location')} maxLength={160} placeholder="e.g. Hinjewadi Phase 3, Pune" /></div>
                <div className="adm-field"><label>Status</label>
                  <select value={f.status} onChange={set('status')}>{STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
                </div>
              </div>
              <div className="adm-grid2">
                <div className="adm-field"><label>RERA no.</label><input value={f.rera_number} onChange={set('rera_number')} maxLength={60} placeholder="e.g. P52100012345" /></div>
                <div className="adm-field"><label>Configuration</label><input value={f.configuration} onChange={set('configuration')} maxLength={120} placeholder="e.g. 2 & 3 BHK" /></div>
              </div>
              <div className="adm-grid2">
                <div className="adm-field"><label>Price</label><input value={f.price} onChange={set('price')} maxLength={80} placeholder="e.g. ₹75 L onwards" /></div>
                <div className="adm-field"><label>Google Maps link</label><input value={f.maps} onChange={set('maps')} maxLength={600} placeholder="Paste the location link or lat, lng" /></div>
              </div>
              <div className="adm-field"><label>Notes</label><textarea value={f.description} onChange={set('description')} maxLength={2000} rows={3} placeholder="Anything that helps the team verify it — site address, launch date, contact…" /></div>
              <div className="adm-actions">
                <button type="submit" className="adm-btn primary sm" disabled={!ok || saving}><i className="fas fa-paper-plane" /> {saving ? 'Sending…' : 'Send for approval'}</button>
                <button type="button" className="adm-btn ghost sm" onClick={() => setAdding(false)}>Cancel</button>
              </div>
            </form>
          </section>
        ) : (
          <section className="dsh-card">
            <div className="land-head">
              <h2><i className="fas fa-map-pin" /> Projects you sent {rows?.length ? <span className="dsh-count">{rows.length}</span> : null}</h2>
              <button type="button" className="adm-btn primary sm" onClick={() => { setMsg(null); setAdding(true); }}><i className="fas fa-plus" /> Add project</button>
            </div>
            {!!rows?.length && <p className="crm-meta" style={{ margin: '0 0 12px' }}>{live} live · {pending} waiting approval</p>}
            {rows === null ? <p className="dsh-empty">Loading…</p>
              : !rows.length ? <p className="dsh-empty">No projects sent yet. Tap “Add project” to tell us about one that&apos;s missing from the map.</p>
                : (
                  <ul className="land-list">
                    {rows.map((p) => (
                      <li key={p.id} className={`land-item s-${p.review === 'live' ? 'approved' : p.review}`}>
                        <div className="land-sum">
                          <span className="land-t"><b>{p.title}</b><small>{[p.developer, p.location].filter(Boolean).join(' · ')} · sent {fmtDate(p.created_at)}</small></span>
                          <ReviewPill review={p.review} />
                        </div>
                        {p.review === 'rejected' && p.review_note && <p className="land-reject"><i className="fas fa-circle-info" /> {p.review_note}</p>}
                      </li>
                    ))}
                  </ul>
                )}
          </section>
        )}
      </main>
    </div>
  );
}
