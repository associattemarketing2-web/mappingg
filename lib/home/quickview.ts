import { getDb } from '@/lib/mongodb';
import { query } from '@/lib/pg';
import { cachedRead } from '@/lib/data-cache';
import { logosByName, normDev } from '@/lib/developers';
import { getPinsByNumber, slugForProject, typeLabel } from '@/lib/seo/entities';
import { reraNumber } from '@/lib/seo/project-meta';
import { toCard, type ProjectCardData } from './cards';
import { unitKinds } from './finder';

// Everything a project's details view shows: the "Enquire now" popup on the
// home page and the details panel on the live map. It merges the public pin
// (already filtered by the admin's field visibility) with the project's
// Projects Intake record when it has one (towers, floors, units, gallery,
// unit-type table, floor plans, payment plan, 360° tour…). Only real, filled-in
// values are returned — the views leave out any block with no data. Sales
// contact numbers are never sent.

export interface UnitRow { config: string; area: string; price: string }

export interface QuickView extends ProjectCardData {
  type: string;
  usp: string;
  about: string;
  logo: string;
  photos: string[];
  video: string;
  brochure: string;
  floorPlans: string[];
  paymentPlan: string;
  tour360: string;
  /** Payment plans the project offers: type ("Construction Linked Plan (CLP)", "20:80", the team's own…), details and image. Public. */
  paymentPlans: { type: string; details: string; image: string }[];
  /** Just their types, for the short "CLP · 20:80" line. */
  paymentPlanTypes: string[];
  /** CP ladder (commission slabs) files — approved channel partners only (app/api/project-quickview). */
  cpLadder: string[];
  /** The map pin's id — "/map?pin=<id>" opens the project in the live map. */
  pinId: string;
  /** The project's Google Drive / Dropbox folder (brochure, floor plans). Everyone, view only. */
  driveFolder: string;
  facts: { k: string; v: string }[];
  configs: string[];
  units: UnitRow[];
  highlights: string[];
  green: string;
}

