import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { NextRequest } from 'next/server';
import { startTestDb } from './helpers/api-db';

// A developer's edit to a LIVE project waits for the super admin (lib/pin-staging):
// the public map keeps the approved version; approve publishes the edit, reject drops it.
// Projects not live yet are still edited directly (and stay hidden until approved).

const require = createRequire(import.meta.url);
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= require('node:async_hooks').AsyncLocalStorage;
const { requestAsyncStorage } = require('next/dist/client/components/request-async-storage.external.js');
const { RequestCookies } = require('next/dist/compiled/@edge-runtime/cookies');

let auth: typeof import('../lib/auth');
let engine: typeof import('../lib/db-engine');
type U = { id: string; email: string; role: string };
const OWNER = { id: 'se-owner', email: 'owner@staged.example.test', role: 'admin' };
const DEV = { id: 'se-dev', email: 'dev@staged.example.test', role: 'developer' };

async function call(handler: (req: NextRequest) => Promise<Response>, url: string, init: { method?: string; body?: unknown; user?: U | null } = {}) {
  const headers = new Headers({ 'x-forwarded-for': '10.9.9.8' });
  if (init.user) headers.set('cookie', `${auth.SESSION_COOKIE}=${await auth.createSessionToken(init.user)}`);
  if (init.body !== undefined) headers.set('content-type', 'application/json');
  const req = new NextRequest(`http://localhost${url}`, { method: init.method || 'GET', headers, body: init.body !== undefined ? JSON.stringify(init.body) : undefined });
  const store = { headers, cookies: new RequestCookies(headers), mutableCookies: new RequestCookies(headers), draftMode: { isEnabled: false } };
  const res: Response = await requestAsyncStorage.run(store, () => handler(req));
  const text = await res.text();
  let body: any = null;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body };
}

/** What a visitor's live map gets for one pin. */
async function publicPin(id: string) {
  const r = await engine.runDbOp({ table: 'pins', action: 'select', filters: [{ op: 'eq', col: 'id', val: id }] }, false);
  return (r.data as any[])[0];
}

before(async () => {
  const { pg, insert } = await startTestDb();
  await pg.exec(`CREATE TABLE IF NOT EXISTS "account_activity" (id text PRIMARY KEY, doc jsonb NOT NULL DEFAULT '{}'::jsonb)`);
  await pg.exec(`CREATE TABLE IF NOT EXISTS "pins_history" (id text PRIMARY KEY, doc jsonb NOT NULL DEFAULT '{}'::jsonb)`);
  const t0 = '2026-11-01T00:00:00.000Z';
  await insert('pins', [
    { id: 's1', number: 9101, title: 'Staged Heights', price: '₹ 1 Cr', location: 'Baner, Pune', owner_user_id: DEV.id, hidden: false, pending_review: false, rejected: false, created_at: t0, updated_at: t0 },
    { id: 's2', number: 9102, title: 'Staged Park', price: '₹ 2 Cr', location: 'Wakad, Pune', owner_user_id: DEV.id, hidden: false, pending_review: false, rejected: false, created_at: t0, updated_at: t0 },
    { id: 's3', number: 9103, title: 'Not Yet Live', price: '₹ 3 Cr', location: 'Hinjewadi, Pune', owner_user_id: DEV.id, hidden: true, pending_review: true, rejected: false, created_at: t0, updated_at: t0 },
  ]);
  await insert('users', [OWNER, DEV].map((u) => ({ ...u, name: `Test ${u.role}`, verification: 'approved', access: 'editor', permissions: [] })));
  auth = await import('../lib/auth');
  engine = await import('../lib/db-engine');
});

