import { createHash, randomUUID } from 'node:crypto';
import { query } from './pg';
import { getDb, usingMongo } from './mongodb';
import { runDbOp } from './db-engine';
import { MEDIA_DIGEST_PREFIX, mediaUrl } from './pin-media';
import { slugForProject } from './seo/entities';
import { companyKey, displayName } from './developer-name';

// The developer directory: one record per real-estate developer (builder brand)
// with ONE logo. The map editor's "Developer" box suggests names from here, and
// picking one puts that logo on the pin automatically — so a developer's logo is
// uploaded once instead of on every project. Super admin → Developers manages it.
//
// The first time it is read it fills itself from the pins already on the map:
// one entry per developer name, using the logo most of their pins already use.
// Logos are stored like pin logos (base64 data: URL in the doc) and served as
// cacheable images by /api/media/developers/<id>?f=logo (see MEDIA_FIELDS).

export interface Developer {
  id: string;
  name: string;
  /** base64 data: URL (or an http URL) — never sent to the browser as-is, see toClient(). */
  logo?: string | null;
  /** Other names of the same developer — the legal / project-company names used on RERA
   *  ("SOBHA LIMITED", "Provident White Oaks LLP") — that get this logo too. */
  aliases?: string[];
  created_at: string;
  updated_at: string;
}
export interface DeveloperRow {
  id: string; name: string; logo: string | null; projects: number; logoInUse: number; updated_at: string;
  /** Every map project of this developer, for the card and the project list. */
  list: ProjectInfo[];
}
/** A map project's key facts, as shown in the Developers section. */
export interface ProjectInfo {
  id: string; title: string; number: number | null; hasLogo: boolean;
  location: string; status: string; type: string; configuration: string; price: string; possession: string; hidden: boolean;
  /** The project's current picture (small), or null. */
  image: string | null;
}
type PinFacts = { id: string; developer?: string; image?: string; title?: string; number?: number; location?: string; status?: string; type?: string; configuration?: string; price?: string; possession_timeline?: string; hidden?: boolean };
const PIN_FACTS = { id: 1, developer: 1, image: 1, title: 1, number: 1, location: 1, status: 1, type: 1, configuration: 1, price: 1, possession_timeline: 1, hidden: 1 };
const imageOf = (p: PinFacts, width: number) => (!p.image ? null : p.image.startsWith('data:') ? mediaUrl('pins', p.id, 'image', p.image, width) : p.image);
const factsOf = (p: PinFacts) => ({
  title: p.title || 'Untitled project', number: p.number ?? null, location: p.location || '', status: p.status || '', type: p.type || '',
  configuration: p.configuration || '', price: p.price || '', possession: p.possession_timeline || '', hidden: p.hidden === true,
});

/** "Lodha Group " / "LODHA-group" → "lodha group" — how names are matched. */
export const normDev = (s: unknown) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

let ready: Promise<void> | null = null;
function ensureTable(): Promise<void> {
  if (usingMongo()) return Promise.resolve();
  ready ??= query(`
    CREATE TABLE IF NOT EXISTS "developers" (id text PRIMARY KEY, doc jsonb NOT NULL DEFAULT '{}'::jsonb);
  `).then(() => undefined).catch((e) => { ready = null; throw e; });
  return ready;
}

const coll = async () => (await getDb()).collection<Developer & { _id: string }>('developers');
const pinsColl = async () => (await getDb()).collection<{ _id: string; id: string; developer?: string; image?: string }>('pins');