type Doc = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const httpsUrl = (v: unknown) => (/^https:\/\//.test(str(v)) ? str(v) : '');
/** A public file link: an https URL, or a published Projects Intake file (/api/partners/storage?bucket=project-media…&public=1). */
const mediaUrl = (v: unknown) => {
  const s = str(v);
  if (/^https:\/\//.test(s)) return s;
  if (/^\/api\/partners\/storage\?bucket=project-media&[^"'<>\s]*public=1/.test(s)) return s;
  return '';
};
/** "IGBC certified · Gold rating" from the Projects Intake fields, or '' (none / not set). */
const greenLabel = (cert: unknown, rating: unknown) => {
  const c = str(cert), r = str(rating);
  return c && !/^none$/i.test(c) ? [`${c} certified`, r && `${r} rating`].filter(Boolean).join(' · ') : '';
};
const pos = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
const list = (v: unknown) => (Array.isArray(v) ? v : []);

const readLogos = cachedRead('quickview-dev-logos', ['developers', 'pins'], 600, async () => Object.fromEntries(await logosByName()));
// The pin's live Projects Intake record: by the pin's intake_project_id, else the
// project published onto this pin (projects.pin_id), else the submission opened
// from this pin ("Edit all details" → source_pin_id). Without the fallbacks a pin
// whose link was never written showed none of its unit rows, gallery or plans.
const readIntake = cachedRead('quickview-intake', ['projects', 'pins'], 600, async (id: string, pinId: string): Promise<Doc | null> => {
  const db = await getDb();
  const projects = db.collection<Doc>('projects');
  let p = id ? await projects.findOne({ id, is_live: true }) : null;
  if (!p && pinId) p = await projects.findOne({ pin_id: pinId, is_live: true }, { sort: { updated_at: -1 } });
  if (!p && pinId) {
    const sub = await db.collection<Doc>('project_submissions').findOne(
      { source_pin_id: pinId, published_project_id: { $nin: [null, ''] } }, { sort: { updated_at: -1 } });
    if (sub) p = await projects.findOne({ id: String(sub.published_project_id), is_live: true });
  }
  if (!p) return null;
  // Public fields only.
  const keep = ['towers', 'floors', 'total_units', 'land_area_acres', 'gallery_urls', 'cover_image_url', 'amenities',
    'green_certification', 'green_rating', 'brochure_url', 'configurations', 'short_description', 'key_usps',
    'unit_mix', 'floor_plan_urls', 'payment_plan_url', 'tour_360_url', 'youtube_url', 'area_unit', 'media_folder_link', 'brochure_link', 'floor_plan_link', 'payment_plan_link', 'cp_ladder_urls', 'payment_plans', 'payment_plan_types'];
  return Object.fromEntries(keep.map((k) => [k, p[k] ?? null]));
});

export async function getQuickView(number: number): Promise<QuickView | null> {
  const pin = (await getPinsByNumber(number))[0];
  if (!pin) return null;
  const card = toCard(pin);
  // floor_plan_urls / gallery_urls: media a developer submitted on a paid plan,
  // applied to the pin after Mappingg approved it (lib/subscriptions/features.ts).
  const raw = pin as typeof pin & { intake_project_id?: string; brochure_url?: string; floor_plan_urls?: unknown; gallery_urls?: unknown };
  const [logos, intake] = await Promise.all([
    readLogos().catch(() => ({} as Record<string, string>)),
    readIntake(String(raw.intake_project_id || ''), String((pin as { id?: unknown }).id || '')).catch(() => null),
  ]);
  let logo = (card.developer && logos[normDev(card.developer)]) || '';

  // Intake covers are often just the developer's logo (file named after the developer).
  const devWords = normDev(card.developer).split(' ').filter((w) => w.length > 2);
  const cover = mediaUrl(intake?.cover_image_url);
  const coverIsLogo = !!cover && devWords.length > 0 && devWords.every((w) => decodeURIComponent(cover).toLowerCase().includes(w));
  if (coverIsLogo && !logo) logo = cover;

  // Real photos first (intake cover + gallery)…
  const photos = [...new Set([coverIsLogo ? '' : cover, ...list(intake?.gallery_urls).map(mediaUrl), ...list(raw.gallery_urls).map(mediaUrl)])].filter(Boolean);
  // …and the pin picture, unless it IS the developer logo (same content hash).
  const ver = (u: string) => /[?&]v=([0-9a-f]+)/.exec(u)?.[1] || u;
  if (card.image && !photos.includes(card.image) && !(logo && ver(card.image) === ver(logo))) photos.push(card.image);

  // RERA: the RERA field, else a visible custom field labelled "RERA…" (older pins keep it there).
  const cf = (pin as unknown as { custom_fields?: unknown }).custom_fields;
  const custom = list(cf) as Doc[];
  const rera = card.rera || reraNumber(str(custom.find((f) => f && f.visible !== false && /rera/i.test(str(f.label)))?.value));

  const facts: { k: string; v: string }[] = [];
  const land = pos(intake?.land_area_acres), towers = pos(intake?.towers), floors = pos(intake?.floors), units = pos(intake?.total_units);
  if (land) facts.push({ k: 'Land parcel', v: `${+land.toFixed(2)} ${land === 1 ? 'Acre' : 'Acres'}` });
  if (towers) facts.push({ k: 'No. of towers', v: `${towers} ${towers === 1 ? 'Tower' : 'Towers'}` });
  if (floors) facts.push({ k: 'No. of floors', v: `${floors} Floors` });
  if (units) facts.push({ k: 'Total units', v: `${units.toLocaleString('en-IN')} Units` });

  const configs = list(intake?.configurations).length
    ? list(intake?.configurations).map(str).filter(Boolean)
    : [
      ...(card.bhk ? card.bhk.replace(/ BHK$/, '').split(', ').map((b) => `${b} BHK`) : []),
      ...unitKinds(pin.configuration).map((k) => k.label), // Penthouse, Villa, Office…
    ];

  // Unit-type table from the intake ("Unit types, carpet area & price"); values shown as entered.
  const unitRows: UnitRow[] = list(intake?.unit_mix)
    .map((r) => r as Doc)
    .map((r) => ({ config: str(r.config).slice(0, 60), area: str(r.area).slice(0, 60), price: str(r.price).slice(0, 60) }))
    .filter((r) => r.config)
    .slice(0, 12);

  const usp = str(pin.key_usp) || str(intake?.key_usps);
  // Key highlights: only the project's own Key USPs, as entered — never lines made up from
  // other fields ("Prime … location", "N+ amenities", "Spacious 3 BHK…"), so the panel
  // matches the project page. No USPs → the section is left out.
  const highlights = usp.split(/\s*[|•;\n]\s*/).filter((s) => s && s.length <= 60).slice(0, 4);

  // Payment plans (type + details); projects published before details existed only have types.
  const paymentPlans = (list(intake?.payment_plans).length
    ? list(intake?.payment_plans).map((r) => ({ type: str((r as Doc)?.type).slice(0, 60), details: str((r as Doc)?.details).slice(0, 300), image: mediaUrl((r as Doc)?.image_url) }))
    : list(intake?.payment_plan_types).map((t) => ({ type: str(t).slice(0, 60), details: '', image: '' })))
    .filter((p) => p.type || p.details || p.image).slice(0, 10);

  const ytOk = (u: string) => (/^https:\/\/(www\.)?(youtube\.com|youtu\.be)\//.test(u) ? u : '');
  return {
    ...card,
    rera,
    href: `/projects/${slugForProject(pin)}`,
    type: pin.type ? typeLabel(pin.type) : '',
    usp,
    about: str(pin.description) || str(intake?.short_description),
    logo,
    photos: photos.slice(0, 10),
    video: ytOk(str(pin.youtube_video_url)) || ytOk(str(intake?.youtube_url)),
    // An uploaded file first, else the Google Drive link the team pasted (everyone, view only).
    brochure: mediaUrl(intake?.brochure_url) || mediaUrl(raw.brochure_url) || httpsUrl(intake?.brochure_link),
    floorPlans: (() => {
      const files = [...new Set([...list(intake?.floor_plan_urls), ...list(raw.floor_plan_urls)].map(mediaUrl))].filter(Boolean).slice(0, 10);
      const link = httpsUrl(intake?.floor_plan_link);
      return files.length ? files : link ? [link] : [];
    })(),
    paymentPlan: mediaUrl(intake?.payment_plan_url) || httpsUrl(intake?.payment_plan_link),
    tour360: /^https:\/\//.test(str(intake?.tour_360_url)) ? str(intake?.tour_360_url) : '',
    pinId: String((pin as { id?: unknown }).id || ''),
    paymentPlans,
    paymentPlanTypes: [...new Set(paymentPlans.map((p) => p.type).filter(Boolean))],
    cpLadder: list(intake?.cp_ladder_urls).map(mediaUrl).filter(Boolean).slice(0, 10),
    driveFolder: /^https:\/\/(drive\.google\.com|docs\.google\.com|(www\.)?dropbox\.com)\//i.test(str(intake?.media_folder_link)) ? str(intake?.media_folder_link) : '',
    facts,
    configs,
    units: unitRows,
    highlights,
    green: greenLabel(intake?.green_certification, intake?.green_rating),
  };
}

/**
 * Green certification per live pin number, from each pin's live Projects Intake
 * record ({ 937: "IGBC certified · Gold rating" }). For the map's pin card, which
 * shows it without opening the full details — unlike /api/project-quickview this
 * is never counted against a buyer's or channel partner's plan.
 */
export const getGreenByNumber = cachedRead('map-green', ['projects', 'pins'], 600, async (): Promise<Record<string, string>> => {
  const { rows } = await query<{ n: string; cert: string | null; rating: string | null }>(
    `SELECT p.doc->>'number' AS n, pr.doc->>'green_certification' AS cert, pr.doc->>'green_rating' AS rating
       FROM pins p
       JOIN projects pr ON pr.id::text = p.doc->>'intake_project_id' OR pr.doc->>'pin_id' = p.id::text
      WHERE COALESCE(p.doc->>'hidden', 'false') <> 'true' AND p.doc->>'number' IS NOT NULL
        AND pr.doc->>'is_live' = 'true' AND COALESCE(pr.doc->>'green_certification', '') <> ''`,
  );
  const out: Record<string, string> = {};
  for (const r of rows) { const g = greenLabel(r.cert, r.rating); if (g && !out[r.n]) out[r.n] = g; }
  return out;
});