test('editing a live project keeps the approved version on the map; approve publishes the edit', async () => {
  const MY = await import('../app/api/my/projects/route');
  const SUB = await import('../app/api/admin/submissions/route');

  const edit = await call(MY.PATCH as never, '/api/my/projects', { method: 'PATCH', user: DEV, body: { id: 's1', title: 'Staged Heights Phase 2', price: '₹ 1.2 Cr' } });
  assert.equal(edit.status, 200);
  assert.equal(edit.body.data.live, true);

  // Visitors still see the approved version, and never the staged edit.
  const live = await publicPin('s1');
  assert.equal(live.title, 'Staged Heights');
  assert.equal(live.price, '₹ 1 Cr');
  assert.equal(live.hidden, false);
  assert.equal(live.pending_changes?.title, 'Staged Heights Phase 2'); // engine row; app/api/db strips it for visitors

  // The developer sees their edit, waiting for approval.
  const mine = (await call(MY.GET as never, '/api/my/projects', { user: DEV })).body.data.find((p: any) => p.id === 's1');
  assert.equal(mine.title, 'Staged Heights Phase 2');
  assert.equal(mine.review, 'pending');
  assert.equal(mine.live_while_review, true);

  // The super admin sees it waiting, with what changed.
  const list = (await call(SUB.GET as never, '/api/admin/submissions', { user: OWNER })).body.data.find((p: any) => p.id === 's1');
  assert.equal(list.state, 'pending');
  assert.equal(list.live_while_review, true);
  const detail = (await call(SUB.GET as never, '/api/admin/submissions?id=s1', { user: OWNER })).body.data;
  assert.deepEqual(detail.changes.map((c: any) => [c.label, c.before, c.after]), [['Project name', 'Staged Heights', 'Staged Heights Phase 2'], ['Starting price', '₹ 1 Cr', '₹ 1.2 Cr']]);

  const ok = await call(SUB.POST as never, '/api/admin/submissions', { method: 'POST', user: OWNER, body: { id: 's1', action: 'approve' } });
  assert.equal(ok.status, 200);
  const after = await publicPin('s1');
  assert.equal(after.title, 'Staged Heights Phase 2');
  assert.equal(after.price, '₹ 1.2 Cr');
  assert.equal(after.hidden, false);
  assert.equal(after.pending_changes ?? null, null);
});

test('rejecting a staged edit drops it and keeps the live version', async () => {
  const SUB = await import('../app/api/admin/submissions/route');
  // Through the developer's Map Editor (generic table API, developer-scoped).
  const r = await engine.runDbOp({ table: 'pins', action: 'update', filters: [{ op: 'eq', col: 'id', val: 's2' }], values: { title: 'Wrong Name' } }, false, { developerId: DEV.id });
  assert.equal(r.status, 200);
  assert.equal((await publicPin('s2')).title, 'Staged Park');
  // Their own (scoped) read shows the edit, marked as waiting.
  const own = await engine.runDbOp({ table: 'pins', action: 'select', filters: [{ op: 'eq', col: 'id', val: 's2' }] }, false, { developerId: DEV.id });
  assert.equal((own.data as any[])[0].title, 'Wrong Name');
  assert.equal((own.data as any[])[0].pending_review, true);

  const no = await call(SUB.POST as never, '/api/admin/submissions', { method: 'POST', user: OWNER, body: { id: 's2', action: 'reject', reason: 'Name does not match RERA' } });
  assert.equal(no.status, 200);
  const after = await publicPin('s2');
  assert.equal(after.title, 'Staged Park');
  assert.equal(after.hidden, false);
  assert.equal(after.rejected, false);
  assert.equal(after.pending_changes ?? null, null);
  assert.equal(after.review_note, 'Name does not match RERA');
});

test('a project that is not live yet is edited directly and stays hidden', async () => {
  const MY = await import('../app/api/my/projects/route');
  const edit = await call(MY.PATCH as never, '/api/my/projects', { method: 'PATCH', user: DEV, body: { id: 's3', title: 'Not Yet Live Tower' } });
  assert.equal(edit.status, 200);
  assert.notEqual(edit.body.data.live, true);
  const own = await engine.runDbOp({ table: 'pins', action: 'select', filters: [{ op: 'eq', col: 'id', val: 's3' }] }, true);
  const p = (own.data as any[])[0];
  assert.equal(p.title, 'Not Yet Live Tower');
  assert.equal(p.hidden, true);
  assert.equal(p.pending_review, true);
  assert.equal(p.pending_changes ?? null, null);
});