// Inline images are compared by md5 fingerprint: Postgres hands back
// MEDIA_DIGEST_PREFIX + md5 instead of the base64 (megabytes across all pins).
const md5 = (s: string) => createHash('md5').update(s).digest('hex');
const fingerprint = (img: unknown) => (typeof img !== 'string' || !img ? '' : img.startsWith(MEDIA_DIGEST_PREFIX) ? img.slice(MEDIA_DIGEST_PREFIX.length) : img.startsWith('data:') ? md5(img) : img);
type PinSummary = Awaited<ReturnType<typeof pinSummaries>>[number];
/** Every pin's id, developer and image fingerprint — no image data. */
const pinSummaries = async () => (await (await pinsColl()).find({}, { projection: PIN_FACTS, mediaDigest: { fields: ['image'] } } as never).toArray() as unknown as PinFacts[])
  .map((p) => ({ id: p.id, developer: p.developer, logo: fingerprint(p.image), image: imageOf(p, 120), ...factsOf(p) }));

let seeding: Promise<void> | null = null;
/** Adds a directory entry for every developer on the map that doesn't have one yet. */
export function syncFromPins(): Promise<void> {
  seeding ??= (async () => {
    await ensureTable();
    const c = await coll();
    // A name already in the list, as one of its other names (kept when duplicates are
    // merged), or as the same company written another way is not added again.
    const known = await c.find({}, { projection: { name: 1, aliases: 1 } }).toArray();
    const have = new Set(known.flatMap((d) => [d.name, ...(d.aliases || [])].map(normDev)));
    const sameCo = new Set(known.flatMap((d) => [d.name, ...(d.aliases || [])].map(companyKey)).filter(Boolean));
    // Per developer: the spelling used most, and the logo (by fingerprint) used most, with a pin that has it.
    const groups = new Map<string, { names: Map<string, number>; logos: Map<string, { n: number; pin: string }> }>();
    for (const p of await pinSummaries()) {
      const key = normDev(p.developer);
      if (!key || have.has(key) || sameCo.has(companyKey(p.developer))) continue;
      const g = groups.get(key) || { names: new Map(), logos: new Map() };
      const name = String(p.developer).trim();
      g.names.set(name, (g.names.get(name) || 0) + 1);
      if (p.logo) { const l = g.logos.get(p.logo); if (l) l.n++; else g.logos.set(p.logo, { n: 1, pin: p.id }); }
      groups.set(key, g);
    }
    if (!groups.size) return;
    const picks = [...groups.values()].map((g) => ({
      name: [...g.names.entries()].sort((a, b) => b[1] - a[1])[0][0],
      pin: [...g.logos.values()].sort((a, b) => b.n - a.n)[0]?.pin,
    }));
    // Only now load actual image data — one picture per developer.
    const want = picks.map((x) => x.pin).filter(Boolean) as string[];
    const images = new Map((want.length ? await (await pinsColl()).find({ id: { $in: want } }, { projection: { id: 1, image: 1 } }).toArray() : []).map((p) => [p.id, p.image || null]));
    const now = new Date().toISOString();
    await c.insertMany(picks.map((x) => {
      const id = randomUUID();
      return { _id: id, id, name: x.name, logo: (x.pin && images.get(x.pin)) || null, created_at: now, updated_at: now };
    }));
  })().finally(() => { seeding = null; logoIdx = null; });
  return seeding;
}

/** All developers, with inline logos as fingerprints (enough to build their media URLs). */
const devDocs = async () => (await coll()).find({}, { mediaDigest: { fields: ['logo'] } } as never).toArray();

/** Media URL for a stored logo (or the URL itself if it is already a link). */
function logoUrl(d: Developer, width?: number): string | null {
  if (!d.logo) return null;
  if (!d.logo.startsWith('data:')) return d.logo; // a plain link (the digest prefix starts with data: too)
  return mediaUrl('developers', d.id, 'logo', d.logo, width);
}

/** Every developer with its logo URL and how many map projects use the name (and this logo). */
export async function listDevelopers(): Promise<DeveloperRow[]> {
  await syncFromPins();
  const [devs, pins] = await Promise.all([devDocs(), pinSummaries()]);
  const projects = new Map<string, number>();
  const sameLogo = new Map<string, number>();
  const lists = new Map<string, DeveloperRow['list']>();
  const logoOf = new Map(devs.map((d) => [normDev(d.name), fingerprint(d.logo)]));
  for (const p of pins) {
    const k = normDev(p.developer);
    if (!k) continue;
    projects.set(k, (projects.get(k) || 0) + 1);
    const hasLogo = !!p.logo && p.logo === logoOf.get(k);
    if (hasLogo) sameLogo.set(k, (sameLogo.get(k) || 0) + 1);
    lists.set(k, [...(lists.get(k) || []), {
      id: p.id, hasLogo, title: p.title, number: p.number, location: p.location, status: p.status, type: p.type,
      configuration: p.configuration, price: p.price, possession: p.possession, hidden: p.hidden, image: p.image,
    }]);
  }
  return devs
    .map((d) => ({
      id: d.id, name: d.name, logo: logoUrl(d), projects: projects.get(normDev(d.name)) || 0, logoInUse: sameLogo.get(normDev(d.name)) || 0, updated_at: d.updated_at,
      list: (lists.get(normDev(d.name)) || []).sort((a, b) => (a.number ?? 1e9) - (b.number ?? 1e9) || a.title.localeCompare(b.title)),
    }))
    .sort((a, b) => b.projects - a.projects || a.name.localeCompare(b.name));
}

const aliasKeys = (d: { aliases?: string[] }) => (d.aliases || []).map(normDev).filter(Boolean);

/** Logo URL per developer name and alias (normDev keys), for lists that only show the logo. */
export async function logosByName(): Promise<Map<string, string>> {
  await syncFromPins();
  const devs = await devDocs();
  const out = new Map<string, string>();
  for (const d of devs) { const u = logoUrl(d); if (u && normDev(d.name)) out.set(normDev(d.name), u); }
  for (const d of devs) { const u = logoUrl(d); if (u) for (const a of aliasKeys(d)) if (!out.has(a)) out.set(a, u); }
  return out;
}

/** Small list for the map editor's suggestions: name + logo thumbnail URL. */
export async function directory(): Promise<{ id: string; name: string; logo: string | null }[]> {
  await syncFromPins();
  return (await devDocs())
    .map((d) => ({ id: d.id, name: d.name, logo: logoUrl(d) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Every mandate company name in use — on projects (intake form) or on map pins — one
 *  spelling each, A–Z. The project form suggests these, so one company holding many
 *  projects is always named the same way. */
export async function mandateCompanyNames(): Promise<string[]> {
  const db = await getDb();
  const names = new Map<string, string>();
  const add = (raw: unknown) => {
    const name = cleanMandate(raw);
    if (name && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
  };
  const only = { projection: { mandate_company: 1 } };
  for (const t of ['project_submissions', 'pins']) {
    for (const d of await db.collection<{ _id: string; mandate_company?: string }>(t).find({}, only).toArray()) add(d.mandate_company);
  }
  return [...names.values()].sort((a, b) => a.localeCompare(b));
}

/** A logo cropped to its artwork (trim=1) so every logo fills its card the same way.
 *  Works for logos stored here and for partner uploads; outside links are used as they are. */
function cardLogo(url: string | null): string | null {
  if (!url) return url;
  if (url.startsWith('/api/media/')) return `${url}&trim=1`;
  if (url.startsWith('/api/partners/storage?')) return `${url}&w=400&trim=1`;
  return url;
}

/** Developers that have a logo, for the home page's "Trusted by developers" row
 *  (small thumbnails) — those with the most projects live on the map first. */
export async function trustedLogos(limit = 40): Promise<{ name: string; logo: string }[]> {
  await syncFromPins();
  const [devs, pins] = await Promise.all([devDocs(), pinSummaries()]);
  const live = new Map<string, number>();
  for (const p of pins) if (!p.hidden) live.set(normDev(p.developer), (live.get(normDev(p.developer)) || 0) + 1);
  return devs
    .map((d) => ({ name: d.name, logo: cardLogo(logoUrl(d, 400)), projects: live.get(normDev(d.name)) || 0 }))
    .filter((d): d is { name: string; logo: string; projects: number } => !!d.logo && !!d.name)
    .sort((a, b) => b.projects - a.projects || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map(({ name, logo }) => ({ name, logo }));
}

export class DeveloperError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const cleanName = (s: unknown) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 120);
/** A mandate company name: one line, up to 160 characters. */
const cleanMandate = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
const isLogo = (s: unknown): s is string => typeof s === 'string' && /^data:image\/(png|jpe?g|webp|gif|svg\+xml);base64,/.test(s) && s.length < 3_000_000;

async function assertUniqueName(name: string, exceptId?: string) {
  const all = await (await coll()).find({}, { projection: { id: 1, name: 1 } }).toArray();
  const clash = all.find((d) => d.id !== exceptId && normDev(d.name) === normDev(name));
  if (clash) throw new DeveloperError(`“${clash.name}” is already in the list`, 409);
}

// ---------------------------------------------------------------- auto logo
// Whenever a pin is saved with a developer name (Map Editor, Projects Intake,
// developer dashboard), the developer's logo from this directory goes on the
// pin automatically — so typing the name is enough.

let logoIdx: { at: number; byName: Map<string, { logo: string; fp: string }>; fps: Set<string> } | null = null;
async function logoIndex() {
  if (logoIdx && Date.now() - logoIdx.at < 60_000) return logoIdx;
  await ensureTable();
  const devs = await (await coll()).find({}, { projection: { name: 1, logo: 1, aliases: 1 } }).toArray();
  const byName = new Map<string, { logo: string; fp: string }>();
  // Names first, then aliases, so an alias never hides another developer's own entry.
  for (const d of devs) if (d.logo && normDev(d.name)) byName.set(normDev(d.name), { logo: d.logo, fp: fingerprint(d.logo) });
  for (const d of devs) if (d.logo) for (const a of aliasKeys(d)) if (!byName.has(a)) byName.set(a, { logo: d.logo, fp: fingerprint(d.logo) });
  logoIdx = { at: Date.now(), byName, fps: new Set([...byName.values()].map((x) => x.fp)) };
  return logoIdx;
}

/** The directory logo for a developer name (matched loosely: case, spaces and punctuation ignored). */
export async function developerLogo(developer: unknown): Promise<string | null> {
  if (!normDev(developer)) return null;
  try { return (await logoIndex()).byName.get(normDev(developer))?.logo || null; } catch { return null; }
}

/**
 * The image a pin should get for `developer`, or undefined to leave it as is.
 * Fills an empty picture, and swaps another developer's directory logo (the
 * name was changed) — but never replaces a picture someone uploaded themselves.
 * `currentImage` may be a data: URL, its md5 digest or a link.
 */
export async function autoLogo(developer: unknown, currentImage: unknown): Promise<string | undefined> {
  if (!normDev(developer)) return undefined;
  let idx;
  try { idx = await logoIndex(); } catch { return undefined; }
  const hit = idx.byName.get(normDev(developer));
  if (!hit) return undefined;
  const cur = fingerprint(currentImage);
  if (!cur) return hit.logo;
  if (cur === hit.fp) return undefined;
  return idx.fps.has(cur) ? hit.logo : undefined;
}

/** A pin's current picture as a fingerprint (no image data), for autoLogo(). */
export async function pinImageDigest(id: string): Promise<string> {
  const p = await (await pinsColl()).findOne({ id }, { projection: { image: 1 }, mediaDigest: { fields: ['image'] } } as never);
  return fingerprint(p?.image);
}

export async function createDeveloper(input: { name: unknown; logo?: unknown }): Promise<void> {
  await ensureTable();
  const name = cleanName(input.name);
  if (!name) throw new DeveloperError('Enter the developer’s name');
  if (input.logo != null && !isLogo(input.logo)) throw new DeveloperError('Logo must be a PNG, JPG, WebP, GIF or SVG image under 2 MB');
  await assertUniqueName(name);
  const id = randomUUID(), now = new Date().toISOString();
  await (await coll()).insertOne({ _id: id, id, name, logo: (input.logo as string) || null, created_at: now, updated_at: now });
  logoIdx = null;
}

/** Changes the developer name on every map project that uses `from` (matched loosely). */
async function renamePins(from: string, to: string): Promise<number> {
  const key = normDev(from);
  const ids = (await pinSummaries()).filter((p) => normDev(p.developer) === key && p.developer !== to).map((p) => p.id);
  if (!ids.length) return 0;
  const r = await runDbOp({ table: 'pins', action: 'update', filters: [{ op: 'in', col: 'id', vals: ids }], values: { developer: to } }, true);
  if (r.error) throw new DeveloperError(r.error.message, r.status || 500);
  return ids.length;
}

export async function updateDeveloper(id: string, input: { name?: unknown; logo?: unknown }): Promise<void> {
  await ensureTable();
  const set: Partial<Developer> = { updated_at: new Date().toISOString() };
  let renameFrom: string | null = null;
  if (input.name !== undefined) {
    const name = cleanName(input.name);
    if (!name) throw new DeveloperError('Enter the developer’s name');
    await assertUniqueName(name, id);
    const cur = await (await coll()).findOne({ id }, { projection: { name: 1 } });
    if (cur && cur.name !== name) renameFrom = cur.name;
    set.name = name;
  }
  if (input.logo !== undefined) {
    if (input.logo !== null && !isLogo(input.logo)) throw new DeveloperError('Logo must be a PNG, JPG, WebP, GIF or SVG image under 2 MB');
    set.logo = input.logo as string | null;
  }
  const r = await (await coll()).updateOne({ id }, { $set: set });
  logoIdx = null;
  if (!r.matchedCount) throw new DeveloperError('Developer not found', 404);
  // Keep the map projects on the new name too — otherwise the old name would be
  // added back to this list from those projects (a duplicate).
  if (renameFrom && set.name) await renamePins(renameFrom, set.name);
}

/**
 * Merges a duplicate developer into another one: its map projects move to the
 * other developer's name, projects showing the duplicate's logo get the other
 * developer's logo (projects with their own logo keep it), the logo is kept if
 * the other developer has none, and the duplicate is removed from the list.
 * Every project change goes through the normal pin update (history / Backups).
 */
export async function mergeDeveloper(fromId: string, intoId: string, allPins?: PinSummary[], renameTo?: string): Promise<{ moved: number }> {
  await ensureTable();
  if (!intoId || fromId === intoId) throw new DeveloperError('Choose a different developer to merge into');
  const c = await coll();
  const [from, into] = await Promise.all([c.findOne({ id: fromId }), c.findOne({ id: intoId })]);
  if (!from || !into) throw new DeveloperError('Developer not found', 404);
  const fromKey = normDev(from.name), fromLogo = fingerprint(from.logo);
  const pins = (allPins || await pinSummaries()).filter((p) => normDev(p.developer) === fromKey);
  const ids = pins.map((p) => p.id);
  // Projects that showed the duplicate's logo (or none) switch to the kept developer's logo.
  const logo = into.logo || from.logo || null;
  const swap = logo ? pins.filter((p) => !p.logo || (fromLogo && p.logo === fromLogo)).map((p) => p.id) : [];
  const keep = ids.filter((x) => !swap.includes(x));
  const to = renameTo || into.name;
  for (const [list, values] of [[swap, { developer: to, image: logo }], [keep, { developer: to }]] as const) {
    if (!list.length) continue;
    const r = await runDbOp({ table: 'pins', action: 'update', filters: [{ op: 'in', col: 'id', vals: [...list] }], values }, true);
    if (r.error) throw new DeveloperError(r.error.message, r.status || 500);
  }
  // The duplicate's names become other names of the kept developer: RERA imports that
  // still use them get this logo and don't add the duplicate back (syncFromPins).
  const aliases = [...new Set([...(into.aliases || []), from.name, ...(from.aliases || [])])].filter((a) => a && normDev(a) !== normDev(into.name));
  await c.updateOne({ id: intoId }, { $set: { aliases, ...(!into.logo && from.logo ? { logo: from.logo } : {}), updated_at: new Date().toISOString() } });
  await c.deleteOne({ id: fromId });
  logoIdx = null;
  return { moved: ids.length };
}

/**
 * Merges every group of developers that are the same company written differently
 * (companyKey(): "GODREJ PROPERTIES LIMITED" = "Godrej Properties"). In each group
 * the one with the most projects (then a logo) is kept, the others merge into it
 * (mergeDeveloper: projects move, names kept as aliases), and it gets the nicest
 * of the spellings as its name. Look-alikes that are not certain are left alone.
 */
export async function mergeAllDuplicates(): Promise<{ groups: number; removed: number; moved: number }> {
  await syncFromPins();
  const c = await coll();
  // Projects are read once for the whole run (groups never share projects).
  const [devs, pins] = await Promise.all([c.find({}, { projection: { id: 1, name: 1, logo: 1, aliases: 1 }, mediaDigest: { fields: ['logo'] } } as never).toArray(), pinSummaries()]);
  const count = new Map<string, number>();
  for (const p of pins) { const k = normDev(p.developer); if (k) count.set(k, (count.get(k) || 0) + 1); }
  const groups = new Map<string, typeof devs>();
  for (const d of devs) { const k = companyKey(d.name); if (k) groups.set(k, [...(groups.get(k) || []), d]); }
  let done = 0, removed = 0, moved = 0;
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const n = (d: { name: string }) => count.get(normDev(d.name)) || 0;
    const keep = [...g].sort((a, b) => n(b) - n(a) || Number(!!b.logo) - Number(!!a.logo) || a.name.localeCompare(b.name))[0];
    const name = displayName(g.map((d) => d.name));
    // Merged projects get the final name straight away; the kept developer's own ones are renamed below.
    for (const d of g) if (d.id !== keep.id) { moved += (await mergeDeveloper(d.id, keep.id, pins, name)).moved; removed++; }
    if (name !== keep.name) {
      const own = pins.filter((p) => normDev(p.developer) === normDev(keep.name) && p.developer !== name).map((p) => p.id);
      if (own.length) {
        const r = await runDbOp({ table: 'pins', action: 'update', filters: [{ op: 'in', col: 'id', vals: own }], values: { developer: name } }, true);
        if (r.error) throw new DeveloperError(r.error.message, r.status || 500);
      }
      const cur = await c.findOne({ id: keep.id }, { projection: { aliases: 1 } });
      const aliases = [...new Set([...(cur?.aliases || []), keep.name])].filter((x) => normDev(x) !== normDev(name));
      await c.updateOne({ id: keep.id }, { $set: { name, aliases, updated_at: new Date().toISOString() } });
    }
    done++;
  }
  logoIdx = null;
  return { groups: done, removed, moved };
}

export async function deleteDeveloper(id: string): Promise<void> {
  await ensureTable();
  await (await coll()).deleteOne({ id });
  logoIdx = null;
}

/**
 * Puts the developer's logo on every map project with that developer name.
 * Goes through the normal pin update, so each change lands in pin history
 * (restorable from Backups) and the live map refreshes.
 */
export async function applyLogoToPins(id: string, onlyPins?: string[]): Promise<number> {
  await ensureTable();
  const dev = await (await coll()).findOne({ id });
  if (!dev) throw new DeveloperError('Developer not found', 404);
  if (!dev.logo) throw new DeveloperError('Add a logo first');
  const key = normDev(dev.name), want = fingerprint(dev.logo);
  // Optional: just the projects the admin ticked (still only this developer's).
  const picked = onlyPins ? new Set(onlyPins) : null;
  const ids = (await pinSummaries()).filter((p) => normDev(p.developer) === key && p.logo !== want && (!picked || picked.has(p.id))).map((p) => p.id);
  if (!ids.length) return 0;
  const r = await runDbOp({ table: 'pins', action: 'update', filters: [{ op: 'in', col: 'id', vals: ids }], values: { image: dev.logo } }, true);
  if (r.error) throw new DeveloperError(r.error.message, r.status || 500);
  return ids.length;
}

/**
 * Puts a different logo (not the developer's own) on some of the developer's
 * projects — e.g. a project with its own branding. Same pin update as above, so
 * the old picture stays in pin history.
 */
export async function setPinsLogo(id: string, pinIds: string[], logo: unknown): Promise<number> {
  await ensureTable();
  if (!isLogo(logo)) throw new DeveloperError('Logo must be a PNG, JPG, WebP, GIF or SVG image under 2 MB');
  const dev = await (await coll()).findOne({ id }, { projection: { name: 1 } });
  if (!dev) throw new DeveloperError('Developer not found', 404);
  const key = normDev(dev.name), picked = new Set(pinIds);
  const ids = (await pinSummaries()).filter((p) => normDev(p.developer) === key && picked.has(p.id)).map((p) => p.id);
  if (!ids.length) throw new DeveloperError('Select at least one of this developer’s projects');
  const r = await runDbOp({ table: 'pins', action: 'update', filters: [{ op: 'in', col: 'id', vals: ids }], values: { image: logo } }, true);
  if (r.error) throw new DeveloperError(r.error.message, r.status || 500);
  return ids.length;
}

/** This developer's map projects, each with its current picture and whether it already shows the developer logo. */
/** Extra facts shown when a project is opened in the Developers section. */
export interface ProjectDetails { sqft: string; launch: string; rera: string; about: string; page: string | null }

export async function developerProjects(id: string): Promise<(ProjectInfo & { details: ProjectDetails })[]> {
  await ensureTable();
  const dev = await (await coll()).findOne({ id }, { mediaDigest: { fields: ['logo'] } } as never);
  if (!dev) throw new DeveloperError('Developer not found', 404);
  const key = normDev(dev.name), want = fingerprint(dev.logo);
  const extra = { sqft: 1, launch_date: 1, rera_number: 1, rera_numbers: 1, key_usp: 1, description: 1 };
  type Full = PinFacts & { sqft?: string; launch_date?: string; rera_number?: string; rera_numbers?: unknown; key_usp?: string; description?: string };
  const pins = await (await pinsColl()).find({}, { projection: { ...PIN_FACTS, ...extra }, mediaDigest: { fields: ['image'] } } as never).toArray() as unknown as Full[];
  const str = (v: unknown) => (v == null ? '' : String(v).trim());
  return pins
    .filter((p) => normDev(p.developer) === key)
    .map((p) => ({
      id: p.id, ...factsOf(p),
      details: {
        sqft: str(p.sqft), launch: str(p.launch_date),
        rera: str(p.rera_number) || (Array.isArray(p.rera_numbers) ? p.rera_numbers.map(str).filter(Boolean).join(', ') : str(p.rera_numbers)),
        about: str(p.key_usp) || str(p.description),
        // The public project page — only for projects visible on the site.
        page: p.hidden || p.number == null ? null : `/projects/${slugForProject(p as never)}`,
      },
      image: imageOf(p, 160),
      hasLogo: !!want && fingerprint(p.image) === want,
    }))
    .sort((a, b) => Number(a.hasLogo) - Number(b.hasLogo) || (a.number ?? 1e9) - (b.number ?? 1e9));
}

/** The stored logo exactly as saved (data: URL), so pins get an identical copy. */
export async function logoData(id: string): Promise<string | null> {
  await ensureTable();
  const d = await (await coll()).findOne({ id }, { projection: { logo: 1 } });
  return d?.logo || null;
}
