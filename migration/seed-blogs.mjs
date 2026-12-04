// Seed the public blog with SEO articles built from the live project data.
//
//   node --env-file=.env migration/seed-blogs.mjs [--dry-run] [--only=slug-a,slug-b]
//
// --only seeds just the named posts; every other post is left untouched.
// --dry-run renders the covers and builds every article but writes nothing to
// the database — use it to commit the new covers before the posts go live.
//
// - Removes the old placeholder post ("welcome-to-the-mappingg-blog").
// - Renders a 1200x630 cover per article (migration/blog-covers.mjs) from a real,
//   CC-licensed photo of the area (migration/blog-photos/, credited at the end of
//   each article) into public/img/blog/, also used as the Open Graph / Twitter card.
//   Commit and deploy them before seeding, so production can serve them.
// - Upserts each article by slug, so re-running refreshes the content instead
//   of creating duplicates.
//
// Project names, prices, BHK mixes, possession dates, RERA numbers and photos
// are read from the `pins` table at run time; project links use the same slug
// rules as the /projects/<slug> pages (lib/seo/slug.ts + lib/locality.ts).

import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { projectSlug, slugify } from '../lib/seo/slug.ts';
import { localitiesOf } from '../lib/locality.ts';
import { parsePriceLakh, parseAreaSqft, bhkSizes } from '../lib/home/finder.ts';
import { makeCover } from './blog-covers.mjs';

const OLD_SLUGS = ['welcome-to-the-mappingg-blog'];
const COVER_DIR = path.resolve('public/img/blog');

// ---- db ---------------------------------------------------------------------

function poolConfig(connectionString) {
  const url = new URL(connectionString);
  const mode = url.searchParams.get('sslmode');
  if (mode === 'disable') return { connectionString };
  url.searchParams.delete('sslmode');
  return { connectionString: url.toString(), ssl: mode ? true : { rejectUnauthorized: false } };
}

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required (run with --env-file=.env).');
  process.exit(1);
}
const pool = new pg.Pool(poolConfig(process.env.DATABASE_URL));

async function loadPins() {
  const { rows } = await pool.query(`select doc from pins`);
  const byNumber = new Map();
  for (const { doc } of rows) {
    if (doc.hidden === true || doc.rejected === true || doc.pending_review === true) continue;
    byNumber.set(Number(doc.number), doc);
  }
  return byNumber;
}

// ---- html helpers -------------------------------------------------------------

const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const STATUS = { construction: 'Under construction', upcoming: 'Upcoming', available: 'Ready to move', sold: 'Sold out' };

function makeHelpers(pins) {
  const get = (n) => {
    const p = pins.get(n);
    if (!p) throw new Error(`pin #${n} not found or not public`);
    return p;
  };
  const href = (p) => `/projects/${projectSlug(p.title, localitiesOf(p.location)[0] || '', Number(p.number))}`;
  const locality = (p) => localitiesOf(p.location)[0] || 'Pune';
  const price = (p) => (p.price || '').trim() || 'Price on request';
  // MahaRERA (P52100054261, PR1264042501296), Karnataka RERA (PRM/KA/RERA/…),
  // UP RERA (UPRERAPRJ123456 or UPRERAPRJ123456/03/2025) or HARERA Gurugram (GGM/…).
  const cleanRera = (r) =>
    (r && /^(P[A-Z0-9]{8,}|PRM\/KA\/RERA\/\d|UPRERAPRJ\d+(\/\d{2}\/\d{4})?$|GGM\/\d+\/\d+\/\d{4}\/\d+$)/.test(r.trim()) ? r.trim() : '');

  /** <a> to a project page. */
  const link = (n, text) => {
    const p = get(n);
    return `<a href="${href(p)}">${esc(text || p.title)}</a>`;
  };

  /** Comparison table of projects. `reraLabel` names the RERA column (K-RERA outside Maharashtra). */
  const table = (numbers, caption, reraLabel = 'MahaRERA no.') => {
    const rows = numbers
      .map(get)
      .map(
        (p) => `<tr><td>${link(Number(p.number))}<br><small>${esc(p.developer || '')}</small></td>` +
          `<td>${esc(p.configuration || '—')}</td><td>${esc(price(p))}</td>` +
          `<td>${esc(p.possession_timeline || STATUS[p.status] || '—')}</td>` +
          `<td>${cleanRera(p.rera_number) ? `<code>${esc(cleanRera(p.rera_number))}</code>` : '—'}</td></tr>`,
      )
      .join('');
    return `<div class="table-scroll"><table><caption>${esc(caption)}</caption>` +
      `<thead><tr><th>Project</th><th>Configuration</th><th>Starting price</th><th>Possession</th><th>${esc(reraLabel)}</th></tr></thead>` +
      `<tbody>${rows}</tbody></table></div>`;
  };

  /** Image cards for projects that have a photo. `city` goes into the image alt text. */
  const gallery = (numbers, city = 'Pune') => {
    const cards = numbers
      .map(get)
      .filter((p) => p.image_url)
      .map(
        (p) => `<a class="proj-card" href="${href(p)}">` +
          `<img src="${esc(p.image_url)}" alt="${esc(`${p.title} – ${p.type || 'project'} in ${locality(p)}, ${city}`)}" loading="lazy" width="240" height="240">` +
          `<span><strong>${esc(p.title)}</strong><em>${esc(locality(p))} · ${esc(price(p))}</em></span></a>`,
      )
      .join('');
    return cards ? `<div class="proj-grid">${cards}</div>` : '';
  };

  /** <a> to a locality page; throws if no public project is in that locality. */
  const localities = new Set([...pins.values()].map((p) => localitiesOf(p.location)[0]).filter(Boolean));
  const loc = (name, text) => {
    if (!localities.has(name)) throw new Error(`locality ${name} has no public projects`);
    return `<a href="/locations/${slugify(name)}">${esc(text || name)}</a>`;
  };

  return { get, link, loc, table, gallery, href, all: [...pins.values()] };
}

// ---- articles -----------------------------------------------------------------

function mundhwaArticle(h) {
  const budget = [13, 25, 18];
  const mid = [12, 4, 11, 17, 20, 35, 16, 10, 28, 23];
  const luxury = [2, 37, 6, 15, 22, 68];
  const upcoming = [207, 7, 5, 9];
  const commercial = [3, 30, 34, 24];

  return {
    slug: 'new-projects-in-mundhwa-pune',
    title: 'New Projects in Mundhwa, Pune (2026): Prices, BHK Options & RERA Details',
    seo_title: 'New Projects in Mundhwa Pune 2026: Prices & RERA',
    seo_description:
      'Compare 30+ new residential & commercial projects in Mundhwa, Pune – 2, 3 & 4 BHK flats from ₹98 Lacs to luxury villas, with MahaRERA numbers and possession dates.',
    excerpt:
      'A data-backed guide to new launches and under-construction projects in Mundhwa, Pune — budgets, BHK configurations, possession timelines and MahaRERA numbers in one place.',
    tags: ['Mundhwa', 'Pune', 'New Projects', 'Flats in Mundhwa', 'MahaRERA'],
    cover: {
      theme: 'dusk',
      kicker: 'Locality guide',
      lines: ['New Projects in', 'Mundhwa, Pune', '2026 Buyer’s Guide'],
      stats: [['30+', 'projects tracked'], ['₹98 L', '2 BHK from'], ['2–5 BHK', 'plus villas']],
    },
    content: `
<p>Searching for <strong>new projects in Mundhwa, Pune</strong>? Mundhwa has quietly become one of East Pune’s busiest residential micro-markets. It sits between Koregaon Park, Kharadi, Magarpatta and Hadapsar, so you get quick access to the city’s biggest IT parks without paying Koregaon Park prices. On <a href="/locations/mundhwa">Mappingg’s live map of Mundhwa</a> we track more than 30 residential, mixed-use and commercial projects here, which makes it the most active locality on our map.</p>

<p>This guide brings that data together: <strong>flats in Mundhwa by budget</strong>, BHK options, possession dates and MahaRERA registration numbers. Use it to build your shortlist before you go on site visits.</p>

<h2>Why buy property in Mundhwa?</h2>
<ul>
  <li><strong>Close to IT jobs:</strong> Kharadi’s <a href="/locations/kharadi">EON IT Park and World Trade Center</a> and Magarpatta City are a short drive away, so rental demand from working professionals stays strong.</li>
  <li><strong>Koregaon Park without the KP price tag:</strong> the North Main Road / KP Annexe side of Mundhwa gives you KP’s restaurants and schools at a lower price per sq ft.</li>
  <li><strong>Trusted developers:</strong> Godrej Properties, Panchshil Realty, Lodha, Kumar, Magarpatta Group, Mantra and Goel Ganga all have active projects in Mundhwa.</li>
  <li><strong>Lots of choice:</strong> compact 2 BHKs, 3/4 BHK family homes, villas and studio-style investment units are all on offer in the same micro-market.</li>
</ul>

${h.gallery([18, 13, 15, 4, 11, 17])}

<h2>Affordable new projects in Mundhwa (under ₹1.6 Cr)</h2>
<p>For first-time buyers, ${h.link(13)} and ${h.link(25)} start at around ₹1 Cr for 2 and 2.5 BHK homes. ${h.link(18)} offers 3 and 4 BHK homes with a flexi 25x4 payment plan.</p>
${h.table(budget, 'Budget projects in Mundhwa')}

<h2>Mid-segment 3 BHK projects in Mundhwa (₹1.7 Cr – ₹2.5 Cr)</h2>
<p>Most of Mundhwa’s supply falls in this band. These are mainly 3 and 4 BHK homes in large, amenity-rich gated communities. Popular options include ${h.link(4)}, ${h.link(11)}, ${h.link(17)} and ${h.link(16)}.</p>
${h.table(mid, '3 & 4 BHK projects in Mundhwa, ₹1.7–2.5 Cr')}

<h2>Luxury apartments &amp; villas in Mundhwa</h2>
<p>If you’re looking for larger 3.5, 4.5 and 5 BHK homes, Mundhwa now competes with Koregaon Park and Kalyani Nagar. ${h.link(15)} by Panchshil, ${h.link(37)} and ${h.link(6)} all start above ₹3 Cr, and ${h.link(22)} offers independent villas.</p>
${h.table(luxury, 'Luxury projects in Mundhwa')}

<h2>Upcoming launches in Mundhwa</h2>
<p>Several projects are taking expressions of interest (EOI) before their official launch. These include ${h.link(207)} by Kumar Corp and ${h.link(7)}. Buying at the EOI stage can get you launch pricing, but <strong>only pay a booking amount once the project has a MahaRERA registration number</strong>.</p>
${h.table(upcoming, 'Upcoming projects in Mundhwa')}

<h2>Commercial &amp; investment options</h2>
<p>Investors looking for rental income can consider studio units at ${h.link(30)} and ${h.link(34)}, or office space at ${h.link(3)} and ${h.link(24)}. Browse every <a href="/property/commercial">commercial project</a> on the map to compare.</p>
${h.table(commercial, 'Commercial projects in Mundhwa')}

<h2>Checklist before you book a flat in Mundhwa</h2>
<ol>
  <li><strong>Verify the MahaRERA number</strong> on the MahaRERA website (<a href="/blog/how-to-check-maharera-registration-number">here’s how</a>). Check the promoter, the registered carpet areas and the RERA possession date (it can be later than the date in the brochure).</li>
  <li><strong>Compare carpet area, not super built-up area.</strong> Work out the price per sq ft on carpet area.</li>
  <li><strong>Check the exact location on a map.</strong> Mundhwa is spread out, and the KP Annexe side, the Magarpatta side and the Kharadi bridge side each have very different commute times. Open the <a href="/map">live map</a> to see each project alongside its surrounding roads and infrastructure.</li>
  <li><strong>Understand the payment plan.</strong> Flexi plans such as 25x4 reduce your pre-EMI burden, but read the cancellation clauses carefully.</li>
  <li><strong>Visit at peak hours</strong> to see the real traffic on Mundhwa Road and the Kharadi bypass.</li>
</ol>

<h2>FAQs: Buying property in Mundhwa</h2>
<h3>What is the starting price of a 2 BHK in Mundhwa, Pune?</h3>
<p>Among the projects we track, new 2 BHK homes in Mundhwa start at around ₹98 Lacs to ₹1.1 Cr (for example ${h.link(13)} and ${h.link(25)}). Most 3 BHK options fall between ₹1.55 Cr and ₹2.3 Cr.</p>
<h3>Is Mundhwa good for investment?</h3>
<p>Mundhwa benefits from its proximity to Kharadi, Magarpatta and Koregaon Park, and many large developers are active here. That supports both rental demand and resale. As with any purchase, compare possession dates and the developer’s delivery record.</p>
<h3>Which big developers have projects in Mundhwa?</h3>
<p>Godrej Properties, Panchshil Realty, Lodha, Kumar, Magarpatta Group, Mantra Properties, Goel Ganga, Jhamtani and Kanchan Developers. See each one on the <a href="/developers">developers page</a>.</p>
<h3>Where can I see all Mundhwa projects on a map?</h3>
<p>Open <a href="/locations/mundhwa">Mundhwa on Mappingg</a> for the full list, or the <a href="/map">interactive map</a> to see each project with nearby roads and infrastructure.</p>

<p>Comparing localities as well? Read our guide to the <a href="/blog/best-areas-to-buy-property-in-pune">best areas to buy property in Pune</a>.</p>

<blockquote>Prices, configurations and possession dates are as listed on Mappingg in October 2026. Developers may change them at any time, so always confirm with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function puneAreasArticle(h) {
  return {
    slug: 'best-areas-to-buy-property-in-pune',
    title: 'Best Areas to Buy Property in Pune in 2026: Locality-wise Price Guide',
    seo_title: 'Best Areas to Invest in Pune 2026: Price Guide',
    seo_description:
      'Best areas to buy a flat in Pune in 2026 — Mundhwa, Kharadi, Hinjewadi, Balewadi, Tathawade, Lohegaon, NIBM & Kalyani Nagar compared by budget, with live project prices.',
    excerpt:
      'Mundhwa, Kharadi, Hinjewadi, Balewadi, Tathawade, Lohegaon, NIBM or Kalyani Nagar? A budget-wise comparison of Pune’s top localities, with real projects, prices and possession dates.',
    tags: ['Pune', 'Real Estate Investment', 'Best Areas in Pune', 'Kharadi', 'Hinjewadi'],
    cover: {
      theme: 'emerald',
      kicker: 'Pune investment guide',
      lines: ['Best Areas to Buy', 'Property in Pune', '2026 Price Guide'],
      stats: [['8', 'localities compared'], ['₹65 L', 'lowest entry'], ['₹3.5 Cr+', 'luxury picks']],
    },
    content: `
<p>Choosing the <strong>best area to buy property in Pune</strong> comes down to three questions: where you work, what your budget is, and whether you’re buying to live in or to invest. To help, we compared Pune’s most active localities using the projects listed on the <a href="/cities/pune">Mappingg Pune map</a>, including real starting prices, BHK options and possession dates.</p>

<h2>Pune localities at a glance</h2>
<div class="table-scroll"><table>
<caption>Best areas to invest in Pune, by budget</caption>
<thead><tr><th>Locality</th><th>Best for</th><th>New projects from*</th></tr></thead>
<tbody>
<tr><td><a href="/locations/lohegaon">Lohegaon</a></td><td>Budget 2 BHK, airport connectivity</td><td>≈ ₹65 Lacs</td></tr>
<tr><td><a href="/locations/hinjewadi">Hinjewadi</a></td><td>IT professionals, townships</td><td>≈ ₹82 Lacs</td></tr>
<tr><td><a href="/locations/tathawade">Tathawade</a></td><td>Value 2/3 BHK near Hinjewadi &amp; Wakad</td><td>≈ ₹93 Lacs</td></tr>
<tr><td><a href="/locations/nibm">NIBM</a></td><td>Families, schools, quiet green areas</td><td>≈ ₹90 Lacs</td></tr>
<tr><td><a href="/locations/mundhwa">Mundhwa</a></td><td>East Pune, most choice, near KP</td><td>≈ ₹98 Lacs</td></tr>
<tr><td><a href="/locations/kharadi">Kharadi</a></td><td>EON IT Park / WTC, rental demand</td><td>≈ ₹1.12 Cr</td></tr>
<tr><td><a href="/locations/balewadi">Balewadi</a></td><td>West Pune premium, Balewadi High Street</td><td>≈ ₹1 Cr</td></tr>
<tr><td><a href="/locations/kalyani-nagar">Kalyani Nagar</a></td><td>Luxury, established neighbourhood</td><td>≈ ₹3.58 Cr</td></tr>
</tbody></table></div>
<p><small>*Lowest starting price among the projects listed on Mappingg in each locality, October 2026.</small></p>

<h2>1. Mundhwa – the most active market in East Pune</h2>
<p>With 30+ projects on our map, Mundhwa gives you the widest choice in East Pune, from ${h.link(13)} (2 BHK from about ₹98 Lacs) to ${h.link(15)} by Panchshil (3.5/4.5 BHK). It sits between Koregaon Park, Kharadi and Magarpatta. For the full project list, read our detailed guide to <a href="/blog/new-projects-in-mundhwa-pune">new projects in Mundhwa, Pune</a>.</p>
${h.gallery([13, 4, 17])}

<h2>2. Kharadi – Pune’s IT hub with steady rental demand</h2>
<p>Kharadi is home to EON IT Park and the World Trade Center, which keeps demand for rental homes high. There are new 2 and 3 BHK options at ${h.link(135)}, ${h.link(75, 'Mantra Melange')} and ${h.link(208)}, while ${h.link(92)} and ${h.link(226)} serve the 3/4 BHK segment. In Upper Kharadi, ${h.link(87)} offers a 25x4 payment plan. See every option in our <a href="/blog/new-projects-in-kharadi-pune">Kharadi new projects guide</a>.</p>
${h.table([135, 75, 208, 184, 92, 226, 87], 'New projects in Kharadi')}

<h2>3. Hinjewadi – township living near Rajiv Gandhi Infotech Park</h2>
<p>If you work in Hinjewadi, living close by can cut your commute dramatically. The 105-acre Krisala Hiranandani township in North Hinjewadi includes ${h.link(204)}, ${h.link(205)} and the upcoming ${h.link(206)}. Lodha is also active here with ${h.link(182)} and ${h.link(166)}.</p>
${h.gallery([204, 205, 166, 182])}
${h.table([204, 206, 182, 166, 205], 'New projects in Hinjewadi')}

<h2>4. Tathawade – value homes between Hinjewadi and Wakad</h2>
<p>Tathawade gives you Hinjewadi access at lower prices. ${h.link(202)} is IGBC Gold certified, ${h.link(231)} has three swimming pools and a cricket ground, and ${h.link(232)} is due for possession in December 2026.</p>
${h.table([202, 231, 232], 'New projects in Tathawade')}

<h2>5. Balewadi – West Pune’s premium lifestyle address</h2>
<p>Balewadi High Street, the sports complex and easy access to Baner and the Mumbai–Bengaluru highway make Balewadi a top choice for upgraders. Options include ${h.link(200)}, ${h.link(230)} and Majestique’s ${h.link(217)} and ${h.link(216)}.</p>
${h.table([200, 230, 217, 216], 'New projects in Balewadi')}

<h2>6. Lohegaon – the most affordable entry point</h2>
<p>Lohegaon is close to Pune Airport and the planned Ring Road, and it’s where we see the lowest entry prices. ${h.link(233)} and ${h.link(234)} start in the ₹65–67 Lacs range, and ${h.link(256)} is an upcoming project with airport-facing homes.</p>
${h.table([233, 234, 256], 'New projects in Lohegaon')}

<h2>7. NIBM – green, school-friendly South-East Pune</h2>
<p>NIBM and Undri are popular with families because they’re close to schools like Bishop’s, DPS and Euro School. ${h.link(235)} offers 2 and 3 BHK homes from about ₹90 Lacs, with possession due in December 2026.</p>

<h2>8. Kalyani Nagar – established luxury</h2>
<p>For buyers who want a mature neighbourhood, Kalyani Nagar offers premium projects such as ${h.link(194)}, a low-density 3/4 BHK development, and ${h.link(103)}, which also has duplex and penthouse options.</p>
${h.gallery([194, 103])}

<h2>How to choose the right area in Pune</h2>
<ol>
  <li><strong>Start with your commute.</strong> East Pune (Mundhwa, Kharadi) suits people working in Kharadi or Magarpatta. West Pune (Hinjewadi, Tathawade, Balewadi) suits those working in Hinjewadi or Baner.</li>
  <li><strong>Set a budget band</strong> and compare carpet-area prices within it, not across localities.</li>
  <li><strong>Prefer MahaRERA-registered projects</strong> and check the RERA possession date, not just the brochure date.</li>
  <li><strong>Look at what’s around the project.</strong> Upcoming roads, metro lines and infrastructure drive appreciation. Mappingg’s <a href="/map">live map</a> shows them next to every project.</li>
  <li><strong>Shortlist by status.</strong> Compare <a href="/status/ready-to-move">ready-to-move</a>, <a href="/status/under-construction">under-construction</a> and <a href="/status/upcoming">upcoming</a> projects according to when you need possession.</li>
</ol>

<h2>FAQs: Investing in Pune real estate</h2>
<h3>Which is the best area to invest in Pune in 2026?</h3>
<p>For rental yield near IT jobs, Kharadi, Mundhwa and Hinjewadi lead. For lower entry prices, Lohegaon and Tathawade stand out. For premium homes, look at Balewadi and Kalyani Nagar. The right answer depends on your budget and where you or your tenants work.</p>
<h3>Where can I buy a 2 BHK flat in Pune under ₹1 Cr?</h3>
<p>Lohegaon (${h.link(233)}, ${h.link(234)}), Hinjewadi (${h.link(204)}), Tathawade (${h.link(202)}), NIBM (${h.link(235)}) and Mundhwa (${h.link(13)}) all have new 2 BHK options starting under or around ₹1 Cr. See the full list in our guide to <a href="/blog/flats-under-1-crore-in-pune">flats under ₹1 crore in Pune</a>.</p>
<h3>Is East Pune or West Pune better for investment?</h3>
<p>Both are strong. East Pune (Kharadi, Mundhwa) is driven by the EON IT Park, WTC and Magarpatta. West Pune (Hinjewadi, Balewadi, Tathawade) is driven by Rajiv Gandhi Infotech Park and the Mumbai–Bengaluru highway. Pick the side closest to where demand comes from.</p>
<h3>How do I check if a Pune project is RERA approved?</h3>
<p>Search for the project’s MahaRERA number on the official MahaRERA portal. Our step-by-step guide explains <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA registration number</a>. Mappingg shows the RERA number on each <a href="/projects">project page</a> wherever the developer has shared it.</p>

<blockquote>Prices and possession timelines are as listed on Mappingg in October 2026 and may change. Always confirm with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function kharadiArticle(h) {
  return {
    slug: 'new-projects-in-kharadi-pune',
    title: 'New Projects in Kharadi, Pune (2026): 2, 3 & 4 BHK Prices, Possession & RERA',
    seo_title: 'New Projects in Kharadi Pune 2026: Flats & Prices',
    seo_description:
      'New residential projects in Kharadi, Pune — 2, 3 & 4 BHK flats from ₹1.12 Cr near EON IT Park & WTC, with possession dates, MahaRERA numbers and a live map.',
    excerpt:
      'Flats in Kharadi near EON IT Park and the World Trade Center — every new and under-construction project on our map, with BHK options, starting prices, possession dates and MahaRERA numbers.',
    tags: ['Kharadi', 'Pune', 'New Projects', 'Flats in Kharadi', 'EON IT Park'],
    cover: {
      theme: 'midnight',
      kicker: 'Locality guide',
      lines: ['New Projects in', 'Kharadi, Pune', '2026 Buyer’s Guide'],
      stats: [['20+', 'projects tracked'], ['₹1.12 Cr', '2 BHK from'], ['EON · WTC', 'IT hubs nearby']],
    },
    content: `
<p>Kharadi is East Pune’s biggest employment hub. EON IT Park, the World Trade Center and a string of large office campuses bring thousands of professionals here every day, and that keeps demand for <strong>flats in Kharadi</strong> strong for both homebuyers and investors. This guide lists the <strong>new projects in Kharadi, Pune</strong> that we track on the <a href="/locations/kharadi">Mappingg Kharadi map</a>, with prices, BHK options, possession dates and MahaRERA numbers.</p>

<h2>Why buy a flat in Kharadi?</h2>
<ul>
  <li><strong>Walk-to-work potential:</strong> many projects are within a short drive of ${h.link(78, 'EON IT Park')} and the ${h.link(79, 'World Trade Center')}.</li>
  <li><strong>Steady rental demand</strong> from IT and corporate tenants, which matters if you are buying to invest.</li>
  <li><strong>Established social infrastructure:</strong> schools, hospitals, malls and the riverside stretch along Kharadi’s eastern edge.</li>
  <li><strong>Close to Mundhwa, Viman Nagar and Wagholi</strong>, so you can compare a wide range of budgets nearby. See our <a href="/blog/new-projects-in-mundhwa-pune">Mundhwa guide</a> for the neighbouring market.</li>
</ul>

${h.gallery([92, 81, 135, 184, 75, 87])}

<h2>2 &amp; 3 BHK projects in Kharadi under ₹1.8 Cr</h2>
<p>The entry point for new homes in Kharadi is a little over ₹1.1 Cr. ${h.link(135)} by Venkatesh Buildcon offers 2, 3 and 4 BHK homes, ${h.link(208)} has 2 and 3 BHK options, and ${h.link(75)} (2 and 3 BHK plus shops) sits on the Kharadi–Wadgaon Sheri side. ${h.link(184)} offers river-facing 3 BHK homes.</p>
${h.table([135, 75, 134, 208, 184], 'Kharadi projects under ₹1.8 Cr')}

<h2>Premium 3, 4 &amp; 4.5 BHK homes in Kharadi</h2>
<p>For larger homes, ${h.link(92)} and ${h.link(226)} cover the 3–4.5 BHK segment from just under ₹2 Cr, while ${h.link(81)} offers 3.5 and 4.5 BHK residences that are nearing possession. ${h.link(84)} offers villas by invitation only. In Upper Kharadi, ${h.link(87)} starts at around ₹2.25 Cr with a 25x4 payment plan.</p>
${h.table([92, 226, 87, 81, 84], 'Premium projects in Kharadi')}

<h2>Commercial &amp; office space in Kharadi</h2>
<p>Kharadi’s offices are what drive its housing demand. On the map you can see ${h.link(78)}, ${h.link(91)}, the ${h.link(79)}, ${h.link(88)} and ${h.link(89)}. Browse all <a href="/property/commercial">commercial projects</a> to compare.</p>

<h2>Things to check before booking in Kharadi</h2>
<ol>
  <li><strong>Which side of Kharadi?</strong> Central Kharadi, the riverside, Upper Kharadi and the Wadgaon Sheri side have very different commutes. Check each project on the <a href="/map">live map</a>.</li>
  <li><strong>MahaRERA registration and possession date.</strong> Match the brochure’s date with the date on MahaRERA. Our guide shows <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
  <li><strong>Carpet area and loading.</strong> Compare price per sq ft on carpet area only.</li>
  <li><strong>Peak-hour traffic</strong> on Nagar Road and the Kharadi bypass.</li>
</ol>

<h2>FAQs: Buying property in Kharadi</h2>
<h3>What is the price of a 2 BHK in Kharadi?</h3>
<p>Among the projects on our map, new 2 BHK homes in Kharadi start at around ₹1.12–1.26 Cr (for example ${h.link(135)} and ${h.link(208)}).</p>
<h3>Is Kharadi good for investment in 2026?</h3>
<p>Kharadi’s large office base supports rental demand and resale. Compare possession dates, the developer’s track record and the exact micro-location before you decide. Our <a href="/blog/best-areas-to-buy-property-in-pune">Pune locality comparison</a> puts Kharadi side by side with other areas.</p>
<h3>Which developers are building in Kharadi?</h3>
<p>Panchshil Realty, Majestique Landmark, Mantra Properties, Marvel Realtors, Lodha, Venkatesh Buildcon, Duville Estate and SSPL, among others. See the <a href="/developers">developers page</a>.</p>

<blockquote>Prices, configurations and possession dates are as listed on Mappingg in October 2026 and may change. Always confirm with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function reraArticle(h) {
  return {
    slug: 'how-to-check-maharera-registration-number',
    title: 'How to Check a MahaRERA Registration Number Before You Buy (2026 Guide)',
    seo_title: 'How to Check MahaRERA Registration Number (2026)',
    seo_description:
      'Step-by-step guide to verifying a MahaRERA project registration number — what the number means, what to check on the MahaRERA website, and red flags to watch for.',
    excerpt:
      'A MahaRERA number is the single most important check before booking a flat in Maharashtra. Here is how to read it, verify it on the MahaRERA website and spot red flags.',
    tags: ['MahaRERA', 'RERA', 'Home Buying Guide', 'Pune', 'Maharashtra'],
    cover: {
      theme: 'forest',
      kicker: 'Buyer’s guide',
      lines: ['How to Check a', 'MahaRERA Number', 'Before You Buy'],
      stats: [['5 min', 'to verify'], ['7', 'checks to run'], ['Free', 'on MahaRERA']],
    },
    content: `
<p>Before you pay a booking amount for any under-construction flat in Maharashtra, you should <strong>check the project’s MahaRERA registration number</strong>. It takes five minutes and tells you whether the project is legally registered, who the promoter is, what was approved and when the developer has committed to finish. This guide explains how to read a MahaRERA number, how to verify it, and what to look for.</p>

<h2>What is MahaRERA?</h2>
<p>MahaRERA is the Maharashtra Real Estate Regulatory Authority, set up under the Real Estate (Regulation and Development) Act, 2016 (RERA). Under the Act, most new projects (generally those on more than 500 sq m of land or with more than eight apartments) must be registered before they are advertised or sold. Developers must also keep 70% of the money collected from buyers in a separate account for that project. Real estate agents have to register too.</p>

<h2>What does a MahaRERA number look like?</h2>
<ul>
  <li><strong>Older project numbers</strong> start with <code>P</code> followed by 11 digits, for example ${h.link(16)} (<code>P52100053239</code>).</li>
  <li><strong>Newer project numbers</strong> on our map are longer and start with two letters. In our data, <code>PR</code> numbers belong to residential projects (for example ${h.link(17)}, <code>PR1260002500852</code>), <code>PC</code> to commercial projects (${h.link(3)}, <code>PC1260002500325</code>) and <code>PM</code> to mixed-use projects (${h.link(4)}, <code>PM1260002501385</code>).</li>
  <li><strong>Agent numbers</strong> start with <code>A</code>. They belong to a broker or advisory firm, not a project, so don’t mistake one for a project registration.</li>
</ul>
<p>Large projects are often registered in phases or by tower, so one project can have several MahaRERA numbers. Make sure the number matches <em>your</em> tower or phase.</p>

<h2>How to check a MahaRERA number: step by step</h2>
<ol>
  <li><strong>Get the number from the developer.</strong> It must be printed on every advertisement and brochure, and newer adverts also carry a MahaRERA QR code you can scan.</li>
  <li><strong>Open the official MahaRERA website</strong> (maharera.maharashtra.gov.in) and go to the search for registered projects.</li>
  <li><strong>Search by registration number</strong> (or by project name and district) and open the project’s details.</li>
  <li><strong>Match the details</strong> against what the sales team told you, using the checklist below.</li>
</ol>

<h2>What to check on the MahaRERA project page</h2>
<div class="table-scroll"><table>
<caption>MahaRERA verification checklist</caption>
<thead><tr><th>Check</th><th>Why it matters</th></tr></thead>
<tbody>
<tr><td>Promoter name</td><td>Should match the company on your booking form and agreement.</td></tr>
<tr><td>Proposed completion date</td><td>This is the legally committed date. It is often later than the brochure date.</td></tr>
<tr><td>Extensions</td><td>Repeated extensions can signal delays.</td></tr>
<tr><td>Approved plans &amp; carpet areas</td><td>Your flat’s carpet area should match the registered unit type.</td></tr>
<tr><td>Project / tower covered</td><td>Confirm your tower or phase is part of this registration.</td></tr>
<tr><td>Progress updates</td><td>Shows how far construction has actually reached.</td></tr>
<tr><td>Complaints &amp; litigation</td><td>Check for open complaints or cases against the project.</td></tr>
</tbody></table></div>

<h2>Red flags</h2>
<ul>
  <li>No MahaRERA number on adverts, or “registration applied for” when you are being asked to pay.</li>
  <li>The number belongs to a different project, tower or promoter.</li>
  <li>The completion date on MahaRERA is much later than the one you were promised.</li>
  <li>Pressure to pay large sums before signing a registered agreement for sale.</li>
</ul>

<h2>See RERA numbers on the map</h2>
<p>Mappingg shows the MahaRERA number on each <a href="/projects">project page</a> wherever the developer has shared it, alongside the project’s location, configuration, price and possession timeline. Browse projects by area, for example <a href="/blog/new-projects-in-mundhwa-pune">Mundhwa</a> or <a href="/blog/new-projects-in-kharadi-pune">Kharadi</a>, or compare <a href="/blog/best-areas-to-buy-property-in-pune">the best areas to buy in Pune</a>.</p>

<h2>FAQs</h2>
<h3>Is it safe to buy a flat without a MahaRERA number?</h3>
<p>For a project that is required to register, no. Without registration you lose the protections RERA gives buyers, such as a committed completion date and a separate project account.</p>
<h3>Can one project have more than one MahaRERA number?</h3>
<p>Yes. Phases or towers are often registered separately, so check the number for your specific tower.</p>
<h3>Do ready-to-move flats need a RERA number?</h3>
<p>Projects that received their completion or occupancy certificate before RERA came into force may not have one. For anything still under construction, ask for the number.</p>

<blockquote>This guide is general information, not legal advice. For a specific purchase, verify every detail on the official MahaRERA website and consult a property lawyer.</blockquote>
`,
  };
}

function westPuneArticle(h) {
  return {
    slug: 'new-projects-in-hinjewadi-baner-balewadi-pune',
    title: 'New Projects in Hinjewadi, Baner, Balewadi & Tathawade (2026): West Pune Price Guide',
    seo_title: 'New Projects in Hinjewadi, Baner & Balewadi 2026',
    seo_description:
      'New flats in West Pune’s IT belt — Hinjewadi, Baner, Balewadi, Tathawade, Wakad & Mahalunge. 2, 3 & 4 BHK from ₹74 Lacs, with possession dates and MahaRERA numbers.',
    excerpt:
      'Working in Hinjewadi or Baner? Every new project we track across West Pune’s IT belt — Hinjewadi, Baner, Balewadi, Tathawade, Wakad, Sus and Mahalunge — sorted by budget.',
    tags: ['Hinjewadi', 'Baner', 'Balewadi', 'West Pune', 'New Projects'],
    cover: {
      theme: 'sunrise',
      kicker: 'West Pune guide',
      lines: ['New Projects in', 'Hinjewadi, Baner', '& Balewadi 2026'],
      stats: [['20+', 'projects tracked'], ['₹74 L', 'starting price'], ['2–4.5 BHK', 'configurations']],
    },
    content: `
<p>West Pune’s IT belt runs from <strong>Rajiv Gandhi Infotech Park in Hinjewadi</strong> through Wakad and Tathawade to Baner, Balewadi and Aundh. It’s where many of Pune’s tech professionals work, and the area has some of the city’s biggest new launches. This guide lists every <strong>new project in Hinjewadi, Baner, Balewadi and Tathawade</strong> that we track on the <a href="/map">Mappingg live map</a>, sorted by budget, with BHK options, possession dates and MahaRERA numbers.</p>

<h2>Why buy in West Pune?</h2>
<ul>
  <li><strong>Short commute to IT jobs:</strong> Hinjewadi Phases 1–3, Baner and Balewadi are all office hubs, so homes here rarely struggle to find tenants.</li>
  <li><strong>Large townships:</strong> the 105-acre Krisala Hiranandani township in ${h.loc('Hinjewadi')} and Mahindra’s ${h.link(198)} in ${h.loc('Mahalunge')} come with schools, retail and open spaces built in.</li>
  <li><strong>Metro and highway access:</strong> the Hinjewadi–Shivajinagar metro line and the Mumbai–Bengaluru highway connect the belt to the rest of the city.</li>
  <li><strong>Every budget:</strong> from 2 BHKs under ₹1 Cr in Hinjewadi, Sus and Tathawade to 4.5 BHK residences in Baner and Aundh.</li>
</ul>

${h.gallery([204, 182, 201, 217, 198, 202])}

<h2>West Pune projects under ₹1 Cr</h2>
<p>The best entry points are in the townships. ${h.link(204)} and the upcoming ${h.link(206)} in the Krisala Hiranandani township start at ₹82–85 Lacs, and ${h.link(203)} offers 2, 3 and 3.5 BHK homes in central Hinjewadi. ${h.link(199)} in ${h.loc('Sus')} starts at about ₹74 Lacs, and ${h.link(202)} in ${h.loc('Tathawade')} is IGBC Gold certified.</p>
${h.table([199, 204, 206, 198, 203, 202, 231], 'West Pune projects starting under ₹1 Cr')}

<h2>2 &amp; 3 BHK projects from ₹1 Cr to ₹2 Cr</h2>
<p>This is where most buyers in West Pune land. Lodha’s ${h.link(182)} and ${h.link(166)} in Hinjewadi, ${h.link(201)} in ${h.loc('Baner')}, and ${h.link(200)} and ${h.link(230)} in ${h.loc('Balewadi')} all start between ₹1 Cr and ₹1.45 Cr. In Wakad, ${h.link(246)} has just six flats per floor and a metro station within walking distance.</p>
${h.table([201, 230, 182, 200, 232, 246, 166, 217], 'West Pune projects from ₹1 Cr to ₹2 Cr')}

<h2>Premium 3, 4 &amp; 4.5 BHK homes</h2>
<p>For bigger homes, ${h.link(205)} in the Hiranandani township offers 3 BHK, 4 BHK and duplex options, and Majestique’s ${h.link(216)} in Balewadi starts at about ₹1.88 Cr. At the top end, ${h.link(215)} in Baner, ${h.link(162)} in Balewadi and ${h.link(181)} in ${h.loc('Aundh')} are 4 and 4.5 BHK residences.</p>
${h.table([205, 216, 215, 162, 181], 'Premium projects in West Pune')}

<h2>Which West Pune locality suits you?</h2>
<div class="table-scroll"><table>
<caption>West Pune localities compared</caption>
<thead><tr><th>Locality</th><th>Best for</th><th>Projects to look at</th></tr></thead>
<tbody>
<tr><td>${h.loc('Hinjewadi')}</td><td>Walk-to-work, townships, first homes</td><td>${h.link(204)}, ${h.link(203)}, ${h.link(182)}</td></tr>
<tr><td>${h.loc('Tathawade')} &amp; ${h.loc('Wakad')}</td><td>Value 2/3 BHK between Hinjewadi and the highway</td><td>${h.link(202)}, ${h.link(231)}, ${h.link(246)}</td></tr>
<tr><td>${h.loc('Balewadi')}</td><td>Upgraders, Balewadi High Street, sports complex</td><td>${h.link(200)}, ${h.link(230)}, ${h.link(217)}</td></tr>
<tr><td>${h.loc('Baner')} &amp; ${h.loc('Aundh')}</td><td>Established neighbourhoods, larger homes</td><td>${h.link(201)}, ${h.link(215)}, ${h.link(181)}</td></tr>
<tr><td>${h.loc('Mahalunge')} &amp; ${h.loc('Sus')}</td><td>Newer, greener pockets with lower entry prices</td><td>${h.link(198)}, ${h.link(199)}</td></tr>
</tbody></table></div>

<h2>Before you book in West Pune</h2>
<ol>
  <li><strong>Check which Hinjewadi phase you’ll commute to.</strong> Traffic between Phase 1, Phase 3 and Wakad can add a lot of time at peak hours. Look at the project on the <a href="/map">live map</a> alongside the roads and the metro line.</li>
  <li><strong>Read the township’s phasing.</strong> In large townships, amenities are often delivered in phases. Ask which ones will be ready when you get possession.</li>
  <li><strong>Verify the MahaRERA registration</strong> for your specific tower. Our guide shows <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
  <li><strong>Compare carpet areas,</strong> not super built-up areas, when you compare prices across projects.</li>
</ol>

<h2>FAQs: Buying in Hinjewadi, Baner &amp; Balewadi</h2>
<h3>What is the cheapest new 2 BHK near Hinjewadi?</h3>
<p>Among the projects on our map, ${h.link(199)} in Sus (from about ₹74 Lacs), ${h.link(204)} in Hinjewadi (from ₹82 Lacs) and ${h.link(198)} in Mahalunge (from ₹90 Lacs) are the lowest starting prices in the belt.</p>
<h3>Is Baner or Balewadi better for a family home?</h3>
<p>Both are established, with good schools and retail. Balewadi has newer high-rise supply around Balewadi High Street. Baner has more standalone and boutique buildings, such as ${h.link(201)}. Compare both on the <a href="/map">map</a> by commute and budget.</p>
<h3>Which projects in West Pune are close to possession?</h3>
<p>${h.link(181)} (November 2026) and ${h.link(230)}, ${h.link(231)} and ${h.link(232)} (December 2026) have the nearest possession dates among the projects listed here.</p>

<p>Comparing West Pune with East Pune? Read our guides to <a href="/blog/new-projects-in-kharadi-pune">Kharadi</a>, <a href="/blog/new-projects-in-east-pune-hadapsar-viman-nagar-lohegaon">Hadapsar, Viman Nagar &amp; Lohegaon</a> and the <a href="/blog/best-areas-to-buy-property-in-pune">best areas to buy in Pune</a>.</p>

<blockquote>Prices, configurations and possession dates are as listed on Mappingg in October 2026 and may change. Always confirm with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function pcmcArticle(h) {
  return {
    slug: 'new-projects-in-pimpri-chinchwad-pcmc',
    title: 'New Projects in Pimpri-Chinchwad (PCMC) 2026: Ravet, Pimple Saudagar, Chikhali & More',
    seo_title: 'New Projects in Pimpri-Chinchwad (PCMC) 2026',
    seo_description:
      'New flats in Pimpri-Chinchwad — Ravet, Pimple Saudagar, Chikhali, Thergaon, Moshi, Charholi & Dapodi. 1, 2 & 3 BHK from ₹30 Lacs, with MahaRERA numbers and possession dates.',
    excerpt:
      'PCMC has some of the best-value homes in the Pune region. Here are the new projects we track in Ravet, Pimple Saudagar, Chikhali, Thergaon, Moshi, Charholi, Dudulgaon and Dapodi.',
    tags: ['PCMC', 'Pimpri-Chinchwad', 'Ravet', 'Pimple Saudagar', 'Affordable Homes'],
    cover: {
      theme: 'metro',
      kicker: 'PCMC guide',
      lines: ['New Projects in', 'Pimpri-Chinchwad', 'PCMC 2026 Guide'],
      stats: [['15+', 'projects tracked'], ['₹30 L', 'starting price'], ['1–4 BHK', 'configurations']],
    },
    content: `
<p><strong>Pimpri-Chinchwad (PCMC)</strong> is Pune’s twin city and one of the region’s fastest-growing housing markets. It has the auto and manufacturing belt, quick access to Hinjewadi, the Pune metro, and some of the <strong>most affordable new flats</strong> in the Pune region. This guide lists the new projects we track in PCMC’s localities, sorted by budget, with BHK options, possession dates and MahaRERA numbers.</p>

<h2>Why buy in Pimpri-Chinchwad?</h2>
<ul>
  <li><strong>Lower prices than Pune city:</strong> new 1 and 2 BHK homes start from about ₹30 Lacs in Chikhali, well below most of Pune.</li>
  <li><strong>Metro connectivity:</strong> the PCMC–Swargate metro line runs through Pimpri, Chinchwad and Dapodi, and several projects advertise metro stations within a few minutes.</li>
  <li><strong>Close to Hinjewadi:</strong> Ravet, Thergaon and Pimple Saudagar are a short drive from Rajiv Gandhi Infotech Park, which makes them popular with IT professionals.</li>
  <li><strong>Planned growth:</strong> PCMC is a well-planned municipal corporation with wide roads, parks and the Pradhikaran sectors.</li>
</ul>

<h2>Affordable 1 &amp; 2 BHK flats under ₹60 Lacs</h2>
<p>${h.loc('Chikhali')} has the lowest prices on our map. ${h.link(244)} offers 1 and 2 BHK homes from ₹30 Lacs with possession due in December 2026, and ${h.link(240)} is a low-density, road-touch project from ₹35 Lacs.</p>
${h.table([244, 240], 'PCMC projects under ₹60 Lacs')}

<h2>2 &amp; 3 BHK projects from ₹60 Lacs to ₹1.2 Cr</h2>
<p>Most PCMC buyers shop in this band. ${h.link(249)} in Dudulgaon has a dedicated 2,000 sq ft amenity area for women, ${h.link(251)} in ${h.loc('DAPODI', 'Dapodi')} is a few minutes from the railway and metro stations, and ${h.link(241)} in ${h.loc('CHARHOLI', 'Charholi')} offers 2 and 3 BHK homes. ${h.link(242)} sits in the centre of ${h.loc('MOSHI', 'Moshi')}, and ${h.link(238)} in ${h.loc('Ravet')} has amenities on the 17th floor.</p>
${h.table([249, 251, 241, 242, 238, 248], 'PCMC projects from ₹60 Lacs to ₹1.2 Cr')}

<h2>Mid-premium &amp; large homes</h2>
<p>For bigger homes, ${h.link(228)} and ${h.link(255)} in ${h.loc('Thergaon')} are low-density projects with large carpet areas, and ${h.link(247)} in ${h.loc('Pimple Saudgar', 'Pimple Saudagar')} is surrounded by defence greenery. ${h.link(236)} is a rare <strong>ready-to-move</strong> 3 and 4 BHK option in Pimple Saudagar. Near the Akurdi metro station, ${h.link(227)} offers 3, 4 and 4.5 BHK homes from ₹1.63 Cr.</p>
${h.table([228, 247, 255, 236], 'Larger homes in PCMC')}

<h2>Shops &amp; offices in PCMC</h2>
<p>Investors can look at ${h.link(61)}, an office project, or the shops at ${h.link(243)} in ${h.loc('Sanghvi', 'Sangvi')}, which have main-road visibility. Browse all <a href="/property/commercial">commercial projects</a> to compare.</p>

<h2>Things to check before booking in PCMC</h2>
<ol>
  <li><strong>Distance to the metro and the highway.</strong> Check the walk to the nearest station on the <a href="/map">live map</a>, not just the brochure’s “minutes away”.</li>
  <li><strong>Water supply and road access,</strong> especially in fast-growing pockets like Chikhali, Moshi and Charholi.</li>
  <li><strong>The MahaRERA number for your tower.</strong> Several projects here have more than one registration. Here’s <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
  <li><strong>The real possession date.</strong> Match the brochure date with the MahaRERA completion date.</li>
</ol>

<h2>FAQs: Buying property in PCMC</h2>
<h3>Where can I buy a flat in PCMC under ₹50 Lacs?</h3>
<p>Among the projects on our map, ${h.link(244)} (from ₹30 Lacs) and ${h.link(240)} (from ₹35 Lacs) in Chikhali are the options under ₹50 Lacs.</p>
<h3>Is PCMC good for investment?</h3>
<p>PCMC combines lower entry prices with metro connectivity and access to Hinjewadi, so it suits first-time buyers and rental investors. Compare the micro-location and the developer’s track record before you book.</p>
<h3>Are there ready-to-move flats in PCMC?</h3>
<p>Yes. ${h.link(236)} in Pimple Saudagar has completed possession. Read our guide to <a href="/blog/ready-to-move-vs-under-construction-flats-pune">ready-to-move vs under-construction flats</a> to decide which suits you.</p>

<p>Also near PCMC: <a href="/blog/new-projects-in-hinjewadi-baner-balewadi-pune">new projects in Hinjewadi, Baner, Balewadi &amp; Tathawade</a>.</p>

<blockquote>Prices, configurations and possession dates are as listed on Mappingg in October 2026 and may change. Always confirm with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function eastPuneArticle(h) {
  return {
    slug: 'new-projects-in-east-pune-hadapsar-viman-nagar-lohegaon',
    title: 'New Projects in East Pune (2026): Hadapsar, Viman Nagar, Lohegaon, Kalyani Nagar & Koregaon Park',
    seo_title: 'New Projects in Hadapsar, Viman Nagar & Lohegaon 2026',
    seo_description:
      'New flats in East Pune beyond Kharadi — Hadapsar, Magarpatta, Viman Nagar, Lohegaon, Kalyani Nagar, Koregaon Park & Undri. From ₹45 Lacs to ultra-luxury, with RERA details.',
    excerpt:
      'From ₹45 Lacs starter homes in Hadapsar to luxury residences in Koregaon Park and Kalyani Nagar — every new project we track in East Pune, beyond Kharadi and Mundhwa.',
    tags: ['Hadapsar', 'Viman Nagar', 'Lohegaon', 'Kalyani Nagar', 'East Pune'],
    cover: {
      theme: 'sky',
      kicker: 'East Pune guide',
      lines: ['New Projects in', 'Hadapsar, Viman', 'Nagar & Lohegaon'],
      stats: [['25+', 'projects tracked'], ['₹45 L', 'starting price'], ['Airport', 'next door']],
    },
    content: `
<p>East Pune is more than Kharadi and Mundhwa. Around them sit <strong>Hadapsar and Magarpatta</strong> in the south, <strong>Viman Nagar and Lohegaon</strong> by the airport, and the established luxury neighbourhoods of <strong>Kalyani Nagar and Koregaon Park</strong>. Further south-east, Undri, NIBM and Mohammadwadi offer some of the city’s most affordable new homes. This guide lists the <strong>new projects in East Pune</strong> that we track on the <a href="/map">live map</a>, locality by locality.</p>

<p>Looking for Kharadi or Mundhwa? They have their own guides: <a href="/blog/new-projects-in-kharadi-pune">new projects in Kharadi</a> and <a href="/blog/new-projects-in-mundhwa-pune">new projects in Mundhwa</a>.</p>

${h.gallery([221, 210, 136, 194, 118, 211])}

<h2>Hadapsar &amp; Magarpatta: from starter homes to ready 3.5 BHKs</h2>
<p>${h.loc('Hadapsar')} has the widest price range in East Pune. ${h.link(221)} offers 1 and 2 BHK homes from ₹44.99 Lacs, and ${h.link(210)} has 2 and 3 BHKs from ₹66 Lacs. ${h.link(114)} is nearing possession, and ${h.link(93)} has 3.5 BHK homes with ready possession. Inside ${h.loc('Magarpatta')}, ${h.link(47)} offers 2 and 3 BHK homes, and ${h.link(113)} by Shapoorji Pallonji is in nearby ${h.loc('Manjri')}.</p>
${h.table([221, 210, 114, 47, 113, 93], 'New projects in Hadapsar, Magarpatta & Manjri')}

<h2>Viman Nagar, Lohegaon &amp; Dhanori: close to the airport</h2>
<p>${h.loc('Lohegaon')} is the most affordable airport-side market. ${h.link(233)} and ${h.link(234)} start at about ₹65 Lacs, and the upcoming ${h.link(256)} offers airport-facing flats with an infinity pool. ${h.link(165)} in ${h.loc('Dhanori')} starts at ₹81 Lacs. In ${h.loc('Viman Nagar')}, ${h.link(136)} (5 minutes from the airport) and the IGBC Platinum-certified ${h.link(101)} are larger 3.5 and 4.5 BHK homes.</p>
${h.table([233, 234, 256, 165, 136, 101], 'New projects near Pune Airport')}

<h2>Kalyani Nagar &amp; Koregaon Park: established luxury</h2>
<p>${h.loc('Koregaon Park')} and ${h.loc('Kalyani Nagar')} are East Pune’s most established addresses. ${h.link(164)} in Koregaon Park starts at ₹1.2 Cr and is nearing possession. For larger homes, look at ${h.link(194)} (a low-density 3 and 4 BHK project), ${h.link(103)} (with duplexes and penthouses), ${h.link(38)} and ${h.link(118)}. ${h.link(197)} by Panchshil is the top of the market.</p>
${h.table([164, 194, 103, 38, 118], 'Luxury projects in Kalyani Nagar & Koregaon Park')}

<h2>Undri, NIBM &amp; Mohammadwadi: value in the south-east</h2>
<p>Families who want quieter, greener surroundings near good schools look south-east. ${h.link(211)} in ${h.loc('Undri')} and ${h.link(212)} in ${h.loc('Mohammadwadi')} start in the ₹62–68 Lacs range, and ${h.link(235)} in ${h.loc('NIBM')} is due for possession in December 2026.</p>
${h.table([211, 212, 235], 'New projects in Undri, NIBM & Mohammadwadi')}

<h2>Choosing the right part of East Pune</h2>
<ol>
  <li><strong>Work in Magarpatta or Hadapsar?</strong> Hadapsar, Manjri, Undri and NIBM keep your commute short.</li>
  <li><strong>Fly often or work near the airport?</strong> Viman Nagar, Lohegaon and Dhanori are the closest.</li>
  <li><strong>Want an established neighbourhood?</strong> Koregaon Park and Kalyani Nagar have the most mature social infrastructure, at a premium.</li>
  <li><strong>Always verify MahaRERA details.</strong> Here’s <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
</ol>

<h2>FAQs: Buying in East Pune</h2>
<h3>What is the cheapest new flat in East Pune?</h3>
<p>Among the projects on our map, ${h.link(221)} in Hadapsar starts at ₹44.99 Lacs, followed by ${h.link(211)} in Undri and ${h.link(233)} in Lohegaon in the ₹62–65 Lacs range.</p>
<h3>Is Lohegaon a good place to buy?</h3>
<p>Lohegaon has low entry prices, airport proximity and the planned Ring Road nearby, which suits first-time buyers. Check flight-path noise and road access for the specific project before you book.</p>
<h3>Which East Pune projects are ready or nearly ready?</h3>
<p>${h.link(93)} in Hadapsar has ready possession, and ${h.link(114)} and ${h.link(164)} are nearing possession.</p>

<blockquote>Prices, configurations and possession dates are as listed on Mappingg in October 2026 and may change. Always confirm with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function readyVsUcArticle(h) {
  return {
    slug: 'ready-to-move-vs-under-construction-flats-pune',
    title: 'Ready-to-Move vs Under-Construction Flats in Pune: Which Should You Buy in 2026?',
    seo_title: 'Ready-to-Move vs Under-Construction Flats in Pune',
    seo_description:
      'Ready-to-move or under-construction? Compare price, GST, risk, rent savings and possession timelines for flats in Pune — with real projects in each category.',
    excerpt:
      'Ready-to-move flats cost more but carry less risk; under-construction flats are cheaper but you wait. Here’s how price, GST, rent and risk compare — with real Pune projects in each category.',
    tags: ['Home Buying Guide', 'Ready to Move', 'Under Construction', 'Pune', 'GST'],
    cover: {
      theme: 'ember',
      kicker: 'Buyer’s guide',
      lines: ['Ready-to-Move vs', 'Under-Construction', 'Which to Buy?'],
      stats: [['0%', 'GST on ready'], ['5%', 'GST on UC'], ['2–5 yrs', 'typical wait']],
    },
    content: `
<p>One of the first decisions every home buyer in Pune faces is whether to buy a <strong>ready-to-move flat</strong> or an <strong>under-construction flat</strong>. The choice affects how much you pay, how much tax you pay, how long you wait and how much risk you take. This guide compares the two side by side, with examples from the projects on the <a href="/map">Mappingg live map</a>.</p>

<h2>The quick comparison</h2>
<div class="table-scroll"><table>
<caption>Ready-to-move vs under-construction</caption>
<thead><tr><th>Factor</th><th>Ready-to-move</th><th>Under-construction</th></tr></thead>
<tbody>
<tr><td>Price</td><td>Usually higher</td><td>Usually lower, especially at launch</td></tr>
<tr><td>GST</td><td>None, once the occupancy certificate (OC) is issued</td><td>5% (1% for affordable housing), without input tax credit</td></tr>
<tr><td>What you see</td><td>The actual flat, view and neighbours</td><td>A sample flat and a brochure</td></tr>
<tr><td>Move-in / rent</td><td>Immediately; rent or EMI starts at once</td><td>Wait 2–5 years; you may pay rent and pre-EMI together</td></tr>
<tr><td>Risk</td><td>Low: the building is finished</td><td>Delay and specification risk</td></tr>
<tr><td>Payment</td><td>Large lump sum or full loan up front</td><td>Spread over construction stages</td></tr>
<tr><td>Choice of unit</td><td>Limited to what’s left</td><td>Wider choice of floor, view and layout</td></tr>
</tbody></table></div>
<p><small>GST rates are as in force in October 2026. Stamp duty and registration charges apply in both cases.</small></p>

<h2>When a ready-to-move flat makes sense</h2>
<ul>
  <li><strong>You’re paying rent today.</strong> Moving in immediately saves you from paying rent and an EMI at the same time.</li>
  <li><strong>You want certainty.</strong> You can check the actual flat, the light, the view, the water supply and the neighbours before you pay.</li>
  <li><strong>You want to avoid GST.</strong> A completed flat with an occupancy certificate attracts no GST, which can offset part of the higher price.</li>
</ul>
<p>Examples on our map include ${h.link(236)} in Pimple Saudagar (possession done), ${h.link(93)} in Hadapsar (ready possession), and projects nearing possession such as ${h.link(114)}, ${h.link(164)} and ${h.link(81)}.</p>
${h.table([236, 93, 114, 164, 81], 'Ready and nearly-ready projects in Pune')}

<h2>When an under-construction flat makes sense</h2>
<ul>
  <li><strong>You don’t need to move in soon,</strong> for example if you’re buying to invest or planning ahead.</li>
  <li><strong>You want a lower entry price</strong> and a payment plan spread over construction stages.</li>
  <li><strong>You want first pick</strong> of floor, view and layout.</li>
</ul>
<p>To reduce the wait, look at projects due within a year. Several on our map have December 2026 possession dates, such as ${h.link(244)} in Chikhali, ${h.link(233)} in Lohegaon, ${h.link(235)} in NIBM and ${h.link(231)} in Tathawade.</p>
${h.table([244, 233, 235, 231, 230, 228], 'Under-construction projects due in late 2026')}

<h2>How to reduce the risk of an under-construction flat</h2>
<ol>
  <li><strong>Buy only MahaRERA-registered projects,</strong> and check the RERA completion date, not just the brochure’s. Here’s <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
  <li><strong>Check the developer’s delivery record</strong> on their past projects. See the <a href="/developers">developers page</a>.</li>
  <li><strong>Look at construction progress</strong> in the quarterly updates on MahaRERA, and visit the site.</li>
  <li><strong>Prefer construction-linked payment plans,</strong> and read the cancellation and delay-compensation clauses in the agreement for sale.</li>
  <li><strong>Budget for rent and pre-EMI together</strong> until possession.</li>
</ol>

<h2>Checklist for a ready-to-move flat</h2>
<ul>
  <li>Ask for the <strong>occupancy certificate (OC)</strong>. Without it, the flat is not legally complete and GST may still apply.</li>
  <li>Check the <strong>society formation</strong> status, maintenance charges and any pending dues.</li>
  <li>Inspect for seepage, finishing quality and water pressure.</li>
  <li>For a resale flat, check the chain of title documents with a lawyer.</li>
</ul>

<h2>FAQs</h2>
<h3>Is GST charged on ready-to-move flats?</h3>
<p>No. GST does not apply to a flat sold after the occupancy certificate has been issued. Under-construction flats attract 5% GST (1% for affordable housing).</p>
<h3>Are under-construction flats cheaper?</h3>
<p>Usually, yes, especially at launch. But add GST, the rent you’ll keep paying until possession and the risk of delay before comparing.</p>
<h3>How do I find ready-to-move projects in Pune?</h3>
<p>Filter by status on the map, or browse <a href="/status/ready-to-move">ready-to-move</a>, <a href="/status/under-construction">under-construction</a> and <a href="/status/upcoming">upcoming</a> projects.</p>

<blockquote>This guide is general information, not tax or legal advice. Tax rates and project details can change, so confirm them with a professional, the developer and MahaRERA before you book.</blockquote>
`,
  };
}

function underOneCroreArticle(h) {
  return {
    slug: 'flats-under-1-crore-in-pune',
    title: 'Flats Under ₹1 Crore in Pune (2026): 1, 2 & 3 BHK New Projects by Budget',
    seo_title: 'Flats Under ₹1 Cr in Pune 2026: 2 & 3 BHK Projects',
    seo_description:
      'New flats in Pune under ₹1 crore — 1 & 2 BHK from ₹30 Lacs in Chikhali to 2 & 3 BHK under ₹1 Cr in Hinjewadi, Tathawade, NIBM & Mundhwa, with possession dates and MahaRERA numbers.',
    excerpt:
      'Buying your first home in Pune with a budget under ₹1 crore? Every new project on our map that starts below ₹1 Cr — sorted into under ₹50 Lacs, ₹50–75 Lacs and ₹75 Lacs–1 Cr — with locations, BHK options and possession dates.',
    tags: ['Pune', 'Flats Under 1 Crore', 'Affordable Homes', '2 BHK', 'First Home'],
    cover: {
      theme: 'morning',
      kicker: 'Budget guide',
      lines: ['Flats Under ₹1 Cr', 'in Pune: 2026', 'Budget Guide'],
      stats: [['30+', 'projects under ₹1 Cr'], ['₹30 L', 'lowest entry'], ['1–3 BHK', 'configurations']],
    },
    content: `
<p>A budget under <strong>₹1 crore</strong> still buys a new home in most parts of Pune, if you know where to look. On the <a href="/map">Mappingg live map</a> we track more than 30 new projects whose starting price is below ₹1 Cr, from 1 BHK homes around ₹30 Lacs in Pimpri-Chinchwad to 2 and 3 BHK homes in the Hinjewadi IT belt. This guide sorts them by budget so you can build a shortlist quickly.</p>

<h2>Where ₹1 crore goes furthest in Pune</h2>
<div class="table-scroll"><table>
<caption>What your budget buys, by area</caption>
<thead><tr><th>Budget</th><th>Where to look</th><th>Typical home</th></tr></thead>
<tbody>
<tr><td>Under ₹50 Lacs</td><td>Chikhali, Bopkhel, Hadapsar–Fursungi</td><td>1 BHK and compact 2 BHK</td></tr>
<tr><td>₹50–75 Lacs</td><td>Lohegaon, Undri, Ambegaon, Dapodi, Charholi, Dudulgaon, Sus</td><td>2 BHK, some 3 BHK</td></tr>
<tr><td>₹75 Lacs – ₹1 Cr</td><td>Hinjewadi, Tathawade, Mahalunge, NIBM, Dhanori, Mundhwa</td><td>Larger 2 BHK, entry 3 BHK</td></tr>
</tbody></table></div>
<p><small>Starting prices as listed on Mappingg in October 2026. Most projects have bigger homes above these prices.</small></p>

<h2>New flats under ₹50 Lacs</h2>
<p>The lowest entry prices on our map are in Pimpri-Chinchwad. ${h.link(244)} in ${h.loc('Chikhali')} offers 1 and 2 BHK homes from ₹30 Lacs with possession due in December 2026, and ${h.link(240)}, also in Chikhali, starts at ₹35 Lacs. On the east side, ${h.link(221)} in Hadapsar–Fursungi starts at ₹44.99 Lacs, and ${h.link(163)} near Khadki and Bopkhel starts at about ₹50 Lacs.</p>
${h.table([244, 240, 221, 163], 'New projects starting under ₹50 Lacs')}

<h2>2 BHK flats from ₹50 Lacs to ₹75 Lacs</h2>
<p>This is the sweet spot for first-time buyers. In the south-east, ${h.link(211)} in ${h.loc('Undri')}, ${h.link(212)} in Mohammadwadi and ${h.link(210)} in Handewadi start between ₹62 and ₹68 Lacs. Near the airport, ${h.link(233)} and ${h.link(234)} in ${h.loc('Lohegaon')} start at about ₹65 Lacs, and ${h.link(256)} is an upcoming project from ₹72.89 Lacs. In PCMC, look at ${h.link(249)} in Dudulgaon, ${h.link(251)} in Dapodi and ${h.link(241)} in Charholi. ${h.link(229)} in Ambegaon and ${h.link(111)} by Magarpatta Group in Loni Kalbhor round out the list.</p>
${h.gallery([211, 210, 233, 249, 241, 229])}
${h.table([211, 249, 233, 251, 229, 234, 210, 212, 241, 256, 111], '2 BHK projects from ₹50 Lacs to ₹75 Lacs')}

<h2>2 &amp; 3 BHK flats from ₹75 Lacs to ₹1 Crore</h2>
<p>With a little more budget, the IT belts open up. ${h.link(199)} in Sus starts at ₹74 Lacs, ${h.link(238)} in ${h.loc('Ravet')} at ₹75 Lacs and ${h.link(242)} in Moshi at ₹75 Lacs. In ${h.loc('Hinjewadi')}, the Krisala Hiranandani township has ${h.link(204)} from ₹82 Lacs and the upcoming ${h.link(206)} from ₹85 Lacs, and ${h.link(203)} starts at about ₹94 Lacs. ${h.link(198)} by Mahindra in Mahalunge and ${h.link(235)} in ${h.loc('NIBM')} both start at ₹90 Lacs, while ${h.link(202)} and ${h.link(231)} in ${h.loc('Tathawade')} and ${h.link(13)} in Mundhwa come in just under ₹1 Cr.</p>
${h.table([199, 238, 242, 245, 165, 204, 206, 198, 235, 202, 203, 231, 13], 'Projects from ₹75 Lacs to ₹1 Cr')}

<h2>Under ₹1 Cr and ready soon</h2>
<p>If you’re paying rent, a near-term possession date matters as much as the price. These projects on our map start under ₹1 Cr and are due by December 2026: ${h.link(245)} in Chinchwad (October 2026), ${h.link(244)} in Chikhali, ${h.link(233)} in Lohegaon, ${h.link(249)} in Dudulgaon, ${h.link(235)} in NIBM and ${h.link(231)} in Tathawade. Our guide to <a href="/blog/ready-to-move-vs-under-construction-flats-pune">ready-to-move vs under-construction flats</a> explains the trade-offs.</p>

<h2>How to stretch a ₹1 crore budget</h2>
<ol>
  <li><strong>Budget for the costs on top of the price.</strong> In Pune city, stamp duty, registration and GST can add about 12% to an under-construction flat. Read our guide to <a href="/blog/stamp-duty-registration-charges-pune">stamp duty, registration and hidden costs</a> before you fix your budget.</li>
  <li><strong>Compare carpet area, not super built-up area.</strong> Two “2 BHK” homes at the same price can differ by 100 sq ft or more of usable space.</li>
  <li><strong>Check the commute on a map.</strong> A cheaper flat that adds an hour a day to your commute may not be a saving. Open each project on the <a href="/map">live map</a> to see the roads and metro lines around it.</li>
  <li><strong>Look at the payment plan.</strong> Construction-linked plans spread the cost, but read the cancellation clauses.</li>
  <li><strong>Verify the MahaRERA number</strong> for your specific tower. Here’s <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
</ol>

<h2>FAQs: Flats under ₹1 crore in Pune</h2>
<h3>Can I buy a 2 BHK in Pune under ₹1 crore?</h3>
<p>Yes. Most of the projects in this guide offer 2 BHK homes under ₹1 Cr, from about ₹62 Lacs in Undri and Dudulgaon to about ₹82–94 Lacs in Hinjewadi and Tathawade.</p>
<h3>Which is the cheapest area to buy a new flat in Pune?</h3>
<p>Among the projects on our map, Chikhali in Pimpri-Chinchwad has the lowest starting prices (from ₹30 Lacs), followed by Hadapsar–Fursungi and Bopkhel.</p>
<h3>Can I get a 3 BHK under ₹1 crore in Pune?</h3>
<p>A few projects offer entry-level 3 BHK homes close to ₹1 Cr, mainly in Lohegaon, Undri, Charholi and Moshi. Ask the developer for the exact price of the 3 BHK unit, because the starting price is usually for the smallest home.</p>
<h3>Is it better to buy in East or West Pune on this budget?</h3>
<p>Choose the side closest to where you work. Our guide to the <a href="/blog/best-areas-to-buy-property-in-pune">best areas to buy property in Pune</a> compares the main localities.</p>

<blockquote>Prices, configurations and possession dates are as listed on Mappingg in October 2026 and may change. Always confirm with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function stampDutyArticle(h) {
  return {
    slug: 'stamp-duty-registration-charges-pune',
    title: 'Stamp Duty, Registration Charges & Hidden Costs of Buying a Flat in Pune (2026)',
    seo_title: 'Stamp Duty & Registration Charges in Pune 2026',
    seo_description:
      'Stamp duty in Pune is 7% in PMC & PCMC limits (6% for women), plus 1% registration capped at ₹30,000, GST on under-construction flats and other costs. Worked example for an ₹80 L flat.',
    excerpt:
      'The price on the brochure is not what you pay. Here is how stamp duty, metro cess, registration, GST, TDS and the smaller charges add up when you buy a flat in Pune, with a worked example.',
    tags: ['Stamp Duty', 'Registration Charges', 'Pune', 'Home Buying Guide', 'GST'],
    cover: {
      theme: 'slate',
      kicker: 'Buyer’s guide',
      lines: ['Stamp Duty &', 'Hidden Costs of', 'a Flat in Pune'],
      stats: [['7%', 'stamp duty'], ['₹30K', 'max registration'], ['≈12%', 'on top of price']],
    },
    content: `
<p>When you budget for a flat in Pune, the price on the brochure is only the start. On top of it you pay <strong>stamp duty</strong>, a <strong>registration fee</strong>, <strong>GST</strong> if the flat is under construction, and several smaller charges. Together they can add more than 10% to the cost. This guide explains each one, with a worked example, so there are no surprises on the day you register.</p>

<h2>Stamp duty in Pune (2026)</h2>
<p>Stamp duty is a state tax on the property document. Within Pune Municipal Corporation (PMC) and Pimpri-Chinchwad Municipal Corporation (PCMC) limits, it is made up of three parts:</p>
<div class="table-scroll"><table>
<caption>Stamp duty in PMC and PCMC limits</caption>
<thead><tr><th>Component</th><th>Men / joint with a man</th><th>Woman (sole owner)</th></tr></thead>
<tbody>
<tr><td>Stamp duty</td><td>5%</td><td>4%</td></tr>
<tr><td>Metro cess</td><td>1%</td><td>1%</td></tr>
<tr><td>Local body tax (LBT) surcharge</td><td>1%</td><td>1%</td></tr>
<tr><td><strong>Total</strong></td><td><strong>7%</strong></td><td><strong>6%</strong></td></tr>
</tbody></table></div>
<p>Three things to know:</p>
<ul>
  <li><strong>It is charged on the higher value.</strong> Stamp duty is worked out on the agreement value or the government’s ready reckoner value for that flat, whichever is higher.</li>
  <li><strong>The women’s concession</strong> applies to residential property bought in a woman’s name. Check the current conditions before you register, especially for joint ownership.</li>
  <li><strong>Outside city limits it is lower.</strong> In gram panchayat areas around Pune, the metro cess and LBT surcharge generally don’t apply.</li>
</ul>

<h2>Registration fee</h2>
<p>The registration fee is <strong>1% of the property value, capped at ₹30,000</strong>. For almost every new flat in Pune city, you’ll pay the full ₹30,000. You pay it when the agreement for sale is registered at the sub-registrar’s office.</p>

<h2>GST on under-construction flats</h2>
<div class="table-scroll"><table>
<caption>GST on residential flats</caption>
<thead><tr><th>Type of flat</th><th>GST</th></tr></thead>
<tbody>
<tr><td>Ready-to-move, with occupancy certificate (OC)</td><td>None</td></tr>
<tr><td>Under construction, affordable (up to ₹45 Lacs and up to 90 sq m carpet in Pune)</td><td>1%</td></tr>
<tr><td>Under construction, all others</td><td>5%</td></tr>
</tbody></table></div>
<p>GST is charged without input tax credit and is normally collected with each construction-linked instalment. Ask the developer whether the quoted price includes GST. Parking, club membership and other charges billed by the developer may attract GST separately.</p>

<h2>Worked example: an ₹80 Lacs flat in Pune city</h2>
<p>Take a 2 BHK in PMC limits with an agreement value of ₹80 Lacs, bought under construction by a man (or jointly with a man):</p>
<div class="table-scroll"><table>
<caption>What an ₹80 Lacs under-construction flat really costs</caption>
<thead><tr><th>Item</th><th>Amount</th></tr></thead>
<tbody>
<tr><td>Agreement value</td><td>₹80,00,000</td></tr>
<tr><td>Stamp duty, metro cess &amp; LBT (7%)</td><td>₹5,60,000</td></tr>
<tr><td>Registration fee (capped)</td><td>₹30,000</td></tr>
<tr><td>GST (5%)</td><td>₹4,00,000</td></tr>
<tr><td><strong>Total before other charges</strong></td><td><strong>₹89,90,000</strong></td></tr>
</tbody></table></div>
<p>If the flat is registered in a woman’s name alone, stamp duty falls to 6% (₹4,80,000), saving ₹80,000. If the same flat is ready to move with an OC, there is no GST, saving ₹4 Lacs.</p>

<h2>TDS: 1% you deduct, not an extra cost</h2>
<p>If the flat costs ₹50 Lacs or more, you must deduct <strong>1% TDS</strong> from each payment to the developer and deposit it with the Income Tax Department under the developer’s PAN. It isn’t an extra cost, because the developer gets credit for it, but forgetting it can lead to interest and penalties. On an ₹80 Lacs flat, the TDS is ₹80,000.</p>

<h2>The smaller costs buyers forget</h2>
<ul>
  <li><strong>Maintenance deposit:</strong> developers usually collect 12 to 24 months of maintenance in advance at possession.</li>
  <li><strong>Society formation and legal charges:</strong> often a fixed amount, collected at possession.</li>
  <li><strong>Electricity and water connections:</strong> meter and connection deposits.</li>
  <li><strong>Parking, floor rise and preferential location charges (PLC):</strong> check whether they are in the quoted price.</li>
  <li><strong>Home loan costs:</strong> processing fees, legal and valuation charges, and stamp duty on the loan agreement.</li>
  <li><strong>Brokerage</strong>, if you buy through a broker.</li>
  <li><strong>Interiors and furnishing</strong>, which many buyers leave out of the budget entirely.</li>
</ul>

<h2>How to keep the extra costs down</h2>
<ol>
  <li><strong>Ask for an all-inclusive cost sheet</strong> that shows the agreement value, GST, stamp duty, registration and every other charge before you pay the booking amount.</li>
  <li><strong>Consider registering in a woman’s name</strong> where it suits your family, to save 1% stamp duty.</li>
  <li><strong>Compare ready-to-move flats</strong>, which carry no GST. Our guide to <a href="/blog/ready-to-move-vs-under-construction-flats-pune">ready-to-move vs under-construction flats</a> explains when that makes sense.</li>
  <li><strong>Keep a buffer of 12–15% of the price</strong> for an under-construction flat in Pune city, or 7–10% for a ready one.</li>
</ol>
<p>Looking for homes that leave room in the budget? See our list of <a href="/blog/flats-under-1-crore-in-pune">flats under ₹1 crore in Pune</a>, and always <a href="/blog/how-to-check-maharera-registration-number">check the MahaRERA number</a> before you book.</p>

<h2>FAQs</h2>
<h3>What is the stamp duty in Pune in 2026?</h3>
<p>Within PMC and PCMC limits, it is 7% (5% stamp duty, 1% metro cess and 1% LBT surcharge). Women buying in their own name pay 6%.</p>
<h3>What are the registration charges in Pune?</h3>
<p>1% of the property value, capped at ₹30,000.</p>
<h3>Is stamp duty charged on the agreement value or the ready reckoner rate?</h3>
<p>On whichever is higher of the two.</p>
<h3>Can I include stamp duty in my home loan?</h3>
<p>Banks generally lend against the property value and don’t fund stamp duty and registration, so plan to pay them from your own savings.</p>

<blockquote>Rates are as reported for October 2026 and can change. This guide is general information, not legal or tax advice. Confirm the current rates on the IGR Maharashtra website or with a property lawyer before you register.</blockquote>
`,
  };
}

function threeBhkArticle(h) {
  return {
    slug: '3-bhk-flats-in-pune',
    title: '3 BHK Flats in Pune (2026): New Projects & Prices from ₹1 Cr to Luxury',
    seo_title: '3 BHK Flats in Pune 2026: New Projects & Prices',
    seo_description:
      'New 3 BHK flats in Pune from ₹99 Lacs — compare 3 & 4 BHK projects in Hinjewadi, Wakad, Kharadi, Mundhwa, Balewadi & Baner by price, possession date and MahaRERA number.',
    excerpt:
      'Upgrading to a 3 BHK in Pune? Every new 3 BHK project on our map sorted by budget — under ₹1.5 Cr, ₹1.5–2 Cr, ₹2–3 Cr and luxury — with locations, possession dates and MahaRERA numbers.',
    tags: ['3 BHK Flats in Pune', 'Pune', 'New Projects', '4 BHK', 'Luxury Apartments'],
    cover: {
      theme: 'golden',
      kicker: 'Budget guide',
      lines: ['3 BHK Flats', 'in Pune: 2026', 'Prices & Projects'],
      stats: [['40+', '3 BHK projects'], ['₹99 L', 'lowest entry'], ['3–5 BHK', 'configurations']],
    },
    content: `
<p>A <strong>3 BHK flat in Pune</strong> is the most popular choice for growing families and for buyers moving up from a 2 BHK. The extra bedroom works as a kids’ room, a guest room or a home office. On the <a href="/map">Mappingg live map</a> we track more than 40 new projects that offer 3 BHK homes, from about ₹99 Lacs in the Hinjewadi IT belt to ₹4 Cr+ residences in Koregaon Park and Kalyani Nagar. This guide sorts them by budget so you can see what your money buys.</p>

<h2>3 BHK prices in Pune at a glance</h2>
<div class="table-scroll"><table>
<caption>What a new 3 BHK costs, by budget</caption>
<thead><tr><th>Budget</th><th>Where to look</th><th>Typical home</th></tr></thead>
<tbody>
<tr><td>Under ₹1.5 Cr</td><td>Hinjewadi, PCMC Spine Road, Pradhikaran, Wakad, Manjri</td><td>Compact 3 BHK, around 900–1,100 sq ft carpet</td></tr>
<tr><td>₹1.5 – 2 Cr</td><td>Mundhwa, Kharadi, Thergaon, Mahalunge</td><td>Spacious 3 BHK in large gated communities</td></tr>
<tr><td>₹2 – 3 Cr</td><td>Balewadi, Upper Kharadi, Mundhwa, Pimple Saudagar</td><td>Large 3 BHK and entry 4 BHK</td></tr>
<tr><td>₹3.5 Cr+</td><td>Baner, Kalyani Nagar, Koregaon Park, Viman Nagar</td><td>3.5 / 4.5 BHK luxury residences</td></tr>
</tbody></table></div>
<p><small>Starting prices as listed on Mappingg in October 2026. The starting price is often for the smallest unit, so ask for the 3 BHK price specifically.</small></p>

<h2>3 BHK flats under ₹1.5 crore</h2>
<p>West Pune and Pimpri-Chinchwad give you the most space for the money. ${h.link(269)} in ${h.loc('Hinjewadi')} Phase 1 offers 3 and 4 BHK homes from ₹99 Lacs, and ${h.link(253)} on Spine Road is an all-3 BHK project from ₹1.1 Cr. ${h.link(237)} in Pradhikaran offers 3 BHK suites from ₹1.46 Cr, and ${h.link(246)} in Wakad starts at ₹1.3 Cr. On the east side, ${h.link(113)} by Shapoorji Pallonji in Manjri starts at ₹1.42 Cr.</p>
${h.table([269, 253, 246, 113, 237], '3 BHK projects under ₹1.5 Cr')}

<h2>3 BHK flats from ₹1.5 crore to ₹2 crore</h2>
<p>This band covers most of East Pune’s family homes. In Mundhwa, ${h.link(18)} starts at ₹1.55 Cr with a flexi payment plan and ${h.link(12)} at ₹1.71 Cr. In ${h.loc('Kharadi')}, ${h.link(184)} offers river-facing 3 BHK homes from ₹1.74 Cr and ${h.link(92)} starts at ₹1.84 Cr. In West Pune, ${h.link(205)} in the Krisala Hiranandani township, ${h.link(267)} in Mahalunge and ${h.link(255)} in Thergaon are worth a look.</p>
${h.gallery([18, 12, 184, 92, 205, 11])}
${h.table([18, 205, 267, 12, 255, 184, 11, 92], '3 BHK projects from ₹1.5 Cr to ₹2 Cr')}

<h2>Premium 3 &amp; 4 BHK flats from ₹2 crore to ₹3 crore</h2>
<p>With a larger budget you get bigger carpet areas, better views and more amenities. ${h.link(216)} near ${h.loc('Balewadi')} High Street starts at ₹1.88 Cr, ${h.link(226)} in Kharadi at ₹1.90 Cr and ${h.link(87)} in Upper Kharadi at ₹2.25 Cr. If you want to move in now, ${h.link(236)} in Pimple Saudagar is ready, with possession done. Mundhwa options include ${h.link(16)}, ${h.link(10)} and ${h.link(35)}.</p>
${h.table([216, 226, 236, 87, 16, 10, 35], 'Premium 3 & 4 BHK projects, ₹2–3 Cr')}

<h2>Luxury 3.5, 4 &amp; 4.5 BHK residences</h2>
<p>At the top end, Pune’s luxury market is concentrated in Baner, Koregaon Park, Kalyani Nagar and the Mundhwa–KP Annexe stretch. ${h.link(136)} in Viman Nagar starts at ₹3.72 Cr, ${h.link(215)} on Pan Card Club Road, Baner at ₹3.85 Cr, and ${h.link(194)} in Kalyani Nagar at ₹3.58 Cr. ${h.link(15)} by Panchshil and ${h.link(118)} in Koregaon Park start above ₹4.3 Cr.</p>
${h.gallery([15, 194, 215, 118, 136, 103])}
${h.table([194, 136, 215, 103, 15, 118], 'Luxury 3.5 – 4.5 BHK projects in Pune')}

<h2>What to check before you buy a 3 BHK</h2>
<ol>
  <li><strong>Carpet area, not super built-up.</strong> In Pune, a “3 BHK” can range from about 900 sq ft to over 1,500 sq ft of carpet area. Compare price per sq ft on carpet area only.</li>
  <li><strong>Room sizes and layout.</strong> Check that the third bedroom fits a bed and a wardrobe, and whether it has an attached bathroom.</li>
  <li><strong>Schools and commute.</strong> For a family home, the distance to schools matters as much as the distance to work. Open each project on the <a href="/map">live map</a> to see what’s around it.</li>
  <li><strong>Full cost, not just price.</strong> On a ₹1.8 Cr flat in Pune city, stamp duty alone is about ₹12.6 Lacs. Read our guide to <a href="/blog/stamp-duty-registration-charges-pune">stamp duty and hidden costs</a>, and see how a <a href="/blog/home-loan-emi-eligibility-pune">home loan EMI</a> fits your income.</li>
  <li><strong>MahaRERA registration</strong> for your specific tower and its possession date. Here’s <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
</ol>

<h2>FAQs: 3 BHK flats in Pune</h2>
<h3>What is the price of a new 3 BHK flat in Pune?</h3>
<p>Among the projects on our map, new 3 BHK homes start at about ₹99 Lacs to ₹1.3 Cr in Hinjewadi, Wakad and PCMC, ₹1.55–2 Cr in Mundhwa and Kharadi, and ₹3.5 Cr and above in Baner, Kalyani Nagar and Koregaon Park.</p>
<h3>Which is the best area to buy a 3 BHK in Pune?</h3>
<p>For value, Hinjewadi, Wakad and Tathawade. For East Pune IT jobs, Kharadi and Mundhwa. For premium living, Balewadi, Baner and Kalyani Nagar. Our guide to the <a href="/blog/best-areas-to-buy-property-in-pune">best areas to buy property in Pune</a> compares them in detail.</p>
<h3>Can I buy a 3 BHK in Pune under ₹1 crore?</h3>
<p>Only a few. ${h.link(269)} starts at ₹99 Lacs, and some projects in Lohegaon, Undri and Charholi have entry-level 3 BHK units close to ₹1 Cr. See our list of <a href="/blog/flats-under-1-crore-in-pune">flats under ₹1 crore in Pune</a>.</p>
<h3>Is a 3 BHK a good investment in Pune?</h3>
<p>3 BHK homes near IT hubs rent well to families and sharing professionals, and they are easier to resell to upgraders. Rental yield as a percentage is usually a little lower than on a 2 BHK, so buy a 3 BHK mainly if it suits your own family.</p>

<blockquote>Prices, configurations and possession dates are as listed on Mappingg in October 2026 and may change. Always confirm with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function homeLoanArticle(h) {
  return {
    slug: 'home-loan-emi-eligibility-pune',
    title: 'Home Loan for a Flat in Pune (2026): EMI, Eligibility, Down Payment & Documents',
    seo_title: 'Home Loan EMI & Eligibility Guide for Pune 2026',
    seo_description:
      'How much home loan can you get? EMI tables for ₹30 L to ₹1.5 Cr loans, down payment rules, eligibility by salary, documents and tax benefits — with real Pune flats as examples.',
    excerpt:
      'How big a home loan you can get, what the EMI will be, how much down payment you need and which documents to keep ready — explained with EMI tables and real Pune projects.',
    tags: ['Home Loan', 'EMI Calculator', 'Home Loan Eligibility', 'Pune', 'Home Buying Guide'],
    cover: {
      theme: 'mint',
      kicker: 'Buyer’s guide',
      lines: ['Home Loan EMI &', 'Eligibility for', 'a Flat in Pune'],
      stats: [['75–90%', 'loan-to-value'], ['₹868', 'EMI per lakh'], ['≈50%', 'of income max']],
    },
    content: `
<p>Most people buy their flat in Pune with a <strong>home loan</strong>. Before you pay a booking amount, you should know three numbers: how much the bank will lend you, how much you must pay yourself as a <strong>down payment</strong>, and what your monthly <strong>EMI</strong> will be. This guide explains each one with simple tables and real examples from the projects on the <a href="/map">Mappingg live map</a>.</p>

<h2>How much down payment do you need?</h2>
<p>Banks and housing finance companies don’t fund the full price of a flat. RBI rules cap the loan-to-value (LTV) ratio, so you pay the rest yourself:</p>
<div class="table-scroll"><table>
<caption>Maximum home loan as a share of the property value</caption>
<thead><tr><th>Loan amount</th><th>Maximum loan (LTV)</th><th>Your minimum down payment</th></tr></thead>
<tbody>
<tr><td>Up to ₹30 Lacs</td><td>90%</td><td>10%</td></tr>
<tr><td>₹30 Lacs – ₹75 Lacs</td><td>80%</td><td>20%</td></tr>
<tr><td>Above ₹75 Lacs</td><td>75%</td><td>25%</td></tr>
</tbody></table></div>
<p>Two things catch buyers out. First, the LTV is worked out on the property’s value, which generally <strong>excludes stamp duty and registration</strong>, so you pay those from savings too. Second, a lender can approve less than the maximum based on your income and credit score.</p>

<h2>Home loan EMI table</h2>
<p>Your EMI depends on the loan amount, the interest rate and the tenure. Here is the EMI at an illustrative rate of <strong>8.5% a year</strong>:</p>
<div class="table-scroll"><table>
<caption>Monthly EMI at 8.5% interest</caption>
<thead><tr><th>Loan amount</th><th>15 years</th><th>20 years</th><th>25 years</th><th>30 years</th></tr></thead>
<tbody>
<tr><td>₹30 Lacs</td><td>₹29,542</td><td>₹26,035</td><td>₹24,157</td><td>₹23,067</td></tr>
<tr><td>₹50 Lacs</td><td>₹49,237</td><td>₹43,391</td><td>₹40,261</td><td>₹38,446</td></tr>
<tr><td>₹60 Lacs</td><td>₹59,084</td><td>₹52,069</td><td>₹48,314</td><td>₹46,135</td></tr>
<tr><td>₹75 Lacs</td><td>₹73,855</td><td>₹65,087</td><td>₹60,392</td><td>₹57,669</td></tr>
<tr><td>₹1 Crore</td><td>₹98,474</td><td>₹86,782</td><td>₹80,523</td><td>₹76,891</td></tr>
<tr><td>₹1.5 Crore</td><td>₹1,47,711</td><td>₹1,30,173</td><td>₹1,20,784</td><td>₹1,15,337</td></tr>
</tbody></table></div>
<p><small>A quick rule of thumb: at 8.5% over 20 years, every ₹1 Lac of loan costs about ₹868 a month. Actual rates depend on the lender, your credit score and the RBI repo rate, so check current offers before you decide.</small></p>

<h3>How the interest rate changes your EMI</h3>
<p>On a ₹50 Lacs loan over 20 years, the EMI is ₹41,822 at 8%, ₹43,391 at 8.5%, ₹44,986 at 9% and ₹46,607 at 9.5%. Even half a percent makes a difference of about ₹1,600 a month, or nearly ₹4 Lacs over the life of the loan, so it pays to compare lenders.</p>

<h3>The true cost of a longer tenure</h3>
<p>A longer tenure lowers your EMI but raises the total interest. On a ₹50 Lacs loan at 8.5% for 20 years, you repay about ₹1.04 Cr in all, of which about ₹54 Lacs is interest. Making part-prepayments whenever you get a bonus is the simplest way to cut that.</p>

<h2>How much home loan can you get on your salary?</h2>
<p>Lenders usually let your total EMIs (including car loans and personal loans) take up to about <strong>50–60% of your net monthly income</strong>. This is called the FOIR (fixed obligations to income ratio). For example, with a take-home salary of ₹1 Lac a month and no other loans, a 50% FOIR allows an EMI of ₹50,000, which supports a loan of about <strong>₹57.6 Lacs</strong> over 20 years at 8.5%.</p>
<p>Ways to increase your eligibility:</p>
<ul>
  <li><strong>Add a co-applicant</strong>, such as an earning spouse or parent, so both incomes are counted.</li>
  <li><strong>Close small loans and card dues</strong> before you apply, to free up FOIR.</li>
  <li><strong>Choose a longer tenure</strong>, if your age allows it.</li>
  <li><strong>Keep your credit score high</strong>. A score above 750 usually gets you the best rates.</li>
</ul>

<h2>Example: the loan for real Pune flats</h2>
<p>Here is what it would take to buy some of the projects on our map at their starting price, with the maximum loan, a 20-year tenure and 8.5% interest:</p>
<div class="table-scroll"><table>
<caption>Down payment and EMI at the starting price</caption>
<thead><tr><th>Project</th><th>Starting price</th><th>Down payment</th><th>Loan</th><th>EMI (20 yrs)</th></tr></thead>
<tbody>
<tr><td>${h.link(204)}, Hinjewadi</td><td>₹82 Lacs</td><td>₹16.4 Lacs</td><td>₹65.6 Lacs</td><td>₹56,929</td></tr>
<tr><td>${h.link(235)}, NIBM</td><td>₹90 Lacs</td><td>₹18 Lacs</td><td>₹72 Lacs</td><td>₹62,483</td></tr>
<tr><td>${h.link(13)}, Mundhwa</td><td>₹98 Lacs</td><td>₹24.5 Lacs</td><td>₹73.5 Lacs</td><td>₹63,785</td></tr>
<tr><td>${h.link(18)}, Mundhwa</td><td>₹1.55 Cr</td><td>₹38.75 Lacs</td><td>₹1.16 Cr</td><td>₹1,00,884</td></tr>
</tbody></table></div>
<p><small>Down payments exclude stamp duty, registration and GST. At a 50% FOIR, these EMIs need a take-home income of roughly ₹1.14 Lacs, ₹1.25 Lacs, ₹1.28 Lacs and ₹2 Lacs a month respectively.</small></p>
<p>Notice that ${h.link(13, 'Ravima Newtown')} needs a much larger down payment than ${h.link(235, 'KP Supernova')} even though the price is only ₹8 Lacs higher: at 80% the loan would cross ₹75 Lacs, so the 75% limit applies. Looking for homes in a lower band? See our guide to <a href="/blog/flats-under-1-crore-in-pune">flats under ₹1 crore in Pune</a>.</p>

<h2>Home loans for under-construction flats</h2>
<ul>
  <li><strong>Staged disbursement:</strong> the bank pays the developer in instalments as construction progresses, not all at once.</li>
  <li><strong>Pre-EMI:</strong> until the full loan is disbursed, you can pay interest only on the amount released so far (pre-EMI), or start the full EMI straight away. Pre-EMI feels lighter, but it doesn’t reduce your principal.</li>
  <li><strong>Approved projects:</strong> banks often pre-approve large MahaRERA-registered projects, which makes the loan faster. Always <a href="/blog/how-to-check-maharera-registration-number">check the MahaRERA number</a> yourself as well.</li>
  <li><strong>Rent plus EMI:</strong> if you are renting, budget for both until possession. Our guide to <a href="/blog/ready-to-move-vs-under-construction-flats-pune">ready-to-move vs under-construction flats</a> explains the trade-off.</li>
</ul>

<h2>Documents you will need</h2>
<ul>
  <li><strong>KYC:</strong> PAN card and Aadhaar or passport for every applicant.</li>
  <li><strong>Income proof (salaried):</strong> the last 3–6 months’ salary slips, Form 16 and 6–12 months’ bank statements.</li>
  <li><strong>Income proof (self-employed):</strong> 2–3 years of income tax returns with computation, audited financials and business bank statements.</li>
  <li><strong>Property papers:</strong> the allotment letter or agreement for sale, the developer’s MahaRERA certificate, approved plans and the payment receipts.</li>
  <li><strong>For a resale flat:</strong> the chain of title documents, the society NOC and the occupancy certificate.</li>
</ul>

<h2>Tax benefits on a home loan</h2>
<p>Under the old tax regime, you can usually claim up to ₹2 Lacs a year of interest on a self-occupied home, and up to ₹1.5 Lacs of principal repayment within the overall 80C-style limit. Co-owners who are also co-borrowers can each claim their share. The new tax regime doesn’t allow these deductions for a self-occupied home. Tax law and section numbers have changed recently, so confirm what applies to you with a tax adviser.</p>

<h2>Tips to get the best home loan deal</h2>
<ol>
  <li><strong>Get a sanction letter before you book</strong>, so you know your exact budget.</li>
  <li><strong>Compare at least three lenders</strong> on the interest rate, processing fee and prepayment terms. Floating-rate loans to individuals carry no prepayment penalty.</li>
  <li><strong>Plan the extra costs.</strong> Stamp duty, registration and GST are paid from your own pocket. See our guide to <a href="/blog/stamp-duty-registration-charges-pune">stamp duty and hidden costs</a>.</li>
  <li><strong>Remember the 1% TDS</strong> on flats worth ₹50 Lacs or more, deducted from every payment to the developer, including bank disbursements.</li>
  <li><strong>Keep an emergency fund</strong> of at least six months of EMIs.</li>
</ol>

<h2>FAQs: Home loans in Pune</h2>
<h3>How much home loan can I get on a ₹1 lakh salary?</h3>
<p>With no other loans, roughly ₹55–60 Lacs over 20 years at about 8.5%, depending on the lender’s FOIR limit and your credit score. Adding an earning co-applicant can increase this.</p>
<h3>What is the EMI on a ₹50 lakh home loan?</h3>
<p>About ₹43,391 a month over 20 years at 8.5%, or ₹38,446 over 30 years.</p>
<h3>Can a bank fund 100% of the flat’s price?</h3>
<p>No. You must pay at least 10–25% as a down payment, depending on the loan size, plus stamp duty and registration.</p>
<h3>Is it better to choose a shorter or longer tenure?</h3>
<p>A shorter tenure saves interest but raises your EMI. Many buyers choose a longer tenure for a comfortable EMI and then prepay whenever they can.</p>

<blockquote>EMIs in this guide are illustrative, at 8.5% a year, and are not an offer of credit. Interest rates, lending rules and tax provisions change, so confirm the details with your lender and a tax adviser. Project prices are as listed on Mappingg in October 2026.</blockquote>
`,
  };
}

function twoBhkArticle(h) {
  return {
    slug: '2-bhk-flats-in-pune',
    title: '2 BHK Flats in Pune (2026): New Projects & Prices from ₹30 Lacs to ₹1.5 Cr',
    seo_title: '2 BHK Flats in Pune 2026: New Projects & Prices',
    seo_description:
      'New 2 BHK flats in Pune by budget — from ₹30 Lacs in Chikhali to premium 2 BHKs in Kharadi, Mundhwa & Hinjewadi, with possession dates and MahaRERA numbers.',
    excerpt:
      'The 2 BHK is Pune’s most popular home. Here is every new 2 BHK project on our map, sorted by budget from ₹30 Lacs to ₹1.5 Cr, with locations, possession dates and MahaRERA numbers.',
    tags: ['2 BHK Flats', 'Pune', 'New Projects', 'First Home', 'MahaRERA'],
    cover: {
      theme: 'sky',
      kicker: 'Budget guide',
      lines: ['2 BHK Flats in', 'Pune: 2026', 'Prices & Projects'],
      stats: [['50+', '2 BHK projects'], ['₹30 L', 'lowest entry'], ['₹1.5 Cr', 'premium band']],
    },
    content: `
<p>The <strong>2 BHK flat</strong> is the most popular home in Pune. It suits young couples, small families and investors, and it is the easiest size to rent out and resell. On the <a href="/map">Mappingg live map</a> more than 50 new projects in Pune offer 2 BHK homes, from about ₹30 Lacs in Pimpri-Chinchwad to premium 2 BHKs above ₹1.2 Cr near the IT hubs. This guide sorts them by budget so you can build your shortlist quickly.</p>

<h2>How much does a 2 BHK cost in Pune?</h2>
<div class="table-scroll"><table>
<caption>2 BHK starting prices by area</caption>
<thead><tr><th>Budget</th><th>Where to look</th><th>What you get</th></tr></thead>
<tbody>
<tr><td>Under ₹60 Lacs</td><td>Chikhali, Hadapsar–Fursungi, Bopkhel</td><td>Compact 2 BHK, often alongside 1 BHK</td></tr>
<tr><td>₹60–80 Lacs</td><td>Undri, Lohegaon, Ambegaon, Mohammadwadi, Dudulgaon, Dapodi, Sus</td><td>Standard 2 BHK in gated projects</td></tr>
<tr><td>₹80 Lacs – ₹1 Cr</td><td>Hinjewadi, Dhanori, Mahalunge, Charholi, Moshi, Hadapsar</td><td>Larger 2 BHK near IT and township hubs</td></tr>
<tr><td>₹1 Cr – ₹1.5 Cr</td><td>Kharadi, Mundhwa, Baner, Balewadi, Magarpatta, NIBM</td><td>Premium 2 BHK in prime East and West Pune</td></tr>
</tbody></table></div>
<p><small>Starting prices as listed on Mappingg in October 2026. The same projects usually have bigger homes at higher prices.</small></p>

${h.gallery([211, 199, 204, 25, 182, 200])}

<h2>2 BHK flats under ₹60 Lacs</h2>
<p>The lowest prices on our map are in Pimpri-Chinchwad. ${h.link(244)} in ${h.loc('Chikhali')} offers 1 and 2 BHK homes from ₹30 Lacs, and ${h.link(240)} nearby starts at ₹35 Lacs. On the east side, ${h.link(221)} in Hadapsar has 2 BHK homes up to about ₹77 Lacs with 1 BHKs from ₹44.99 Lacs, and ${h.link(163)} near Khadki starts at about ₹50 Lacs.</p>
${h.table([244, 240, 221, 163], '2 BHK projects starting under ₹60 Lacs')}

<h2>2 BHK flats from ₹60 Lacs to ₹80 Lacs</h2>
<p>This is the sweet spot for first-time buyers. In South-East Pune, ${h.link(211)} in ${h.loc('Undri')}, ${h.link(212)} in Mohammadwadi and ${h.link(229)} in Ambegaon start between ₹62 and ₹68 Lacs. Near the airport, ${h.link(233)} and ${h.link(234)} in ${h.loc('Lohegaon')} start at about ₹65 Lacs. In PCMC, look at ${h.link(249)} in Dudulgaon and ${h.link(251)} in Dapodi, while ${h.link(199)} in Sus and ${h.link(111)} by Magarpatta Group in Loni Kalbhor round out the list.</p>
${h.table([211, 212, 229, 233, 234, 249, 251, 199, 111], '2 BHK projects from ₹60 Lacs to ₹80 Lacs')}

<h2>2 BHK flats from ₹80 Lacs to ₹1 Crore</h2>
<p>A little more budget gets you closer to the big job hubs. In ${h.loc('Hinjewadi')}, the Krisala Hiranandani township has ${h.link(204)} from ₹82 Lacs. ${h.link(165)} in ${h.loc('Dhanori')} starts at ₹81 Lacs, ${h.link(198)} by Mahindra in Mahalunge at ₹90 Lacs, and ${h.link(260)} in Dhanori at ₹87 Lacs. ${h.link(210)} in Hadapsar, ${h.link(241)} in Charholi, ${h.link(256)} in Lohegaon and ${h.link(242)} in Moshi all have 2 BHK homes in this band.</p>
${h.table([204, 165, 260, 198, 210, 241, 256, 242, 213], '2 BHK projects from ₹80 Lacs to ₹1 Cr')}

<h2>Premium 2 BHK flats from ₹1 Cr to ₹1.5 Cr</h2>
<p>If you want a 2 BHK in a prime micro-market, expect to pay ₹1 Cr or more. In ${h.loc('Mundhwa')}, ${h.link(13)} starts at ₹98 Lacs and ${h.link(25)} by Magarpatta Group at ₹1.08 Cr. In ${h.loc('Kharadi')}, ${h.link(135)}, ${h.link(21)} and ${h.link(265)} start between ₹92 Lacs and ₹1.25 Cr. West Pune options include ${h.link(201)} in ${h.loc('Baner')}, ${h.link(200)} in ${h.loc('Balewadi')} and ${h.link(182)} by Lodha in Hinjewadi. ${h.link(47)} in Magarpatta and ${h.link(235)} in ${h.loc('NIBM')} complete the list.</p>
${h.table([13, 25, 135, 21, 265, 201, 200, 182, 47, 235], 'Premium 2 BHK projects from ₹1 Cr to ₹1.5 Cr')}

<h2>2 BHK flats ready by the end of 2026</h2>
<p>If you’re paying rent, an early possession date matters as much as the price. These projects with 2 BHK homes are due by December 2026: ${h.link(244)} in Chikhali, ${h.link(233)} in Lohegaon, ${h.link(249)} in Dudulgaon, ${h.link(235)} in NIBM, ${h.link(228)} in Thergaon and ${h.link(232)} in ${h.loc('Tathawade')}. Our guide to <a href="/blog/ready-to-move-vs-under-construction-flats-pune">ready-to-move vs under-construction flats</a> explains the trade-offs.</p>
${h.table([244, 233, 249, 235, 228, 232], '2 BHK projects due by December 2026')}

<h2>How to choose the right 2 BHK</h2>
<ol>
  <li><strong>Compare carpet area, not the “2 BHK” label.</strong> 2 BHK homes in Pune range from about 650 to over 900 sq ft of carpet area. Work out the price per sq ft on carpet area.</li>
  <li><strong>Consider a 2.5 BHK.</strong> Many projects, such as ${h.link(25)} and ${h.link(111)}, offer a 2.5 BHK with a small study for a modest premium. It’s useful if you work from home.</li>
  <li><strong>Check the commute on a map.</strong> Open each project on the <a href="/map">live map</a> to see the roads and metro lines around it.</li>
  <li><strong>Budget for the extra costs.</strong> Stamp duty, registration and GST can add about 12% to the price. Read our guide to <a href="/blog/stamp-duty-registration-charges-pune">stamp duty and hidden costs</a>.</li>
  <li><strong>Plan your loan early.</strong> See our <a href="/blog/home-loan-emi-eligibility-pune">home loan EMI and eligibility guide</a> to know your budget before you book.</li>
  <li><strong>Verify the MahaRERA number</strong> for your tower. Here’s <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
</ol>

<h2>FAQs: 2 BHK flats in Pune</h2>
<h3>What is the price of a new 2 BHK flat in Pune?</h3>
<p>Among the projects on our map, new 2 BHK homes start at about ₹30 Lacs in Chikhali, ₹62–68 Lacs in Undri and South-East Pune, ₹82–90 Lacs near Hinjewadi and Mahalunge, and ₹1–1.25 Cr in Kharadi, Mundhwa and Baner.</p>
<h3>Which is the best area to buy a 2 BHK in Pune?</h3>
<p>Choose the side of the city where you work. For Hinjewadi IT jobs, look at Hinjewadi, Tathawade, Sus and Mahalunge. For Kharadi and Magarpatta, look at Kharadi, Mundhwa, Hadapsar and Lohegaon. Our guide to the <a href="/blog/best-areas-to-buy-property-in-pune">best areas to buy property in Pune</a> compares them.</p>
<h3>Is a 2 BHK a good investment in Pune?</h3>
<p>2 BHK homes near IT hubs have the widest pool of tenants and resale buyers, so they are usually easier to rent and sell than larger homes. Rental yields depend on the exact location and price, so compare a few projects before you decide.</p>
<h3>Should I buy a 2 BHK or a 3 BHK?</h3>
<p>If your family may grow within a few years, compare the cost of a 3 BHK now with moving later. See our guide to <a href="/blog/3-bhk-flats-in-pune">3 BHK flats in Pune</a> and <a href="/blog/flats-under-1-crore-in-pune">flats under ₹1 crore</a>.</p>

<blockquote>Prices, configurations and possession dates are as listed on Mappingg in October 2026 and may change. Always confirm with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function luxuryArticle(h) {
  return {
    slug: 'luxury-flats-villas-in-pune',
    title: 'Luxury Flats & Villas in Pune (2026): 4 & 5 BHK Projects from ₹2.5 Cr to ₹12 Cr',
    seo_title: 'Luxury Flats & Villas in Pune 2026: 4 & 5 BHK Prices',
    seo_description:
      'Luxury apartments and villas in Pune — Koregaon Park, Mundhwa, Kharadi, Baner, Kothrud & Aundh. 3.5 to 5 BHK homes from ₹2.5 Cr to ₹12 Cr, with possession dates and MahaRERA numbers.',
    excerpt:
      'Where Pune’s luxury homes are: Koregaon Park, Mundhwa, Kharadi, Baner, Kothrud and Aundh. Every 3.5–5 BHK apartment and villa project on our map from ₹2.5 Cr up, with prices and possession dates.',
    tags: ['Luxury Homes', 'Villas', 'Pune', 'Koregaon Park', '4 BHK'],
    cover: {
      theme: 'golden',
      kicker: 'Luxury guide',
      lines: ['Luxury Flats &', 'Villas in Pune', '2026 Price Guide'],
      stats: [['25+', 'luxury projects'], ['₹2.5 Cr+', 'entry price'], ['4–5 BHK', 'and villas']],
    },
    content: `
<p>Pune’s luxury market has grown quickly. Large 3.5, 4.5 and 5 BHK apartments and gated villa communities are now on offer from Koregaon Park and Mundhwa in the east to Baner, Aundh and Kothrud in the west. On the <a href="/map">Mappingg live map</a> we track more than 25 projects that start at ₹2.5 Cr or more, or that offer villas and 4–5 BHK homes. This guide brings them together by budget.</p>

<h2>Where Pune’s luxury homes are</h2>
<ul>
  <li><strong>${h.loc('Koregaon Park')} and Bund Garden Road:</strong> Pune’s most established premium address, with large apartments close to the city centre.</li>
  <li><strong>${h.loc('Mundhwa')}:</strong> the KP Annexe side has the widest choice of luxury towers and villa communities, at prices below Koregaon Park.</li>
  <li><strong>${h.loc('Kharadi')} and ${h.loc('Viman Nagar')}:</strong> high-rise 3.5 and 4.5 BHK homes near the EON IT Park and the airport.</li>
  <li><strong>${h.loc('Baner')}, ${h.loc('Balewadi')} and ${h.loc('Aundh')}:</strong> West Pune’s premium belt, close to Hinjewadi and the Mumbai–Bengaluru highway.</li>
  <li><strong>${h.loc('Kothrud')} and the city core:</strong> redevelopment-led luxury projects in established neighbourhoods.</li>
</ul>

${h.gallery([31, 15, 118, 6, 37, 181])}

<h2>Ultra-luxury homes and villas from ₹5 Cr</h2>
<p>At the top end, ${h.link(31)} in Mundhwa offers 4 BHK villas from ₹11.50 Cr, and ${h.link(52)} plans 4 and 5 BHK homes from ₹8 Cr to ₹12 Cr. ${h.link(187)} in Bhosale Nagar starts at ₹9.35 Cr. On Satara Road and Shankar Seth Road, ${h.link(218)} and ${h.link(219)} offer 3 and 4 BHK homes up to about ₹6.35 Cr.</p>
${h.table([31, 52, 187, 218, 219], 'Ultra-luxury projects in Pune')}

<h2>Luxury apartments from ₹3.5 Cr to ₹5 Cr</h2>
<p>This is the core of Pune’s luxury market. In Mundhwa, ${h.link(22)} offers villas from ₹4.95 Cr, ${h.link(15)} by Panchshil has 3.5 and 4.5 BHK homes from ₹4.32 Cr, and ${h.link(6)} by Magarpatta Group has 4.5 BHK homes from ₹4.30 Cr. In Koregaon Park, look at ${h.link(118)} and ${h.link(38)}. ${h.link(181)} in Aundh, ${h.link(215)} in Baner, ${h.link(104)} in Lulla Nagar, ${h.link(81)} in Kharadi and ${h.link(136)} in Viman Nagar complete the list.</p>
${h.table([22, 15, 6, 118, 38, 181, 119, 215, 104, 81, 136], 'Luxury projects from ₹3.5 Cr to ₹5 Cr')}

<h2>Premium homes from ₹2.5 Cr to ₹3.5 Cr</h2>
<p>For a large 3.5 or 4 BHK without paying ultra-luxury prices, consider ${h.link(37)} by Godrej Properties from ₹3.33 Cr, the upcoming ${h.link(9)} from ₹3 Cr, and ${h.link(2)} from ₹2.65 Cr, all in Mundhwa. In West Pune, ${h.link(159)} in Kothrud starts at ₹2.70 Cr, and the larger 4 BHK homes at ${h.link(216)} in Balewadi go up to ₹2.65 Cr.</p>
${h.table([37, 9, 2, 159, 216], 'Premium projects from ₹2.5 Cr to ₹3.5 Cr')}

<h2>Ready luxury homes</h2>
<p>Most luxury projects are still under construction. If you want to move in sooner, ${h.link(236)} in Pimple Saudagar (possession done) and ${h.link(93)} in Hadapsar (ready possession) are on our map, and ${h.link(81)} in Kharadi is nearing possession. Remember that a completed flat with an occupancy certificate attracts no GST.</p>
${h.table([236, 93, 81], 'Ready and nearly-ready premium projects')}

<h2>Price on request</h2>
<p>Some of Pune’s most exclusive projects don’t publish prices. These include ${h.link(167)} on Bund Garden Road, ${h.link(68)} in Mundhwa, ${h.link(84)} villas in Kharadi, ${h.link(162)} in Balewadi and ${h.link(101)} in Viman Nagar. Ask the developer for a price sheet and compare it with the projects above.</p>

<h2>Checklist before you buy a luxury home</h2>
<ol>
  <li><strong>Compare carpet area and the price per sq ft</strong> on carpet area. Large balconies, decks and private gardens are often priced differently.</li>
  <li><strong>Check the density.</strong> Ask how many homes share each floor and lift, and how much of the land is open space.</li>
  <li><strong>Look at the specifications in the agreement,</strong> not just the brochure: flooring, kitchen fittings, home automation and the number of parking spaces.</li>
  <li><strong>Check the developer’s delivery record</strong> on past luxury projects. See the <a href="/developers">developers page</a>.</li>
  <li><strong>Budget for the extra costs.</strong> On a ₹5 Cr home, stamp duty alone in PMC limits is about ₹35 Lacs. Read our guide to <a href="/blog/stamp-duty-registration-charges-pune">stamp duty and hidden costs</a>.</li>
  <li><strong>Remember the 1% TDS</strong> on every payment to the developer for homes worth ₹50 Lacs or more.</li>
  <li><strong>Verify the MahaRERA number</strong> for your tower. Here’s <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
</ol>

<h2>FAQs: Luxury homes in Pune</h2>
<h3>Which is the most premium area in Pune?</h3>
<p>Koregaon Park and Bund Garden Road are Pune’s most established premium addresses. Mundhwa (KP Annexe), Kalyani Nagar, Baner and Aundh now offer many new luxury projects too.</p>
<h3>How much does a 4 BHK cost in Pune?</h3>
<p>Among the projects on our map, new 4 and 4.5 BHK homes start at about ₹3.3–4.5 Cr in Mundhwa, Kharadi and Baner, and go above ₹5 Cr in Koregaon Park and the city core. Villas in Mundhwa start at about ₹5 Cr and go above ₹11 Cr.</p>
<h3>Are there villa projects in Pune?</h3>
<p>Yes. ${h.link(31)} and ${h.link(22)} in Mundhwa and ${h.link(84)} in Kharadi offer villas inside gated communities.</p>
<h3>Where can I compare all luxury projects on a map?</h3>
<p>Open the <a href="/map">interactive map</a> to see each project with nearby roads and infrastructure, or compare localities in our guide to the <a href="/blog/best-areas-to-buy-property-in-pune">best areas to buy property in Pune</a>.</p>

<blockquote>Prices, configurations and possession dates are as listed on Mappingg in October 2026 and may change. Always confirm with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function naviMumbaiArticle(h) {
  return {
    slug: 'new-projects-in-navi-mumbai',
    title: 'New Projects in Navi Mumbai (2026): Kharghar, Panvel, Airoli, Juinagar, Vashi & Nerul',
    seo_title: 'New Projects in Navi Mumbai 2026: Prices & BHK',
    seo_description:
      'New residential projects in Navi Mumbai — Kharghar, Panvel, Airoli, Juinagar, Vashi, Nerul & Taloja. 1 BHK from ₹48 Lacs to 2, 3 & 4 BHK homes from ₹1.57 Cr, with possession dates.',
    excerpt:
      'Every Navi Mumbai project on our map, node by node: budget 1 and 2 BHK homes in Upper Kharghar and Panvel, 2–4 BHK family homes from ₹1.57 Cr in Airoli, Juinagar and Kharghar, and the big launches in Vashi and Nerul.',
    tags: ['Navi Mumbai', 'Kharghar', 'Panvel', 'New Projects', 'MMR'],
    cover: {
      theme: 'emerald',
      kicker: 'Locality guide',
      lines: ['New Projects in', 'Navi Mumbai', '2026 Buyer’s Guide'],
      stats: [['19', 'projects tracked'], ['₹48 L', '1 BHK from'], ['1–4 BHK', 'homes']],
      pins: ['Kharghar', 'Vashi', 'Airoli', 'Panvel'],
      tagline: 'Pune & Mumbai’s live real-estate map',
    },
    content: `
<p>Looking for <strong>new projects in Navi Mumbai</strong>? Navi Mumbai was planned from the start as a city of nodes. Each node, such as Vashi, Nerul, Kharghar or Panvel, has its own stations, markets and schools. That makes it one of the most popular places in the Mumbai Metropolitan Region (MMR) for families who want more space than Mumbai offers at the same budget. On the <a href="/cities/mumbai">Mappingg map of Mumbai &amp; MMR</a> we track 19 projects across Navi Mumbai. This guide sorts them by node and budget.</p>

<h2>Why buy in Navi Mumbai?</h2>
<ul>
  <li><strong>Planned layout:</strong> wide roads, sector-wise planning and plenty of open space, compared with older parts of Mumbai.</li>
  <li><strong>Connectivity:</strong> the Harbour and Trans-Harbour suburban lines, the Sion–Panvel Highway, the Atal Setu (Mumbai Trans Harbour Link) to South Mumbai and Navi Mumbai Metro Line 1 around Belapur and Kharghar.</li>
  <li><strong>The new airport:</strong> Navi Mumbai International Airport near Panvel is driving demand in Kharghar, Panvel, Taloja and Ulwe.</li>
  <li><strong>Jobs nearby:</strong> the Thane–Belapur industrial belt and the IT parks in Airoli, Ghansoli and Mahape.</li>
</ul>

${h.gallery([177, 131, 132, 183, 224, 225], 'Navi Mumbai')}

<h2>Budget 1 &amp; 2 BHK homes under ₹1 Cr</h2>
<p>The most affordable new homes on our map are in the outer nodes. ${h.link(224)} in Upper ${h.loc('Kharghar')} offers 1 and 2 BHK homes from ₹48 Lacs to ₹71 Lacs, and ${h.link(225)} in ${h.loc('Panvel')} from about ₹64 Lacs to ₹90 Lacs. Both are by Today Group and due in December 2029.</p>
${h.table([224, 225], 'Navi Mumbai projects under ₹1 Cr')}

<h2>2, 3 &amp; 4 BHK family homes from ₹1.5 Cr to ₹2 Cr</h2>
<p>This band covers most of the larger homes on our map. ${h.link(183)} in Panvel starts at ₹1.57 Cr for 2 and 3 BHK homes, with some towers ready. In ${h.loc('Airoli')}, ${h.link(177)} starts at ₹1.72 Cr. ${h.link(131)} in ${h.loc('Juinagar')} and ${h.link(132)} in Kharghar both start at ₹1.90 Cr, with 2, 3 and 4 BHK homes.</p>
${h.table([183, 177, 131, 132], '2–4 BHK projects in Navi Mumbai from ₹1.5 Cr')}

<h2>More residential projects in Navi Mumbai</h2>
<p>Prices for these projects aren’t listed on our map yet. Open each project page or ask the developer for a price sheet:</p>
<ul>
  <li><strong>${h.loc('Vashi')}:</strong> ${h.link(173)} by Godrej Properties and ${h.link(171)} by Arihant Superstructures.</li>
  <li><strong>${h.loc('Nerul')}:</strong> ${h.link(169)}, plus the mixed-use ${h.link(126)} by Paradise Group.</li>
  <li><strong>Juinagar:</strong> ${h.link(129)} by Raheja Universal, ${h.link(130)} by K Raheja Corp and ${h.link(133)}.</li>
  <li><strong>Kharghar &amp; ${h.loc('Taloja')}:</strong> ${h.link(178)}, ${h.link(179)} and ${h.link(180)}, all by Paradise Group.</li>
  <li><strong>Airoli:</strong> ${h.link(175)} by Delta Bhagvati.</li>
</ul>

<h2>Commercial projects</h2>
<p>For office or retail space, look at ${h.link(127)} in Juinagar (ready) and ${h.link(128)} in Nerul. Browse every <a href="/property/commercial">commercial project</a> on the map to compare.</p>

<h2>Which Navi Mumbai node suits you?</h2>
<div class="table-scroll"><table>
<caption>Navi Mumbai nodes at a glance</caption>
<thead><tr><th>Node</th><th>Best for</th><th>On our map</th></tr></thead>
<tbody>
<tr><td>Vashi, Nerul, Juinagar</td><td>Established nodes closest to Mumbai, good schools and markets</td><td>Launches by large developers; prices not yet listed on our map</td></tr>
<tr><td>Airoli</td><td>Working near the Airoli–Ghansoli IT parks or Thane</td><td>2–4 BHK from ₹1.72 Cr</td></tr>
<tr><td>Kharghar</td><td>Families wanting space, green areas and the metro</td><td>1–2 BHK from ₹48 Lacs in Upper Kharghar; 2–4 BHK from ₹1.90 Cr</td></tr>
<tr><td>Panvel &amp; Taloja</td><td>Lowest entry prices; closest to the new airport</td><td>1–2 BHK from about ₹64 Lacs; 2–3 BHK from ₹1.57 Cr</td></tr>
</tbody></table></div>

<h2>Checklist before you book in Navi Mumbai</h2>
<ol>
  <li><strong>Verify the MahaRERA number</strong> for your tower or phase. Here’s <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>. Several projects above don’t show a number on our map yet, so ask the developer for it.</li>
  <li><strong>Check whether the land is freehold or CIDCO leasehold.</strong> Much of Navi Mumbai is on CIDCO lease land, which affects transfer charges and paperwork.</li>
  <li><strong>Compare carpet area</strong> and work out the price per sq ft on carpet area, not on the “2 BHK” label.</li>
  <li><strong>Check the commute on a map.</strong> Open each project on the <a href="/map">live map</a> to see the stations, highways and metro around it.</li>
  <li><strong>Budget for the extra costs.</strong> Stamp duty, registration and GST add several percent to the price. Confirm the stamp duty rate for the exact municipal area with your lawyer.</li>
</ol>

<h2>FAQs: New projects in Navi Mumbai</h2>
<h3>What is the cheapest new project in Navi Mumbai?</h3>
<p>Among the projects on our map, ${h.link(224)} in Upper Kharghar has the lowest starting price, with 1 BHK homes from about ₹48 Lacs, followed by ${h.link(225)} in Panvel from about ₹64 Lacs.</p>
<h3>How much does a 3 BHK cost in Navi Mumbai?</h3>
<p>New 2–4 BHK projects on our map start at ₹1.57 Cr in Panvel, ₹1.72 Cr in Airoli and ₹1.90 Cr in Juinagar and Kharghar. 3 BHK homes are usually priced above these starting figures.</p>
<h3>Is Navi Mumbai good for investment?</h3>
<p>The new airport, the Atal Setu and the metro are all improving access, especially to Panvel, Kharghar and Taloja. As with any purchase, compare possession dates and the developer’s delivery record before you decide.</p>
<h3>Where can I see all Navi Mumbai projects on a map?</h3>
<p>Open the <a href="/cities/mumbai">Mumbai &amp; MMR page</a> for the full list, or the <a href="/map">interactive map</a>. Also comparing Kalyan, Dombivli and Thane? Read our guide to <a href="/blog/new-projects-in-kalyan-dombivli-palava-thane">new projects in Kalyan, Dombivli, Palava &amp; Thane</a>.</p>

<blockquote>Prices, configurations and possession dates are as listed on Mappingg in October 2026 and may change. Always confirm with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function kalyanDombivliArticle(h) {
  return {
    slug: 'new-projects-in-kalyan-dombivli-palava-thane',
    title: 'New Projects in Kalyan, Dombivli, Palava & Thane (2026): Flats from ₹29 Lacs to Luxury Villas',
    seo_title: 'New Projects in Kalyan, Dombivli, Palava & Thane 2026',
    seo_description:
      'New projects on Kalyan Shil Road, Dombivli, Manpada, Palava and Thane — 1 & 2 BHK flats from ₹29 Lacs, 3 BHK homes from ₹1.51 Cr and Lodha villas, with possession dates.',
    excerpt:
      'Kalyan–Dombivli is MMR’s biggest affordable-housing belt, and Palava adds luxury homes and villas. Here is every project on our map along Kalyan Shil Road, in Dombivli, Manpada, Palava and Thane, sorted by budget.',
    tags: ['Kalyan', 'Dombivli', 'Palava', 'Thane', 'MMR'],
    cover: {
      theme: 'sunrise',
      kicker: 'Locality guide',
      lines: ['New Projects in', 'Kalyan, Dombivli', 'Palava & Thane'],
      stats: [['21', 'projects tracked'], ['₹29 L', 'entry price'], ['1 BHK–villas', 'on offer']],
      tagline: 'Pune & Mumbai’s live real-estate map',
    },
    content: `
<p>The Kalyan–Dombivli belt, and the Palava township along Kalyan Shil Road, is where much of the Mumbai Metropolitan Region’s new housing is being built. Prices here are a fraction of Mumbai’s, and big developers such as Lodha, Runwal and Rustomjee are active. On the <a href="/cities/mumbai">Mappingg map of Mumbai &amp; MMR</a> we track 21 projects in ${h.loc('Kalyan')}, ${h.loc('Dombivli')}, ${h.loc('Manpada')}, ${h.loc('Palava')} and ${h.loc('Thane')}. This guide sorts them by budget.</p>

<h2>Why buy along Kalyan Shil Road?</h2>
<ul>
  <li><strong>Affordable entry:</strong> new 1 and 2 BHK homes start below ₹50 Lacs, far below Mumbai and Thane city prices.</li>
  <li><strong>Large townships:</strong> Palava and Runwal Garden City are planned as townships, with homes, shops and amenities in one place.</li>
  <li><strong>Connectivity:</strong> Kalyan and Dombivli stations on the Central line, Kalyan Shil Road towards Navi Mumbai and Thane, and new metro lines planned for the region.</li>
  <li><strong>Choice at every budget:</strong> from ₹29 Lacs starter homes to 4 and 5 BHK homes and villas in Palava.</li>
</ul>

${h.gallery([121, 147, 120, 152, 222, 192], 'Mumbai Metropolitan Region')}

<h2>Flats under ₹50 Lacs</h2>
<p>For first-time buyers, ${h.link(151)} in Manpada starts at ₹29 Lacs for 1 and 2 BHK homes, with some towers ready. ${h.link(153)} at Vicco Naka in Dombivli starts at ₹35 Lacs, and ${h.link(123)} by Lodha on Kalyan Shil Road at ₹38 Lacs. ${h.link(150)} in Manpada, ${h.link(154)} in Dombivli East, ${h.link(120)} by Runwal, ${h.link(223)} at Shilphata and ${h.link(192)} (ready possession) all start between ₹42 Lacs and ₹48 Lacs.</p>
${h.table([151, 153, 123, 150, 154, 120, 223, 192], 'Projects starting under ₹50 Lacs')}

<h2>Flats from ₹50 Lacs to ₹1 Cr</h2>
<p>A little more budget gets you a bigger home in a well-known township. ${h.link(124)} by Paradise Group starts at ₹51 Lacs with 1 to 3 BHK homes. ${h.link(152)} by Rustomjee and ${h.link(122)} by Lodha offer 1, 2 and 3 BHK homes from about ₹52–55 Lacs. ${h.link(155)} in Dombivli East starts at ₹55 Lacs, and ${h.link(222)} at Shilphata at ₹60 Lacs.</p>
${h.table([124, 152, 122, 155, 222], 'Projects from ₹50 Lacs to ₹1 Cr')}

<h2>3 &amp; 4 BHK homes from ₹1.5 Cr</h2>
<p>For a larger family home, ${h.link(121)} by Lodha on Kalyan Shil Road offers 3 and 4 BHK homes and duplexes from ₹1.51 Cr. In Palava, ${h.link(147)} starts at ₹2.50 Cr for 3 and 4 BHK homes and duplexes, due in December 2027.</p>
${h.table([121, 147], '3 & 4 BHK projects from ₹1.5 Cr')}

<h2>Luxury homes and villas in Palava and Thane</h2>
<p>At the top end, ${h.link(149)} in Palava Phase 1 offers 4 and 5 BHK homes from ₹7 Cr, due in June 2027. ${h.link(148)} in Palava Phase 2 offers bare-shell villas from ₹4.2 Cr. In Thane, the upcoming ${h.link(156)} plans 3 and 4 BHK homes from ₹4 Cr.</p>
${h.table([149, 148, 156], 'Luxury projects in Palava and Thane')}

<h2>More projects in Thane</h2>
<p>Our map also has ${h.link(386)} and ${h.link(385)} by Raheja Universal in Thane. Both are MahaRERA-registered, but their prices aren’t listed on our map yet, so ask the developer for a price sheet.</p>

<h2>Commercial space</h2>
<p>${h.link(125)} by Lodha on Kalyan Shil Road offers office space from ₹1 Cr, with some buildings ready. ${h.link(120)} by Runwal also has shops and offices alongside its homes.</p>

<h2>Homes you can move into sooner</h2>
<p>If you’re paying rent, look at projects with ready towers: ${h.link(192)} (ready possession), and the ready phases of ${h.link(120)}, ${h.link(122)}, ${h.link(124)} and ${h.link(151)}. Later phases of the same projects are due between 2027 and 2028. Our guide to <a href="/blog/ready-to-move-vs-under-construction-flats-pune">ready-to-move vs under-construction flats</a> explains the trade-offs, and they apply across Maharashtra.</p>

<h2>Checklist before you book</h2>
<ol>
  <li><strong>Verify the MahaRERA number</strong> for your exact tower or phase. Most projects above don’t show a number on our map yet, so ask the developer and check it yourself. Here’s <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
  <li><strong>Check the possession date for your tower.</strong> Large townships deliver in phases, so “Ready &amp; Dec 2028” means some towers are ready and others are not.</li>
  <li><strong>Test the commute at peak hours.</strong> Kalyan Shil Road traffic can be heavy, so check your route to work on the <a href="/map">live map</a> and in person.</li>
  <li><strong>Compare carpet area</strong> and work out the price per sq ft on carpet area.</li>
  <li><strong>Budget for the extra costs.</strong> Stamp duty, registration and GST add several percent to the price. Confirm the stamp duty rate for your municipal area with your lawyer.</li>
</ol>

<h2>FAQs: Kalyan, Dombivli, Palava &amp; Thane</h2>
<h3>What is the cheapest new project in Kalyan–Dombivli?</h3>
<p>Among the projects on our map, ${h.link(151)} in Manpada starts at ₹29 Lacs, followed by ${h.link(153)} in Dombivli at ₹35 Lacs and ${h.link(123)} on Kalyan Shil Road at ₹38 Lacs.</p>
<h3>Is Palava a good place to buy?</h3>
<p>Palava is a large Lodha township with homes from mid-range 3 BHKs to villas and 5 BHK residences. It suits buyers who want a self-contained township. Compare commute times and possession dates before you decide.</p>
<h3>Which mid-range projects in Kalyan–Dombivli offer 3 BHK homes?</h3>
<p>${h.link(154)}, ${h.link(124)}, ${h.link(152)} and ${h.link(122)} all list 3 BHK homes. Their starting prices (about ₹44–55 Lacs) are for the smallest homes, so ask each developer for the 3 BHK price sheet.</p>
<h3>Where can I see these projects on a map?</h3>
<p>Open the <a href="/cities/mumbai">Mumbai &amp; MMR page</a> or the <a href="/map">interactive map</a>. Also considering Navi Mumbai? Read our guide to <a href="/blog/new-projects-in-navi-mumbai">new projects in Navi Mumbai</a>.</p>

<blockquote>Prices, configurations and possession dates are as listed on Mappingg in October 2026 and may change. Always confirm with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function commercialArticle(h) {
  return {
    slug: 'commercial-property-office-space-in-pune',
    title: 'Commercial Property in Pune (2026): Office Space, Shops & Studio Investments',
    seo_title: 'Commercial Property in Pune 2026: Offices & Shops',
    seo_description:
      'Office space, shops, showrooms and studio units in Pune — Mundhwa, Kharadi, Kothrud, Camp & PCMC compared by price, possession and MahaRERA number. Studios from ₹46 Lacs.',
    excerpt:
      'Buying an office, shop or studio unit in Pune? Real commercial projects in Mundhwa, Kharadi, Kothrud, Camp, Sadashiv Peth and PCMC, with prices, possession dates, MahaRERA numbers and the costs to plan for.',
    tags: ['Commercial Property', 'Office Space in Pune', 'Pune', 'Investment', 'Shops'],
    cover: {
      theme: 'midnight',
      kicker: 'Investor guide',
      lines: ['Commercial Property', 'in Pune: Offices,', 'Shops & Studios'],
      stats: [['₹46 L', 'studios from'], ['₹84 L', 'shops & offices from'], ['EON · WTC', 'leasing hubs']],
    },
    content: `
<p>Looking for <strong>commercial property in Pune</strong>? Pune’s office market is built around its IT and business districts: Kharadi’s EON IT Park and World Trade Center, Magarpatta, Hinjewadi and, increasingly, Mundhwa. Alongside large leased-out office parks, developers are also selling smaller offices, shops, showrooms and studio units to individual investors. This guide lists the commercial projects on <a href="/property/commercial">Mappingg’s commercial map</a>, with prices, possession dates and MahaRERA numbers where the developer has shared them.</p>

<h2>Types of commercial property you can buy in Pune</h2>
<ul>
  <li><strong>Office space:</strong> from small office units of a few hundred sq ft to full floors. Buyers either use them or lease them to companies.</li>
  <li><strong>Shops and showrooms:</strong> ground- and first-floor retail on busy roads or in high-street developments. Footfall and frontage matter more than size.</li>
  <li><strong>Studio / serviced units:</strong> compact, low-ticket units in mixed-use towers, usually bought to rent out to working professionals.</li>
  <li><strong>Leased Grade-A space:</strong> large IT parks such as EON and WTC are mostly leased to companies rather than sold unit by unit.</li>
</ul>

<h2>Office space in Mundhwa and Magarpatta</h2>
<p>Mundhwa is the most active commercial micro-market on our map. ${h.link(3)} by Ram India Group offers office space from ₹2.2 Cr, with possession in June 2029, and is registered as a commercial project on MahaRERA (<code>PC1260002500325</code>). At the top end, ${h.link(24)} near the old passport office junction offers offices of 3,000 to 18,000 sq ft from ₹8.10 Cr, due in December 2030. ${h.link(48)}, ${h.link(59)} and the upcoming ${h.link(53)} add more supply, and ${h.link(8)} by Magarpatta Group is under construction next door in Magarpatta.</p>
${h.table([3, 24, 48, 59, 8], 'Office projects in Mundhwa & Magarpatta')}

<h2>Shops, showrooms and offices in central Pune</h2>
<p>In the old city, high-street retail is the main draw. ${h.link(254)} in Sadashiv Peth has showrooms and offices from ₹84 Lacs, due in December 2027. ${h.link(158)} on Laxmi Road offers premium retail shops and anchor showrooms from ₹1.50 Cr. Near the Collector’s Office in Camp, ${h.link(115)} by Kundan Spaces is a 37-floor tower with offices, shops and showrooms from ₹1.50 Cr, due in December 2028. In West Pune, ${h.link(220)} in Vanaz, Kothrud has shops and offices from ₹1.8 Cr, due in June 2027.</p>
${h.table([254, 158, 115, 220], 'Shops & offices in central and West Pune')}

<h2>Studio units for rental income</h2>
<p>If your budget is under ₹60 Lacs, studio units are the lowest-ticket way into Pune’s commercial and mixed-use market. Jhamtani Group has two projects in Mundhwa: ${h.link(34)} from ₹46 Lacs (December 2028) and ${h.link(30)} from ₹52 Lacs (December 2027, MahaRERA <code>P52100054261</code>). Tenants are typically professionals working in Kharadi, Magarpatta and Koregaon Park, so check commute times on the <a href="/map">live map</a> before you buy.</p>
${h.table([34, 30], 'Studio units in Mundhwa')}

<h2>Retail and offices in PCMC, NIBM and Sanghvi</h2>
<p>${h.link(61)} on Tata Motors Road in Pimpri-Chinchwad offers office space (price on request, due December 2030). ${h.link(243)} in Sanghvi has shops from ₹1.34 Cr and is listed as available, with MahaRERA number <code>P52100077792</code>. In South-East Pune, ${h.link(109)} by VTP Group has shops, showrooms and a rooftop restaurant space.</p>
${h.table([61, 243, 109], 'Commercial projects in PCMC, Sanghvi & NIBM')}

<h2>Grade-A office parks: EON, WTC and Kharadi</h2>
<p>Kharadi is Pune’s biggest office cluster. Panchshil Realty’s ${h.link(78)}, ${h.link(91)} and ${h.link(79)} are large, completed office parks. Space here is mostly leased to companies rather than sold to individuals, but these parks drive rental demand for every home and studio around them. That’s one reason <a href="/blog/new-projects-in-kharadi-pune">new projects in Kharadi</a> and nearby Mundhwa stay in demand. ${h.link(88)} is a newer office project under construction in Kharadi.</p>
${h.gallery([78, 79, 91])}
<p>For ready space, ${h.link(95)} in Mundhwa is listed for rental and resale, and ${h.link(96)} on Nagar Road in Wagholi is offered for leasing only.</p>

<h2>Costs to plan for when buying commercial property</h2>
<div class="table-scroll"><table>
<caption>Typical extra costs on a commercial purchase in Pune</caption>
<thead><tr><th>Cost</th><th>What to expect</th></tr></thead>
<tbody>
<tr><td>GST</td><td>12% on under-construction commercial units (the developer can claim input tax credit). No GST once the occupancy certificate is issued.</td></tr>
<tr><td>Stamp duty</td><td>Same rate as residential property in PMC/PCMC limits. The concession for women buyers applies to residential property only.</td></tr>
<tr><td>Registration</td><td>1% of the value, capped at ₹30,000.</td></tr>
<tr><td>TDS</td><td>1% deducted by the buyer when the price is ₹50 Lacs or more (Section 194-IA).</td></tr>
<tr><td>Maintenance &amp; property tax</td><td>Usually higher per sq ft than for homes. Ask for the expected monthly charges in writing.</td></tr>
</tbody></table></div>
<p><small>Tax rates as in force in October 2026. See our full guide to <a href="/blog/stamp-duty-registration-charges-pune">stamp duty and registration charges in Pune</a>, and confirm the figures for your purchase with a chartered accountant.</small></p>

<h2>Checklist before you buy an office or shop</h2>
<ol>
  <li><strong>Verify the MahaRERA number.</strong> RERA covers commercial projects too. Newer commercial registrations start with <code>PC</code>. Here’s <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
  <li><strong>Compare carpet area and loading.</strong> Commercial projects often quote “super” or chargeable area, which can be far larger than the usable carpet area.</li>
  <li><strong>Check frontage, floor and footfall</strong> for shops. A ground-floor shop on the main road can be worth much more than one on an upper floor.</li>
  <li><strong>Ask about parking and power backup.</strong> Office tenants expect both, and they affect the rent you can charge.</li>
  <li><strong>Work out the real rental yield.</strong> Divide the expected yearly rent, after maintenance and tax, by your all-in cost, not just the base price.</li>
  <li><strong>Check what’s around the project</strong> on the <a href="/map">live map</a>: offices, metro stations and new roads drive both rent and resale.</li>
</ol>

<h2>FAQs: Commercial property in Pune</h2>
<h3>What is the cheapest way to invest in commercial property in Pune?</h3>
<p>Among the projects on our map, studio units are the lowest-ticket option: ${h.link(34)} from ₹46 Lacs and ${h.link(30)} from ₹52 Lacs, both in Mundhwa. For shops and offices, ${h.link(254)} in Sadashiv Peth starts at ₹84 Lacs.</p>
<h3>Where is the best place to buy office space in Pune?</h3>
<p>It depends on your tenants. Kharadi and Mundhwa sit next to EON IT Park, WTC and Magarpatta, so they suit IT and services companies. Camp, Laxmi Road and Sadashiv Peth suit retail, showrooms and professional offices such as CAs and doctors.</p>
<h3>Is GST charged on commercial property?</h3>
<p>Yes, on under-construction units: 12% with input tax credit available to the developer. Completed units sold after the occupancy certificate do not attract GST.</p>
<h3>Can I get a loan for commercial property?</h3>
<p>Yes. Banks offer loans against commercial property, but usually at a higher interest rate and a lower loan-to-value ratio than home loans. Compare offers before you book. Our <a href="/blog/home-loan-emi-eligibility-pune">home loan guide</a> explains EMI and eligibility.</p>

<blockquote>Prices, configurations and possession dates are as listed on Mappingg in October 2026 and may change. This guide is general information, not tax or investment advice. Always confirm details with the developer, on MahaRERA and with your own advisers before you book.</blockquote>
`,
  };
}

function upcomingArticle(h) {
  return {
    slug: 'upcoming-new-launch-projects-in-pune',
    title: 'Upcoming & New Launch Projects in Pune (2026): Pre-Launch, EOI & RERA Guide',
    seo_title: 'Upcoming & New Launch Projects in Pune 2026',
    seo_description:
      'Upcoming and newly launched projects in Pune — Mundhwa, Hinjewadi, Lohegaon, Kharadi, Wakad & more — with prices, possession dates, MahaRERA numbers and how to book safely at EOI stage.',
    excerpt:
      'New launches and pre-launch (EOI) projects in Pune, from ₹72.89 Lacs 2 BHKs in Lohegaon to luxury 4/5 BHKs in Mundhwa — with possession dates, MahaRERA numbers and the rules that protect you before you pay.',
    tags: ['New Launch Projects', 'Upcoming Projects in Pune', 'Pune', 'Pre-Launch', 'MahaRERA'],
    cover: {
      theme: 'sunrise',
      kicker: 'New launches',
      lines: ['Upcoming & New', 'Launch Projects', 'in Pune, 2026'],
      stats: [['₹72.9 L', '2 BHK from'], ['2029–31', 'possession'], ['RERA', 'check before EOI']],
    },
    content: `
<p>Buying at launch is one of the most common ways to get a better price on a new flat in Pune. Developers often offer launch pricing, flexible payment plans and the widest choice of floors and views. This guide lists the <strong>upcoming and new launch projects in Pune</strong> on Mappingg’s map: projects taking expressions of interest (EOI) now, and projects launched recently with possession in 2029–2031. It also covers the rules that protect you before you pay anything.</p>

<h2>What “upcoming”, “pre-launch” and “new launch” mean</h2>
<ul>
  <li><strong>Upcoming / pre-launch:</strong> the developer is collecting interest but the project may not yet be registered with MahaRERA. You may be asked for a refundable EOI cheque to reserve a place in the queue.</li>
  <li><strong>New launch:</strong> the project is registered with MahaRERA and formally open for booking. Prices are usually at their lowest at this stage.</li>
  <li><strong>Under construction:</strong> booking is open and building work has started. Possession dates are firmer, and so are prices.</li>
</ul>
<p>Under RERA, a developer cannot advertise, market, book or sell flats in a project that must be registered until it has a MahaRERA registration. A developer also cannot take more than 10% of the price as an advance before signing a registered agreement for sale.</p>

<h2>Upcoming projects in Pune taking EOIs</h2>
<p>In Mundhwa, ${h.link(207)} by Kumar Corp is taking EOIs for 2 and 3 BHK homes from ₹1.20 Cr, with possession planned for December 2031. It already shows a MahaRERA number on our map (<code>PR1264042501296</code>). ${h.link(7)} plans 3 and 4 BHK homes, and Pristine Properties has two upcoming projects: ${h.link(5)}, with 3 BHK homes and shops from ₹1.89 Cr, and ${h.link(9)}, with 3, 4 and 5 BHK homes from ₹3 Cr. At the luxury end, ${h.link(52)} plans 4 and 5 BHK residences priced at ₹8–12 Cr.</p>
<p>In North Hinjewadi, the 105-acre Krisala Hiranandani township has announced ${h.link(206)}, with 2 and 3 BHK homes from ₹85 Lacs to ₹1.35 Cr. Near Pune Airport, ${h.link(256)} in Lohegaon offers airport-facing 2 and 3 BHK homes from ₹72.89 Lacs, due in August 2029 (MahaRERA <code>PM1260002602036</code>). In Kharadi, ${h.link(134)} is listed from ₹1.25 Cr.</p>
${h.table([207, 206, 256, 134, 5, 9, 52, 7], 'Upcoming projects in Pune')}

<h2>New launches with possession in 2030–2031</h2>
<p>These projects are already registered and under construction, but are at an early stage, with possession four to five years away. That’s usually where launch-phase pricing is still available.</p>
<h3>East Pune: Mundhwa, Kharadi and Manjri</h3>
<p>${h.link(10)} offers 3 and 4 BHK homes from ₹2.20 Cr (December 2031). ${h.link(23)} has 3 and 4 BHK homes plus showrooms from ₹2.31 Cr, and ${h.link(17)} has 3, 4 and 4.5 BHK homes from ₹1.95 Cr (March 2030). In Kharadi, ${h.link(135)} offers 2, 3 and 4 BHK homes from ₹1.12 Cr (December 2030). On the Solapur Highway, ${h.link(113)} by Shapoorji Pallonji in Manjri starts at ₹1.42 Cr.</p>
${h.table([10, 23, 17, 135, 113], 'New launches in East Pune')}

<h3>West Pune: Hinjewadi, Wakad, Tathawade, Mahalunge and Sus</h3>
<p>West Pune has the most new launches under ₹1 Cr. ${h.link(199)} in Sus starts at ₹74 Lacs, ${h.link(204)} in North Hinjewadi at ₹82 Lacs and ${h.link(198)} in Mahalunge at ₹90 Lacs. ${h.link(202)} in Tathawade starts at ₹93 Lacs. In Wakad, Kohinoor’s ${h.link(270)} (₹92 Lacs to ₹1.9 Cr) and ${h.link(246)} by Binary Infrastructures (₹1.3–2.25 Cr) are both due in 2030–31, and ${h.link(269)} in Hinjewadi Phase 1 offers 3 and 4 BHK homes from ₹99 Lacs.</p>
${h.table([199, 204, 198, 202, 270, 246, 269, 205], 'New launches in West Pune')}

<h3>Central and luxury launches</h3>
<p>${h.link(168)} by Birla Estate in Mangalwar Peth offers 2, 3 and 4 BHK homes from ₹1.73 Cr (September 2031). For luxury buyers, ${h.link(103)} in Kalyani Nagar starts at ₹4.25 Cr and ${h.link(119)} on Shankar Sheth Road at ₹4.71 Cr. Our guide to <a href="/blog/luxury-flats-villas-in-pune">luxury flats and villas in Pune</a> covers more options.</p>
${h.table([168, 103, 119], 'Central and luxury launches')}

<h2>How to book safely at the pre-launch or EOI stage</h2>
<ol>
  <li><strong>Check for a MahaRERA number before you pay a booking amount.</strong> If the project isn’t registered yet, keep any EOI small and get it in writing as fully refundable. Here’s <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
  <li><strong>Get the EOI terms in writing:</strong> the amount, whether it is refundable, the refund timeline and what happens if the launch price is higher than expected.</li>
  <li><strong>Pay by cheque or bank transfer to the developer’s account</strong>, never in cash and never to an individual.</li>
  <li><strong>Compare the launch price with nearby projects.</strong> Use the <a href="/map">live map</a> to see what similar under-construction and <a href="/status/ready-to-move">ready-to-move</a> projects nearby are asking.</li>
  <li><strong>Plan for a long wait.</strong> Possession in 2030–31 means paying rent or EMI for years. Our guide to <a href="/blog/ready-to-move-vs-under-construction-flats-pune">ready-to-move vs under-construction flats</a> explains the trade-offs.</li>
  <li><strong>Check the developer’s track record</strong> on past projects. Compare their earlier RERA completion dates with when buyers actually got possession.</li>
</ol>

<h2>FAQs: Upcoming projects in Pune</h2>
<h3>Which upcoming projects in Pune have a MahaRERA number?</h3>
<p>Among the upcoming projects on our map, ${h.link(207)} in Mundhwa (<code>PR1264042501296</code>) and ${h.link(256)} in Lohegaon (<code>PM1260002602036</code>) show MahaRERA numbers. For the others, ask the developer and check the official MahaRERA website before you pay a booking amount.</p>
<h3>What is the cheapest new launch in Pune?</h3>
<p>Among the projects in this guide, ${h.link(256)} in Lohegaon starts at ₹72.89 Lacs and ${h.link(199)} in Sus at ₹74 Lacs. See more options in our guide to <a href="/blog/flats-under-1-crore-in-pune">flats under ₹1 crore in Pune</a>.</p>
<h3>Is an EOI refundable?</h3>
<p>Most developers describe EOIs as refundable, but terms vary. Get the refund conditions and timeline in writing before you pay.</p>
<h3>Is it better to buy at launch?</h3>
<p>Launch prices are usually the lowest, and you get the most choice. In return you wait longer for possession and take on more delivery risk. Check the developer’s track record and the RERA completion date, and make sure you can afford rent and EMI at the same time if needed.</p>

<blockquote>Prices, configurations and possession dates are as listed on Mappingg in October 2026. Upcoming projects in particular can change price, layout and timing before launch. Always confirm with the developer and on MahaRERA before you pay.</blockquote>
`,
  };
}

function bengaluruArticle(h) {
  const KRERA = 'K-RERA no.';
  return {
    slug: 'new-projects-in-bengaluru',
    title: 'New Projects in Bengaluru (2026): Whitefield, Sarjapur–Anekal, North & South Bengaluru',
    seo_title: 'New Projects in Bengaluru 2026: Prices & K-RERA',
    seo_description:
      '90+ new residential projects in Bengaluru — East (Whitefield), Anekal (Sarjapur), South, North & Yelahanka — with prices from ₹90 Lacs, possession dates and Karnataka RERA numbers.',
    excerpt:
      'Every Bengaluru project on our map, area by area: 2 BHK homes from ₹90 Lacs, premium 3 and 4 BHK homes by Sobha, Godrej, Lodha and Puravankara, plotted layouts, and the projects due first — with K-RERA numbers.',
    tags: ['Bengaluru', 'Bangalore', 'New Projects', 'Whitefield', 'Sarjapur'],
    cover: {
      theme: 'forest',
      kicker: 'City guide',
      lines: ['New Projects in', 'Bengaluru', '2026 Buyer’s Guide'],
      stats: [['90+', 'projects tracked'], ['₹90 L', 'homes from'], ['K-RERA', 'numbers listed']],
      tagline: 'Bengaluru’s live real-estate map',
    },
    content: `
<p>Looking for <strong>new projects in Bengaluru</strong>? India’s technology capital has one of the deepest housing markets in the country, from compact 2 BHK homes near the IT corridors to large townships on the city’s edges. On the <a href="/cities/bengaluru">Mappingg map of Bengaluru</a> we now track more than 90 projects, and most of them show a Karnataka RERA (K-RERA) registration number. This guide sorts them by budget and area so you can shortlist faster.</p>

<h2>How Bengaluru projects are grouped</h2>
<p>K-RERA registers projects by taluk, so that is how the areas are named on our map:</p>
<ul>
  <li><strong>${h.loc('Bengaluru East')}:</strong> Whitefield, Varthur, KR Puram and the eastern IT belt.</li>
  <li><strong>${h.loc('Anekal')}:</strong> the south-east edge of the city, including Sarjapur, Attibele and Chandapura, where several large townships are coming up.</li>
  <li><strong>${h.loc('Bengaluru South')}:</strong> the southern suburbs, including Begur, Uttarahalli, Kengeri and the roads leading out of the city to the south.</li>
  <li><strong>${h.loc('Bengaluru North')}</strong> and <strong>${h.loc('Yelahanka')}:</strong> north Bengaluru, on the side of the city facing the international airport.</li>
</ul>

${h.gallery([191, 188, 189, 190], 'Bengaluru')}

<h2>Homes under ₹1.5 Cr</h2>
<p>The lowest starting prices on our map are ${h.link(191)} by Century Real Estate at ₹90 Lacs for 2, 2.5 and 3 BHK homes, and ${h.link(304)} by Brigade Group in Bengaluru East at ₹97 Lacs, which also offers 1 BHK homes. ${h.link(188)} in Yelahanka New Town starts at ₹1.12 Cr and ${h.link(305)} in Bengaluru South at ₹1.22 Cr. In the north, ${h.link(306)} starts at ₹1.45 Cr, and ${h.link(335)} in the south at ₹1.49 Cr.</p>
${h.table([191, 304, 188, 305, 306, 335], 'Bengaluru projects from under ₹1.5 Cr', KRERA)}

<h2>Premium 3 &amp; 4 BHK homes from ₹2 Cr</h2>
<p>Most of the larger homes on our map are 3 and 4 BHK apartments by the city’s big developers. ${h.link(299)} in Bengaluru East and ${h.link(337)} both start at ₹2.20 Cr. ${h.link(315)} by Lodha in Anekal starts at ₹2.45 Cr and ${h.link(317)} by Puravankara at ₹2.55 Cr. From around ₹3 Cr, look at ${h.link(338)} in Bengaluru North, ${h.link(341)}, ${h.link(322)} and ${h.link(312)} by Sobha, and ${h.link(189)} by Century Real Estate from ₹4.25 Cr.</p>
${h.table([299, 337, 315, 317, 338, 341, 322, 312, 189], 'Premium projects in Bengaluru from ₹2 Cr', KRERA)}

<h2>Projects due first: possession in 2028</h2>
<p>Most new launches in Bengaluru are due between 2029 and 2032. If you want to move in sooner, these projects on our map have the earliest possession dates:</p>
${h.table([355, 313, 372, 370, 371, 378], 'Bengaluru projects due in 2028', KRERA)}
<p>Weighing up an early possession date against a better launch price? Our guide to <a href="/blog/ready-to-move-vs-under-construction-flats-pune">ready-to-move vs under-construction flats</a> explains the trade-offs. It is written for Pune, but the logic is the same in Bengaluru.</p>

<h2>Area by area</h2>
<h3>Bengaluru East: Whitefield and the eastern IT belt</h3>
<p>Sumadhura Group has the most projects here: ${h.link(318)}, ${h.link(320)}, ${h.link(319)}, ${h.link(334)} and ${h.link(337)}, most due in December 2029. Also on the map are ${h.link(316)} by Prestige Group, ${h.link(340)} by Sattva Group, ${h.link(408)}, ${h.link(413)} and ${h.link(360)}. For commercial space, ${h.link(295)} by Godrej Properties and ${h.link(411)} are both under construction.</p>
<h3>Anekal: Sarjapur and the south-east townships</h3>
<p>Prestige Group’s township has three phases on our map: ${h.link(294)}, ${h.link(307)} and ${h.link(308)}. Lodha has ${h.link(344)} and ${h.link(315)}, and ${h.link(298)} by Godrej Properties offers 2 and 3 BHK homes. Other projects include ${h.link(336)}, ${h.link(349)}, ${h.link(380)}, ${h.link(310)}, ${h.link(314)} and ${h.link(321)}.</p>
<h3>Bengaluru South</h3>
<p>Provident Housing’s ${h.link(311)} and ${h.link(291)}, ${h.link(296)} by Brigade Group (due July 2029) and ${h.link(300)} by Casagrand (December 2029) are among the larger projects. ${h.link(374)} offers 3 BHK homes, and Sattva Group has ${h.link(343)} and ${h.link(345)}. ${h.link(339)} and ${h.link(342)} are also on the map.</p>
<h3>Bengaluru North and Yelahanka</h3>
<p>Bhartiya City has four phases of its Nikoo Homes projects: ${h.link(301)}, ${h.link(302)}, ${h.link(292)} and ${h.link(293)}. Around Yelahanka, ${h.link(348)} offers 3 and 3.5 BHK homes due in March 2029, while ${h.link(346)} by Godrej Properties, ${h.link(309)} by Sattva Group and ${h.link(297)} by Lodha are larger, later projects due in 2030–2032.</p>

<h2>Plotted developments</h2>
<p>If you’d rather build your own home, these plotted layouts are registered with K-RERA: ${h.link(347)} in Anekal (due August 2028), ${h.link(333)} in Bengaluru North, ${h.link(363)} in Bengaluru South and ${h.link(409)} in Anekal. Check whether a plot is approved for residential use and has clear title before you pay a token amount.</p>

<h2>How to check a K-RERA number</h2>
<ol>
  <li>Find the registration number on the developer’s brochure, website or ads. In Karnataka it looks like <code>PRM/KA/RERA/1251/446/PR/…</code>.</li>
  <li>Search for it on the official Karnataka RERA website, <strong>rera.karnataka.gov.in</strong>, under registered projects.</li>
  <li>Check that the promoter’s name, project name, address and phase match what you are being sold. Large projects often register each phase separately.</li>
  <li>Note the completion date the developer declared. That is the date you can hold them to, not the one in the sales pitch.</li>
</ol>
<p>The process is similar to Maharashtra’s. Our guide on <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a> explains in more detail what to look for in a RERA registration.</p>

<h2>Checklist before you book in Bengaluru</h2>
<ol>
  <li><strong>Check the khata.</strong> Ask whether the property will have an A-khata or a B-khata. It affects loans, building approvals and resale, so get your lawyer to confirm it.</li>
  <li><strong>Ask about water supply.</strong> In parts of the city, new projects rely on borewells or tankers. Ask how the project will get water and what it costs.</li>
  <li><strong>Check the commute at peak hours.</strong> Traffic on the Outer Ring Road and around Whitefield and Sarjapur can be slow. Open each project on the <a href="/map">live map</a> to see the roads and metro lines around it.</li>
  <li><strong>Compare carpet area</strong> and work out the price per sq ft on carpet area, not on the “3 BHK” label.</li>
  <li><strong>Budget for the extra costs:</strong> stamp duty, registration and GST on under-construction homes. Confirm the current Karnataka rates with your lawyer before you book.</li>
</ol>

<h2>FAQs: New projects in Bengaluru</h2>
<h3>What is the cheapest new project in Bengaluru?</h3>
<p>Among the projects on our map, ${h.link(191)} starts at ₹90 Lacs and ${h.link(304)} in Bengaluru East at ₹97 Lacs. Prices for many other projects aren’t listed yet, so ask the developer for a price sheet.</p>
<h3>Which area of Bengaluru has the most new projects?</h3>
<p>On our map, Bengaluru East (Whitefield and around), Anekal (Sarjapur and the south-east) and Bengaluru South have the most new launches, with more than 20 projects each.</p>
<h3>Which Bengaluru projects can I move into soonest?</h3>
<p>${h.link(355)} (January 2028), ${h.link(313)} and ${h.link(372)} (March 2028) have the earliest possession dates among the projects in this guide.</p>
<h3>Where can I see all Bengaluru projects on a map?</h3>
<p>Open the <a href="/cities/bengaluru">Bengaluru page</a> for the full list, or the <a href="/map">interactive map</a>. Also looking at Mumbai? Read our guide to <a href="/blog/new-projects-in-mumbai-andheri-borivali-south-mumbai">new projects in Mumbai</a>.</p>

<blockquote>Prices, configurations and possession dates are as listed on Mappingg in October 2026 and may change. Always confirm with the developer and on the Karnataka RERA website before you book.</blockquote>
`,
  };
}

function mumbaiArticle(h) {
  return {
    slug: 'new-projects-in-mumbai-andheri-borivali-south-mumbai',
    title: 'New Projects in Mumbai (2026): South Mumbai, Bandra, Khar, Andheri, Borivali & Kurla',
    seo_title: 'New Projects in Mumbai 2026: Prices & MahaRERA',
    seo_description:
      'New residential projects in Mumbai — Worli, Sewri, Sion, Bandra, Khar, Andheri, Borivali & Kurla — with prices, configurations, possession dates and MahaRERA numbers. Studios from ₹70 Lacs.',
    excerpt:
      'Every Mumbai project on our map, from studio homes in Andheri East and family 2–4 BHKs in Sion to sea-facing residences in Worli, Khar and Bandra — sorted by area, with MahaRERA numbers.',
    tags: ['Mumbai', 'Andheri', 'Borivali', 'South Mumbai', 'New Projects'],
    cover: {
      theme: 'dusk',
      kicker: 'City guide',
      lines: ['New Projects in', 'Mumbai', '2026 Buyer’s Guide'],
      stats: [['35+', 'projects tracked'], ['₹70 L', 'studios from'], ['MahaRERA', 'numbers listed']],
      tagline: 'Pune & Mumbai’s live real-estate map',
    },
    content: `
<p>Looking for <strong>new projects in Mumbai</strong>? Land is scarce in Mumbai, so most new homes come from redevelopment of old buildings and mill lands, or from tall towers on small plots. That makes it more important than in most cities to check exactly what you are buying. On the <a href="/cities/mumbai">Mappingg map of Mumbai &amp; MMR</a> we track more than 35 projects inside the city, and most of them show a MahaRERA number. This guide sorts them by area.</p>

<h2>How Mumbai is divided</h2>
<p>MahaRERA lists Mumbai projects by district and taluka, which is how the areas are named on our map:</p>
<ul>
  <li><strong>${h.loc('Mumbai City')}:</strong> the island city, from Colaba and Worli up to Sewri, Dadar and Sion.</li>
  <li><strong>${h.loc('Andheri')}:</strong> the western suburbs from Bandra and Khar to Andheri.</li>
  <li><strong>${h.loc('Borivali')}:</strong> the northern western suburbs, from Goregaon and Malad to Borivali and Dahisar.</li>
  <li><strong>${h.loc('Kurla')}:</strong> the eastern suburbs, including Kurla, Ghatkopar, Chembur and beyond.</li>
</ul>

${h.gallery([137, 139, 140, 141, 142, 145], 'Mumbai')}

<h2>South and Central Mumbai</h2>
<p>The island city has some of the biggest launches on our map. Raymond Realty’s The Address by GS in Sion has five towers registered separately (${h.link(288, 'A')}, ${h.link(280, 'B')}, ${h.link(287, 'C')}, ${h.link(286, 'D')} and ${h.link(279, 'E')}), all with 2, 3 and 4 BHK homes. Lodha has ${h.link(276)} with 3 and 4 BHK homes and ${h.link(277)}. ${h.link(289)} by Rustomjee offers 2 and 3 BHK homes, and ${h.link(278)} by K Raheja Corp and ${h.link(399)} are also under construction.</p>
<p>Bombay Realty’s Three ICC is registered as three separate wings: ${h.link(290)}, ${h.link(285)} and ${h.link(284)}. That’s a good example of why you should check the MahaRERA number for your own wing, not just the project.</p>
${h.table([288, 280, 287, 286, 279, 276, 277, 289, 278, 290, 285, 284, 399], 'New projects in South & Central Mumbai')}

<h2>Bandra, Khar and Andheri</h2>
<p>At the top of the market, ${h.link(195)} by Panchshil Realty in Bandra West offers 4.5 BHK residences at ₹23 Cr, due in December 2028. In Khar West, Platinum Corp’s ${h.link(137)} starts at ₹6 Cr for 2 and 3 BHK homes, and ${h.link(143)} is also under construction. Godrej Properties has two phases of Godrej Bandra Bay (${h.link(275, 'Phase 2')} and ${h.link(274, 'Phase 3')}).</p>
<p>Andheri West has four Platinum Corp projects: ${h.link(139)}, ${h.link(140)}, ${h.link(141)} and ${h.link(142)}. Several offer “Jodi” options, where two adjoining flats are combined into one larger home. For a lower budget, ${h.link(145)} in Andheri East offers studio apartments for about ₹70–80 Lacs, due in December 2028.</p>
${h.table([195, 137, 143, 145, 139, 140, 141, 142], 'Projects in Bandra, Khar & Andheri')}
<p>Other projects in the Andheri taluka include ${h.link(387)} (3 BHK), ${h.link(282)}, ${h.link(400)}, ${h.link(402)} and ${h.link(404)}. ${h.link(281)} and ${h.link(283)} by Lotus Developers are commercial projects.</p>

<h2>Borivali, Malad and Goregaon</h2>
<p>The northern suburbs offer more space for the money. Projects on our map include ${h.link(273)} by Raheja Universal, ${h.link(383)} by Arkade Developers, ${h.link(403)} by Pranav Constructions, ${h.link(405)}, and two HUM Developers projects, ${h.link(406)} and ${h.link(407)}. ${h.link(397)} is a commercial tower.</p>
${h.table([273, 383, 403, 405, 406, 407, 398], 'New projects in the Borivali taluka')}

<h2>Kurla and the eastern suburbs</h2>
<p>${h.link(396)} by Matrix Constructions and ${h.link(401)} are under construction in the Kurla taluka.</p>
${h.table([396, 401], 'New projects in the Kurla taluka')}

<h2>Looking beyond city limits?</h2>
<p>If Mumbai prices are beyond your budget, the wider MMR offers far more space for the money. ${h.link(250)} in Vasai West is an upcoming project with 2, 3 and 4 BHK homes from ₹1.25 Cr to ₹2.25 Cr. Also see our guides to <a href="/blog/new-projects-in-navi-mumbai">new projects in Navi Mumbai</a> and <a href="/blog/new-projects-in-kalyan-dombivli-palava-thane">Kalyan, Dombivli, Palava &amp; Thane</a>.</p>

<h2>Checklist before you book in Mumbai</h2>
<ol>
  <li><strong>Verify the MahaRERA number for your wing or tower.</strong> Large projects register each wing or phase separately. Here’s <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
  <li><strong>For redevelopment projects, read the details.</strong> Ask how many flats go to existing residents and how many are for sale, and check that the society has signed the development agreement.</li>
  <li><strong>Compare carpet area.</strong> Mumbai flats are small and expensive, so the price per sq ft of carpet area matters more than the BHK label.</li>
  <li><strong>Check parking.</strong> Many towers have limited or puzzle parking, which may cost extra.</li>
  <li><strong>Budget for stamp duty.</strong> In Mumbai it is 6% (5% stamp duty plus 1% metro cess), with a 1% concession for women buyers, plus registration and GST on under-construction homes. Our guide to <a href="/blog/stamp-duty-registration-charges-pune">stamp duty and registration charges</a> explains how these costs add up.</li>
</ol>

<h2>FAQs: New projects in Mumbai</h2>
<h3>What is the cheapest new project in Mumbai on Mappingg?</h3>
<p>Among the projects with a listed price, ${h.link(145)} in Andheri East has studio apartments for about ₹70–80 Lacs. Many Mumbai projects don’t list prices on our map yet, so ask the developer for a price sheet.</p>
<h3>What is a Jodi flat?</h3>
<p>A Jodi flat is two adjoining flats sold together so they can be combined into one larger home. Make sure the agreement and the MahaRERA-approved plans allow the combination.</p>
<h3>What do Mumbai MahaRERA numbers starting with PR, PC and PM mean?</h3>
<p>Newer MahaRERA numbers start with PR for residential, PC for commercial and PM for mixed-use projects. For example, ${h.link(281)} (<code>PC1180002602099</code>) is a commercial project.</p>
<h3>Where can I see all Mumbai projects on a map?</h3>
<p>Open the <a href="/cities/mumbai">Mumbai &amp; MMR page</a> for the full list, or the <a href="/map">interactive map</a>.</p>

<blockquote>Prices, configurations and possession dates are as listed on Mappingg in October 2026 and may change. Always confirm with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function centralPuneArticle(h) {
  return {
    slug: 'new-projects-in-kothrud-koregaon-park-central-pune',
    title: 'New Projects in Kothrud, Koregaon Park, Kalyani Nagar & Central Pune (2026)',
    seo_title: 'New Projects in Kothrud & Koregaon Park Pune 2026',
    seo_description:
      'New flats in Kothrud, Warje, Koregaon Park, Kalyani Nagar, the old city peths, NIBM & Undri — prices from ₹62 Lacs, BHK options, possession dates and MahaRERA numbers.',
    excerpt:
      'Established Pune neighbourhoods rarely get new projects, so each launch matters. Here are the new homes in Kothrud, Warje, Koregaon Park, Kalyani Nagar, the peths, NIBM and Undri, with prices, possession dates and MahaRERA numbers.',
    tags: ['Kothrud', 'Koregaon Park', 'Kalyani Nagar', 'Pune', 'New Projects'],
    cover: {
      theme: 'ember',
      kicker: 'Locality guide',
      lines: ['New Projects in', 'Kothrud, KP &', 'Central Pune'],
      stats: [['₹62 L', '2 BHK from'], ['2–5 BHK', 'plus shops'], ['2026–31', 'possession']],
    },
    content: `
<p>Most new homes in Pune are coming up on the city’s edges: Hinjewadi, Wagholi, Kharadi and beyond. Buyers who want to stay in <strong>Kothrud, Koregaon Park, Kalyani Nagar or the old city</strong> have far fewer choices, because land in these established areas is scarce and most new supply comes from redevelopment. This guide lists the new projects in these neighbourhoods on <a href="/map">Mappingg’s live map</a>, plus the closest options in South Pune, with prices, possession dates and MahaRERA numbers where the developer has shared them.</p>

<h2>Why buy in an established Pune neighbourhood?</h2>
<ul>
  <li><strong>Everything is already built:</strong> schools, hospitals, markets and roads are in place, so you are not waiting years for the area to develop.</li>
  <li><strong>Metro access:</strong> Kothrud and Kalyani Nagar are both on the Pune Metro’s Aqua Line, which runs from Vanaz to Ramwadi.</li>
  <li><strong>Steady resale demand:</strong> people who grew up in these areas tend to want to stay, which supports resale value.</li>
  <li><strong>The trade-off:</strong> prices per sq ft are higher, plots are smaller and many projects are redevelopments, so you get fewer amenities than in a large suburban township.</li>
</ul>

${h.gallery([209, 161, 164, 38, 194, 146])}

<h2>New projects in Kothrud, Warje and Bhugaon</h2>
<p>Kothrud is West Pune’s best-known family neighbourhood, and most new launches here are by Kundan Spaces and Majestique Landmark. Near ${h.loc('Kothrud', 'Vanaz')}, ${h.link(209)} offers 2, 3 and 4 BHK homes from ₹1.75 Cr to ₹4.15 Cr, due in December 2028, and ${h.link(161)} by Kundan Spaces has 2, 2.5 and 3 BHK homes next to Vanaz Metro Station (price on request). In Dahanukar Colony, ${h.link(159)} lists 3 BHK homes of 1,115 sq ft at ₹2.7 Cr, 3.5 BHK homes at ₹3.7 Cr and 4 BHK homes at ₹4.9 Cr, with retail shops from ₹1.2 Cr. ${h.link(160)}, also in Dahanukar Colony, combines high-street shops with 3, 3.5 and 4 BHK homes from ₹2.70 Cr.</p>
<p>For a lower budget, look just beyond Kothrud. ${h.link(266)} in Bhugaon, off Paud Road, offers 2, 3 and 4 bedroom homes from ₹82 Lacs to ₹1.6 Cr, due in 2028 (MahaRERA <code>P52100078709</code>). Near Chandani Chowk in ${h.loc('Warje')}, ${h.link(214)} offers 2 BHK homes from ₹1.10 Cr to ₹1.64 Cr, due in December 2028.</p>
${h.table([209, 161, 159, 160, 266, 214], 'New projects in Kothrud, Warje & Bhugaon')}
<p>For shops and offices, ${h.link(220)} in Vanaz has units from ₹1.8 Cr, due in June 2027. In ${h.loc('Aundh')}, ${h.link(181)} by ASAP Spaces offers 4.5 BHK residences from ₹4.80 Cr, due in November 2026.</p>

<h2>New projects in Koregaon Park and Kalyani Nagar</h2>
<p>Koregaon Park and Kalyani Nagar are East Pune’s premium addresses, close to the airport, Kharadi’s offices and the city’s best-known restaurants. Most new homes here are large 3, 4 and 5 BHK apartments. The exception is ${h.link(164)} by Kundan Spaces in Koregaon Park NX, near Ghorpadi, which offers 2, 3 and Jodi 4 BHK homes from ₹1.20 Cr and is nearing possession.</p>
<p>In ${h.loc('Koregaon Park')}, ${h.link(118)} on Lane 5 offers 3, 3.5 and 4.5 BHK homes from ₹4.59 Cr (December 2028), and ${h.link(38)} on North Main Road in the KP Annexe offers 3, 4 and 5 BHK homes from ₹3.86 Cr (June 2029). In ${h.loc('Kalyani Nagar')}, ${h.link(194)} has 3 and 4 BHK homes from ₹3.58 Cr to ₹4.33 Cr (September 2028), and ${h.link(103)} has 3, 4 and 5 BHK homes from ₹4.25 Cr (December 2030). Next door in ${h.loc('Viman Nagar')}, ${h.link(136)} offers 3.5 and 4.5 BHK homes from ₹3.72 Cr.</p>
${h.table([164, 118, 38, 194, 103, 136], 'New projects in Koregaon Park, Kalyani Nagar & Viman Nagar')}
<p>At the very top of the market, ${h.link(197)} in Kalyani Nagar is ready to move, from ₹15.58 Cr. Our guide to <a href="/blog/luxury-flats-villas-in-pune">luxury flats and villas in Pune</a> covers more homes above ₹3 Cr.</p>

<h2>New projects in the old city: Sadashiv Peth and Mangalwar Peth</h2>
<p>In the peths, new homes almost always come from redeveloping old wadas and buildings. ${h.link(146)} by Naiknavare Developers in ${h.loc('Sadashiv Peth')} is a mixed-use project with shops, offices and 2, 3 and 4 BHK homes from ₹1.09 Cr, due in December 2029. In ${h.loc('Mangalwar Peth')}, ${h.link(168)} by Birla Estate offers 2, 3 and 4 BHK homes from ₹1.73 Cr, due in September 2031 (MahaRERA <code>PR1262022501044</code>).</p>
${h.table([146, 168], 'New projects in the old city')}
<p>For retail, ${h.link(254)} in Sadashiv Peth has showrooms and offices from ₹84 Lacs and ${h.link(158)} on Laxmi Road has premium shops and showrooms. Our guide to <a href="/blog/commercial-property-office-space-in-pune">commercial property in Pune</a> covers them in more detail.</p>

<h2>South Pune: NIBM and Undri</h2>
<p>If central Pune is beyond your budget, NIBM and Undri offer the lowest prices in this guide while staying close to Camp and Kondhwa. ${h.link(211)} at Undri Chowk has 2 and 3 BHK homes from ₹62 Lacs to ₹82 Lacs, due in December 2027. In ${h.loc('NIBM')}, ${h.link(235)} offers 2 and 3 BHK homes from ₹90 Lacs to ₹1.4 Cr, due in December 2026 (MahaRERA <code>PM1260002501030</code>), and ${h.link(109)} by VTP Group has shops and showrooms.</p>
${h.table([211, 235], 'New projects in NIBM & Undri')}
<p>Our guide to <a href="/blog/flats-under-1-crore-in-pune">flats under ₹1 crore in Pune</a> lists more options at this budget across the city.</p>

<h2>Checklist for buying in an established neighbourhood</h2>
<ol>
  <li><strong>For redevelopment projects, check the society’s consent.</strong> Ask whether the existing residents have signed the development agreement and how many flats go to them versus how many are for sale.</li>
  <li><strong>Verify the MahaRERA number for your wing.</strong> Here’s <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
  <li><strong>Check parking.</strong> Small plots often mean stack or puzzle parking, which may cost extra.</li>
  <li><strong>Compare carpet area.</strong> Prices per sq ft are high here, so a 100 sq ft difference can mean ₹15–25 Lacs.</li>
  <li><strong>Check the documents.</strong> Our guide to the <a href="/blog/documents-to-check-before-buying-flat-pune">documents to check before buying a flat in Pune</a> covers the approvals, title and RERA papers to ask for.</li>
</ol>

<h2>FAQs: New projects in central Pune</h2>
<h3>What is the cheapest new project in Kothrud?</h3>
<p>Among the projects on our map, ${h.link(266)} in Bhugaon, off Paud Road, starts at ₹82 Lacs. Inside Kothrud itself, ${h.link(209)} near Vanaz starts at ₹1.75 Cr.</p>
<h3>Are there 2 BHK flats in Koregaon Park?</h3>
<p>Yes, but few. ${h.link(164)} in Koregaon Park NX offers 2 BHK homes from ₹1.20 Cr. Most other new projects in Koregaon Park and Kalyani Nagar are 3 BHK and larger, starting above ₹3.5 Cr.</p>
<h3>Which projects in this guide are closest to possession?</h3>
<p>${h.link(164)} is nearing possession, ${h.link(181)} in Aundh is due in November 2026 and ${h.link(235)} in NIBM in December 2026. Looking for a home you can move into now? Browse <a href="/status/ready-to-move">ready-to-move projects</a>.</p>
<h3>Where can I see all these projects on a map?</h3>
<p>Open the <a href="/map">interactive map</a>, or browse by area: ${h.loc('Kothrud')}, ${h.loc('Koregaon Park')}, ${h.loc('Kalyani Nagar')}, ${h.loc('NIBM')} and ${h.loc('Undri')}. Comparing more localities? Read our guide to the <a href="/blog/best-areas-to-buy-property-in-pune">best areas to buy property in Pune</a>.</p>

<blockquote>Prices, configurations and possession dates are as listed on Mappingg in October 2026. Developers may change them at any time, so always confirm with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function documentsArticle(h) {
  return {
    slug: 'documents-to-check-before-buying-flat-pune',
    title: 'Documents to Check Before Buying a Flat in Pune (2026 Checklist)',
    seo_title: 'Documents to Check Before Buying a Flat in Pune',
    seo_description:
      'The complete document checklist for buying a flat in Pune — MahaRERA registration, title search, 7/12 extract, commencement & occupancy certificates, agreement for sale and resale papers.',
    excerpt:
      'Before you pay for a flat in Pune, ask for these documents: the MahaRERA registration, title search, land records, building approvals, occupancy certificate and, for resale flats, the society papers. Here is what each one proves.',
    tags: ['Home Buying Guide', 'Property Documents', 'Pune', 'MahaRERA', 'Maharashtra'],
    cover: {
      theme: 'slate',
      kicker: 'Buyer’s guide',
      lines: ['Documents to Check', 'Before Buying a', 'Flat in Pune'],
      stats: [['12', 'key documents'], ['30 yrs', 'title search'], ['OC', 'before you move in']],
    },
    content: `
<p>A flat is usually the most expensive thing you will ever buy, and most problems that buyers in Pune face later (delays, title disputes, no water connection, trouble getting a loan or reselling) can be spotted early in the paperwork. This checklist explains <strong>which documents to check before buying a flat in Pune</strong>, what each one proves and where to get it. Most of it applies across Maharashtra.</p>

<h2>Quick checklist</h2>
<div class="table-scroll"><table>
<caption>Documents to ask for when buying a flat in Pune</caption>
<thead><tr><th>Document</th><th>What it proves</th><th>New flat</th><th>Resale flat</th></tr></thead>
<tbody>
<tr><td>MahaRERA registration</td><td>The project is registered and has a committed completion date</td><td>Yes</td><td>If still under construction</td></tr>
<tr><td>Title search report</td><td>The seller has clear ownership of the land and flat</td><td>Yes</td><td>Yes</td></tr>
<tr><td>7/12 extract or property card</td><td>Who owns the land, as per government land records</td><td>Yes</td><td>Yes</td></tr>
<tr><td>Development agreement &amp; power of attorney</td><td>The developer has the landowner’s permission to build and sell</td><td>Yes</td><td>—</td></tr>
<tr><td>Approved building plan</td><td>The building and your flat were sanctioned by the planning authority</td><td>Yes</td><td>Yes</td></tr>
<tr><td>Commencement certificate (CC)</td><td>Construction was allowed to start, and up to which floor</td><td>Yes</td><td>—</td></tr>
<tr><td>Occupancy certificate (OC)</td><td>The building is complete as approved and fit to live in</td><td>At possession</td><td>Yes</td></tr>
<tr><td>Bank NOC / mortgage details</td><td>Any loan on the project or flat won’t affect your unit</td><td>If mortgaged</td><td>If on loan</td></tr>
<tr><td>Allotment letter &amp; agreement for sale</td><td>Your flat, price, payment plan and possession date</td><td>Yes</td><td>Yes</td></tr>
<tr><td>Index II</td><td>The sale agreement was registered with the sub-registrar</td><td>After registration</td><td>For every past sale</td></tr>
<tr><td>Society share certificate &amp; NOC</td><td>The seller is a society member and the society has no objection</td><td>—</td><td>Yes</td></tr>
<tr><td>Tax, electricity &amp; maintenance receipts</td><td>No unpaid dues pass to you</td><td>—</td><td>Yes</td></tr>
</tbody></table></div>

<h2>1. MahaRERA registration</h2>
<p>For any under-construction project, start here. Under RERA, a project that must be registered cannot be advertised, booked or sold until it has a MahaRERA number. The MahaRERA website also shows the promoter, the approved plans, the registered carpet areas and the completion date the developer has committed to. Here’s <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a> step by step. Mappingg shows the number on each <a href="/projects">project page</a> wherever the developer has shared it.</p>

<h2>2. Title search report</h2>
<p>A lawyer searches the records at the sub-registrar’s office, usually going back 30 years, to trace who has owned the land and whether it has been mortgaged, sold twice or is under dispute. The result is a title search report and title certificate. Many developers share one from their own lawyer. For a large purchase it is worth paying your own lawyer to check it independently. Banks also run their own legal check before approving a home loan on a project.</p>

<h2>3. Land records: 7/12 extract or property card</h2>
<p>The <strong>7/12 extract</strong> (saat-baara utara) records who owns a piece of land and what it is used for. It is the main land record for land outside city survey limits, which covers much of the land on Pune’s edges. Inside older city areas, the equivalent is the <strong>property card</strong>. Both can be checked online on the Maharashtra government’s land records portal. Check that the owner’s name matches the landowner in the development agreement, and look for any loans or court cases noted on it.</p>
<p>If the land was once agricultural, ask for the <strong>non-agricultural (NA) order</strong> or proof that the land is treated as non-agricultural under the current rules, so that it can legally be used for housing.</p>

<h2>4. Development agreement and power of attorney</h2>
<p>In many Pune projects, the developer does not own the land. Instead, the landowner signs a development agreement and a power of attorney that let the developer build and sell flats. Check that these are registered, that they cover your building and that the developer is allowed to sell your flat (some flats may be reserved for the landowner).</p>

<h2>5. Approved building plan and commencement certificate</h2>
<p>The planning authority approves the building plan and issues a <strong>commencement certificate (CC)</strong> before work can start. In Pune that is the PMC or PCMC inside city limits, and PMRDA for most of the surrounding region. A CC may cover only some floors at first, so check that it covers the floor you are buying. Compare your flat’s layout and carpet area with the approved plan, not just the brochure.</p>

<h2>6. Occupancy certificate (OC)</h2>
<p>The <strong>occupancy certificate</strong> confirms the building was completed as approved and is fit to live in. Without it, you may struggle to get permanent water and electricity connections, a home loan or a buyer when you sell. For a ready-to-move flat, ask to see the OC before you pay. For an under-construction flat, the OC should be in place when you take possession. Our guide to <a href="/blog/ready-to-move-vs-under-construction-flats-pune">ready-to-move vs under-construction flats</a> explains why it matters when you compare the two.</p>

<h2>7. Bank NOC and mortgage details</h2>
<p>Developers often take construction loans against the land or the project. That is normal, but you should know about it. Ask whether the project is mortgaged and, if so, for an NOC from the lender confirming it has no objection to your flat being sold. For a resale flat with a home loan, the seller’s bank must release the original documents and give a letter confirming the loan is closed.</p>

<h2>8. Allotment letter and agreement for sale</h2>
<p>The allotment letter confirms your flat number, price and payment plan. Under RERA, a developer cannot take more than 10% of the price before signing a <strong>registered agreement for sale</strong>. The agreement should list the carpet area, the price, the payment schedule, the possession date, the amenities and the penalty if the developer is late. Read it before you sign, and make sure stamp duty is paid on it. Our guide to <a href="/blog/stamp-duty-registration-charges-pune">stamp duty and registration charges in Pune</a> explains the costs.</p>

<h2>9. Index II</h2>
<p>Once a sale agreement is registered, the sub-registrar records it, and the extract of that record is called <strong>Index II</strong>. Keep yours safe. For a resale flat, ask for the Index II of every earlier sale, so you can confirm the chain of ownership is complete and registered.</p>

<h2>Extra documents for a resale flat</h2>
<ul>
  <li><strong>The full chain of agreements</strong>, from the original sale by the developer to the current owner.</li>
  <li><strong>Society share certificate</strong> in the seller’s name, and an <strong>NOC from the society</strong> for the sale.</li>
  <li><strong>Conveyance deed:</strong> check whether the developer has transferred the land and building to the society. If not, the society may need to apply for deemed conveyance.</li>
  <li><strong>Property tax, electricity and maintenance receipts</strong> up to date, plus a letter from the society confirming no dues.</li>
  <li><strong>OC and approved plan</strong>, to confirm the flat hasn’t been altered or extended illegally.</li>
</ul>

<h2>Red flags</h2>
<ul>
  <li>The developer won’t share the title report, approvals or MahaRERA number, or says they are “in process” when asking you to pay.</li>
  <li>The name on the 7/12 extract or property card doesn’t match the landowner or developer.</li>
  <li>The CC doesn’t cover your floor, or the flat on offer isn’t in the approved plan.</li>
  <li>A ready-to-move flat with no OC.</li>
  <li>Requests to pay in cash, or to an individual instead of the developer’s project account.</li>
</ul>

<h2>Shortlisting projects?</h2>
<p>Use the <a href="/map">live map</a> to compare projects by location, price and possession date, and see the MahaRERA number on each project page. If you need a home soon, browse <a href="/status/ready-to-move">ready-to-move projects</a>, where you can ask to see the OC straight away. Projects nearing possession, such as ${h.link(164)} in Koregaon Park NX, should be close to getting theirs. Planning the money side too? Read our guide to <a href="/blog/home-loan-emi-eligibility-pune">home loan EMI and eligibility</a>.</p>

<h2>FAQs: Property documents in Pune</h2>
<h3>Can I buy a flat without an occupancy certificate?</h3>
<p>You can sign the agreement while a project is under construction, but don’t take possession of or pay the final amount for a completed flat until the OC is issued. Without it you may face problems with utilities, loans and resale.</p>
<h3>How many years should a title search cover?</h3>
<p>Lawyers and banks usually check at least 30 years of records.</p>
<h3>Where can I check the 7/12 extract and property card?</h3>
<p>On the Maharashtra government’s land records portal (Mahabhumi). You can view them online and download digitally signed copies for a small fee.</p>
<h3>Does a home loan approval mean the documents are fine?</h3>
<p>It is a good sign, because the bank runs its own legal and technical check. But the bank is protecting its loan, not you, so still have the key documents checked by your own lawyer.</p>

<blockquote>This guide is general information, not legal advice. Rules and procedures change, so for a specific purchase have the documents checked by a property lawyer and verify project details on the official MahaRERA website.</blockquote>
`,
  };
}

function carpetAreaArticle() {
  return {
    slug: 'carpet-area-vs-built-up-vs-super-built-up-area',
    title: 'Carpet Area vs Built-up vs Super Built-up Area: What You Actually Pay For (RERA Guide)',
    seo_title: 'Carpet Area vs Built-up vs Super Built-up Area (RERA)',
    seo_description:
      'What carpet, built-up and super built-up area mean under RERA, how loading works, and how to compare flats by price per sq ft of carpet area.',
    excerpt:
      'A flat sold as 1,050 sq ft may have only 700 sq ft of usable floor. Here is what carpet, built-up and super built-up area mean under RERA, and how to compare two flats fairly.',
    tags: ['Carpet Area', 'RERA', 'Home Buying Guide', 'Pune', 'Price per sq ft'],
    cover: {
      theme: 'metro',
      kicker: 'Buyer’s guide',
      lines: ['Carpet vs', 'Built-up vs', 'Super Built-up'],
      stats: [['Sec 2(k)', 'RERA definition'], ['10.764', 'sq ft per sq m'], ['±3%', 'allowed variation']],
    },
    content: `
<p>Two flats can be advertised at the same size and still have very different amounts of floor you can actually use. The difference is in which “area” the number refers to: <strong>carpet</strong>, <strong>built-up</strong> or <strong>super built-up</strong>. Since RERA, the carpet area is the figure that counts. This guide explains each term, how “loading” inflates the advertised size, and how to compare flats fairly.</p>

<h2>Carpet area: the floor you can use</h2>
<p>The Real Estate (Regulation and Development) Act, 2016 defines carpet area in <strong>Section 2(k)</strong> as the <em>net usable floor area of an apartment</em>. It:</p>
<ul>
  <li><strong>includes</strong> the area under the internal partition walls of the flat;</li>
  <li><strong>excludes</strong> the external walls, the area under service shafts, and your exclusive balcony, verandah and open terrace.</li>
</ul>
<p>Under RERA, flats are sold on the basis of carpet area, and the carpet area must be stated in the agreement for sale. That is why MahaRERA project pages and agreements show it, usually in square metres.</p>

<h2>Built-up area</h2>
<p>Built-up area is the carpet area <strong>plus</strong> the thickness of the external walls and, as most developers use the term, the balconies and dry areas that belong to your flat. It is not defined in the RERA Act, so different developers count it differently. As a rough guide, it is often 10–20% more than the carpet area.</p>

<h2>Super built-up area (saleable area)</h2>
<p>Super built-up area adds your share of the <strong>common areas</strong> to the built-up area: lobbies, staircases, lift wells, corridors, and sometimes the clubhouse, gym or other amenities. The share of common area added is called <strong>loading</strong>. Before RERA, many flats were priced on super built-up area, which made a flat look larger and the rate per sq ft look lower.</p>

<div class="table-scroll"><table>
<caption>The three areas at a glance</caption>
<thead><tr><th></th><th>Carpet area</th><th>Built-up area</th><th>Super built-up area</th></tr></thead>
<tbody>
<tr><td>What it covers</td><td>Usable floor inside the flat, including internal walls</td><td>Carpet + external walls + your balconies and dry areas</td><td>Built-up + your share of common areas</td></tr>
<tr><td>Defined in the RERA Act?</td><td>Yes, Section 2(k)</td><td>No</td><td>No</td></tr>
<tr><td>Typical size vs carpet</td><td>—</td><td>Often 10–20% more</td><td>Often 30–50% more</td></tr>
</tbody></table></div>
<p>The percentages are typical ranges, not rules. Always ask for the exact carpet area of the flat you are buying.</p>

<h2>Worked example: the same flat, three prices per sq ft</h2>
<p>Take a 2 BHK priced at ₹1 crore, with a RERA carpet area of 700 sq ft. The brochure calls it a 1,050 sq ft flat (super built-up).</p>
<div class="table-scroll"><table>
<caption>One ₹1 crore flat, measured two ways</caption>
<thead><tr><th>Area used</th><th>Size</th><th>Price per sq ft</th></tr></thead>
<tbody>
<tr><td>Super built-up</td><td>1,050 sq ft</td><td>₹9,524</td></tr>
<tr><td>RERA carpet</td><td>700 sq ft</td><td>₹14,286</td></tr>
</tbody></table></div>
<p>The loading here is 50% (1,050 ÷ 700 = 1.5). The flat is no cheaper because its advertised rate is lower; it is the same flat. Only the price per sq ft of <strong>carpet</strong> area tells you what you pay for usable space.</p>

<h2>How to compare two flats fairly</h2>
<p>Divide the all-inclusive price by the RERA carpet area. For example:</p>
<div class="table-scroll"><table>
<caption>Comparing two flats by carpet area</caption>
<thead><tr><th>Flat</th><th>Price</th><th>RERA carpet area</th><th>Price per sq ft of carpet</th></tr></thead>
<tbody>
<tr><td>Flat A</td><td>₹95 Lacs</td><td>650 sq ft</td><td>₹14,615</td></tr>
<tr><td>Flat B</td><td>₹1.02 crore</td><td>720 sq ft</td><td>₹14,167</td></tr>
</tbody></table></div>
<p>Flat B costs more in total but less for every square foot you can use. Check that both prices include the same things (parking, floor rise, club membership, GST), or the comparison won’t be fair. Our guide to <a href="/blog/stamp-duty-registration-charges-pune">stamp duty and hidden costs</a> lists what to ask for.</p>

<h2>Balconies, terraces and “usable carpet”</h2>
<p>Some brochures quote a “usable carpet” or “carpet + balcony” figure. Balconies and terraces are useful space, but under RERA they are not part of the carpet area. If a developer shows them, make sure they are listed separately, and compare flats on the RERA carpet area alone.</p>

<h2>Square metres and square feet</h2>
<p>MahaRERA documents usually give areas in square metres. <strong>1 sq m = 10.764 sq ft</strong>, so a carpet area of 65 sq m is about 700 sq ft.</p>

<h2>What if the flat turns out smaller?</h2>
<p>MahaRERA’s model agreement for sale allows the final carpet area to vary by up to 3% from the agreed figure. If it is smaller by more than that, the developer has to refund the excess amount paid for the missing area; if it is larger, the developer can ask for payment only within the limit set in the agreement. Read this clause in your agreement before you sign it, and measure the flat at possession.</p>

<h2>Checklist before you book</h2>
<ol>
  <li>Ask for the <strong>RERA carpet area</strong> of the specific flat, in writing.</li>
  <li>Check it against the project’s MahaRERA page. Our guide shows <a href="/blog/how-to-check-maharera-registration-number">how to find it</a>.</li>
  <li>Get balconies, terraces and parking listed separately from the carpet area.</li>
  <li>Compare projects by <strong>all-inclusive price ÷ carpet area</strong>.</li>
  <li>Read the area-variation clause in the agreement.</li>
</ol>
<p>Shortlisting? Compare projects by location, price and possession date on the <a href="/map">live map</a>, or start with <a href="/blog/2-bhk-flats-in-pune">2 BHK</a> and <a href="/blog/3-bhk-flats-in-pune">3 BHK flats in Pune</a>.</p>

<h2>FAQs</h2>
<h3>Is the price of a flat based on carpet area under RERA?</h3>
<p>Yes. Under RERA, flats are sold on the basis of carpet area, and the agreement for sale must state it.</p>
<h3>Is a balcony included in carpet area?</h3>
<p>No. Section 2(k) of the RERA Act excludes exclusive balconies, verandahs and open terraces from the carpet area.</p>
<h3>What is a normal loading percentage?</h3>
<p>It varies by project. Super built-up area is often 30–50% more than the carpet area; projects with large amenities tend to have higher loading.</p>
<h3>How do I convert square metres to square feet?</h3>
<p>Multiply by 10.764. For example, 60 sq m × 10.764 = about 646 sq ft.</p>

<blockquote>This guide is general information, not legal advice. Check the carpet area and the terms of your agreement with the developer and a property lawyer before you book.</blockquote>
`,
  };
}

function possessionDelayArticle() {
  return {
    slug: 'possession-delay-rera-buyer-rights-maharera-complaint',
    title: 'Possession Delayed? Your Rights Under RERA and How to File a MahaRERA Complaint',
    seo_title: 'Flat Possession Delayed? RERA Rights & MahaRERA Complaint',
    seo_description:
      'Possession delayed? RERA Section 18 lets you take a refund with interest or claim interest for each month of delay. How it works and how to file on MahaRERA.',
    excerpt:
      'When the possession date in your agreement passes, RERA gives you a choice: leave the project with a refund and interest, or stay and get interest for every month of delay. Here is how it works in Maharashtra.',
    tags: ['RERA', 'MahaRERA', 'Possession Delay', 'Home Buyer Rights', 'Maharashtra'],
    cover: {
      theme: 'mint',
      kicker: 'Buyer’s rights',
      lines: ['Possession', 'Delayed? Your', 'RERA Rights'],
      stats: [['Sec 18', 'refund or interest'], ['MCLR+2%', 'interest rate'], ['5 yrs', 'defect liability']],
    },
    content: `
<p>An under-construction flat comes with a promised possession date. When that date passes, many buyers don’t know what they can do. The Real Estate (Regulation and Development) Act, 2016 (RERA) gives you clear rights, and in Maharashtra you can enforce them through MahaRERA. This guide explains them in plain language.</p>

<h2>Which date counts?</h2>
<p>Your rights are counted from the <strong>possession date in your registered agreement for sale</strong>. The developer may show a later “revised completion date” on the MahaRERA project page; that does not, by itself, change the date you agreed to. Keep a copy of the agreement and every payment receipt.</p>

<h2>Your two options under Section 18</h2>
<p>If the developer fails to complete the project or hand over possession by the agreed date, <strong>Section 18</strong> of the RERA Act lets you choose:</p>
<div class="table-scroll"><table>
<caption>What Section 18 gives you</caption>
<thead><tr><th>If you…</th><th>You are entitled to</th></tr></thead>
<tbody>
<tr><td>Withdraw from the project</td><td>A refund of the amount you paid, with interest at the prescribed rate, plus compensation</td></tr>
<tr><td>Stay in the project</td><td>Interest for every month of delay, until you are given possession</td></tr>
</tbody></table></div>
<p>Compensation is decided separately by MahaRERA’s adjudicating officer, based on the loss you can show.</p>

<h2>How much interest?</h2>
<p>In Maharashtra, the MahaRERA rules set the interest rate at the <strong>State Bank of India’s highest marginal cost of lending rate (MCLR) plus 2%</strong>. The same rate applies whether the developer pays you or you pay the developer late, so check the current SBI MCLR when you work out a claim.</p>

<h2>Other protections worth knowing</h2>
<ul>
  <li><strong>10% advance limit (Section 13):</strong> a developer cannot take more than 10% of the flat’s cost as an advance or application fee before a registered agreement for sale is signed.</li>
  <li><strong>Separate project account (Section 4):</strong> 70% of the money collected from buyers must be kept in a separate bank account and used only for that project’s land and construction.</li>
  <li><strong>Quarterly updates (Section 11):</strong> the developer must update the project’s progress on its MahaRERA page every quarter. Checking it regularly gives you early warning of a delay.</li>
  <li><strong>Five years of defect liability (Section 14):</strong> if you find a structural defect, or a defect in workmanship, quality or services, within five years of possession, the developer must fix it within 30 days at no charge. If they don’t, you can claim compensation.</li>
</ul>

<h2>Step by step: what to do when possession is late</h2>
<ol>
  <li><strong>Check the project’s MahaRERA page.</strong> Look at the quarterly progress, the revised completion date and any extension. Our guide shows <a href="/blog/how-to-check-maharera-registration-number">how to find a project on MahaRERA</a>.</li>
  <li><strong>Write to the developer.</strong> Ask, by email or letter, for the expected possession date and the delay interest due under Section 18. Keep copies of everything.</li>
  <li><strong>Decide: stay or exit.</strong> Staying means interest until possession; exiting means a refund with interest. Think about how far along the project is and how much you have paid.</li>
  <li><strong>Try conciliation.</strong> MahaRERA runs a conciliation and dispute resolution forum where buyers and developers can settle without a full hearing.</li>
  <li><strong>File a complaint.</strong> If that fails, file a complaint online on the MahaRERA website under Section 31, with your agreement, payment receipts and correspondence. Claims for compensation go to the adjudicating officer.</li>
  <li><strong>Appeal if needed.</strong> An order of MahaRERA can be appealed to the Maharashtra Real Estate Appellate Tribunal, generally within 60 days.</li>
</ol>

<h2>Before you book: how to lower the risk of delay</h2>
<ul>
  <li>Check the developer’s record on their earlier projects: were they delivered on time, and do any show long extensions?</li>
  <li>Compare the possession date in the agreement with the completion date on MahaRERA.</li>
  <li>Prefer a construction-linked payment plan, so your payments follow actual progress.</li>
  <li>Look at a <a href="/status/ready-to-move">ready-to-move flat</a> if you need a home by a fixed date. Our guide to <a href="/blog/ready-to-move-vs-under-construction-flats-pune">ready-to-move vs under-construction flats</a> weighs up the choice.</li>
  <li>Have the documents checked before you pay. See our list of <a href="/blog/documents-to-check-before-buying-flat-pune">documents to check before buying a flat</a>.</li>
</ul>

<h2>FAQs</h2>
<h3>Can I get a full refund if possession is delayed?</h3>
<p>Under Section 18, if you choose to withdraw, you are entitled to a refund of the amount paid with interest at the prescribed rate, plus compensation as decided by the adjudicating officer.</p>
<h3>Do I lose my rights if I stay in the project?</h3>
<p>No. If you stay, you are entitled to interest for every month of delay until possession.</p>
<h3>What interest rate applies in Maharashtra?</h3>
<p>SBI’s highest marginal cost of lending rate (MCLR) plus 2%, under the MahaRERA rules.</p>
<h3>Do I need a lawyer to file a MahaRERA complaint?</h3>
<p>You can file the complaint online yourself, but a lawyer can help with large claims, compensation and hearings.</p>

<blockquote>This guide is general information, not legal advice. Rules, rates and procedures change, and every case depends on its agreement and facts. For a claim, speak to a property lawyer and check the current procedure on the official MahaRERA website.</blockquote>
`,
  };
}

function siteVisitArticle() {
  return {
    slug: 'site-visit-checklist-before-buying-flat-pune',
    title: 'Site Visit Checklist: 25 Things to Check Before You Book a Flat in Pune',
    seo_title: 'Site Visit Checklist Before Buying a Flat in Pune',
    seo_description:
      'What to check on a site visit before booking a flat: the approach road, construction progress, the sample flat, water, parking, sunlight and the cost sheet.',
    excerpt:
      'A sample flat is built to impress. Here is what to check on the site itself, from the road you will drive every day to the water supply, so the flat you book matches the one you were shown.',
    tags: ['Site Visit', 'Home Buying Guide', 'Pune', 'Checklist', 'Under Construction'],
    cover: {
      theme: 'morning',
      kicker: 'Buyer’s checklist',
      lines: ['Site Visit', 'Checklist Before', 'You Book'],
      stats: [['25', 'things to check'], ['2 visits', 'peak + off-peak'], ['In writing', 'cost sheet']],
    },
    content: `
<p>Most buyers decide on a flat after one or two site visits. On those visits you are usually shown the sales office and a furnished sample flat, both designed to look their best. This checklist covers what to look at beyond them, so you can judge the project, the location and the deal before you pay a booking amount.</p>

<h2>Before you go</h2>
<ol>
  <li><strong>Check the RERA registration.</strong> Find the project on MahaRERA and note its registration number, promised completion date and the latest quarterly progress update. Our guide shows <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
  <li><strong>Shortlist on the map.</strong> Look at the project’s location, nearby schools, hospitals and metro stations, and other projects around it on the <a href="/map">live map</a>.</li>
  <li><strong>Ask for the carpet area and price in advance.</strong> Get the RERA carpet area of the flats you are interested in and the all-inclusive price, so the visit is about checking, not just listening. See <a href="/blog/carpet-area-vs-built-up-vs-super-built-up-area">carpet vs built-up vs super built-up area</a>.</li>
  <li><strong>Plan two visits.</strong> One on a weekday at peak hours, one on a weekend. Traffic, noise and the feel of the area change a lot between the two.</li>
</ol>

<h2>On the way: the location</h2>
<ol start="5">
  <li><strong>Drive your daily route.</strong> Time the trip from the site to your office, your children’s school and the nearest main road at the hour you would actually travel.</li>
  <li><strong>Look at the last kilometre.</strong> Is the approach road paved, wide enough for two cars and lit at night? A narrow internal road can matter more than distance from the highway.</li>
  <li><strong>Notice what is next door.</strong> Open land nearby may be built on later. Check for nallahs, low-lying ground (ask how it fared in the last monsoon), highways, railway lines, industrial units and the airport flight path, particularly around Lohegaon.</li>
  <li><strong>Check daily needs.</strong> Groceries, a pharmacy, a hospital and public transport within a short distance make a big difference to life after possession.</li>
</ol>

<h2>At the site: construction and quality</h2>
<ol start="9">
  <li><strong>Compare progress with the paperwork.</strong> If MahaRERA says the slabs are complete up to the 12th floor, you should see that on site. A large gap is an early warning of delay.</li>
  <li><strong>Look at the work, not just the finished lobby.</strong> Ask to see an under-construction floor. Check the quality of plaster, wall lines and how the site is kept. A tidy, safe site usually reflects a well-run project.</li>
  <li><strong>See the tower and floor you would buy.</strong> Your flat’s view, light and noise depend on the exact tower, floor and direction it faces. Ask to stand on that floor, or the closest one that is built.</li>
  <li><strong>Check sunlight and ventilation.</strong> Note which direction the living room and bedrooms face, and whether the windows open onto another tower a few metres away.</li>
  <li><strong>Ask about the building materials and fittings.</strong> Get the brands and specifications for flooring, windows, doors, plumbing and electrical fittings in writing, as part of the agreement.</li>
</ol>

<h2>The sample flat</h2>
<ol start="14">
  <li><strong>Ask what is not included.</strong> Sample flats often show false ceilings, wardrobes, modular kitchens, premium flooring and lighting that come at extra cost or not at all.</li>
  <li><strong>Measure it.</strong> Carry a measuring tape, or use your phone. Compare the room sizes with the floor plan of the flat you would buy. Sample flats sometimes use smaller furniture or remove internal walls to feel larger.</li>
  <li><strong>Check the actual layout.</strong> Your flat may be a mirror image, or a different unit type, from the sample. Confirm the exact unit number and its plan.</li>
</ol>

<h2>Water, power and parking</h2>
<ol start="17">
  <li><strong>Ask where the water will come from.</strong> Municipal supply, borewell or tankers? Many newer areas around Pune depend on tankers for years after possession, which adds to maintenance.</li>
  <li><strong>Ask about power backup.</strong> Is backup for lifts, common areas and your flat included, and up to what load?</li>
  <li><strong>Get parking in writing.</strong> Is the parking covered or open, and is a specific slot allotted? Check that the ramps and turning space suit the car you drive.</li>
  <li><strong>Check the amenities’ status.</strong> Find out which amenities, like the clubhouse or pool, are built and which are planned for a later phase, and when.</li>
</ol>

<h2>Questions for the sales team</h2>
<ol start="21">
  <li>What is the possession date in the agreement, and what is the completion date on MahaRERA?</li>
  <li>Which approvals are in place, and which are pending? (See our list of <a href="/blog/documents-to-check-before-buying-flat-pune">documents to check before buying a flat</a>.)</li>
  <li>What is the payment plan, and is it linked to construction stages?</li>
  <li>What will the monthly maintenance be, and how much is collected in advance?</li>
  <li>Can I have the full <strong>cost sheet</strong> in writing, including GST, parking, floor rise, club membership, maintenance deposit, stamp duty and registration? Our guide to <a href="/blog/stamp-duty-registration-charges-pune">stamp duty and hidden costs</a> lists what to look for.</li>
</ol>

<h2>After the visit</h2>
<p>Put your notes into a simple table so you can compare projects side by side:</p>
<div class="table-scroll"><table>
<caption>A simple comparison sheet</caption>
<thead><tr><th>Check</th><th>Project A</th><th>Project B</th></tr></thead>
<tbody>
<tr><td>All-inclusive price ÷ RERA carpet area</td><td></td><td></td></tr>
<tr><td>Peak-hour travel time to work</td><td></td><td></td></tr>
<tr><td>Construction progress vs MahaRERA update</td><td></td><td></td></tr>
<tr><td>Possession date in agreement</td><td></td><td></td></tr>
<tr><td>Water source</td><td></td><td></td></tr>
<tr><td>Parking (covered / open, allotted?)</td><td></td><td></td></tr>
<tr><td>Monthly maintenance</td><td></td><td></td></tr>
</tbody></table></div>
<p>Don’t pay a booking amount on the day of the first visit, however good the “today only” offer sounds. Under RERA, a developer cannot take more than 10% of the price as an advance before a registered agreement for sale. If you are weighing an under-construction flat against a finished one, read <a href="/blog/ready-to-move-vs-under-construction-flats-pune">ready-to-move vs under-construction flats</a>.</p>

<h2>FAQs</h2>
<h3>How many site visits should I make before booking?</h3>
<p>At least two: one on a weekday at peak hours and one on a weekend. Visit again before signing the agreement if anything has changed.</p>
<h3>Is the sample flat the same as the flat I will get?</h3>
<p>Not always. The layout, sizes, fittings and furnishings can differ. Confirm the exact unit, its floor plan and the specifications in writing.</p>
<h3>Should I visit during the monsoon?</h3>
<p>If you can, yes. It shows how the approach road and the area handle heavy rain, and whether there is waterlogging nearby.</p>
<h3>What should I carry on a site visit?</h3>
<p>The project’s RERA number, a list of questions, a measuring tape (or a phone app), and your phone to take photos and note travel times.</p>

<blockquote>This checklist is general information, not legal or financial advice. Verify project details on the official MahaRERA website and have the documents checked by a property lawyer before you pay.</blockquote>
`,
  };
}

function occupancyCertificateArticle() {
  return {
    slug: 'occupancy-certificate-oc-completion-certificate-pune',
    title: 'Occupancy Certificate (OC) vs Completion Certificate: Why Pune Buyers Must Check Before Possession',
    seo_title: 'Occupancy Certificate (OC) vs Completion Certificate',
    seo_description:
      'What an occupancy certificate (OC) and completion certificate are, why you should not take possession without an OC, and what RERA says about them.',
    excerpt:
      'The occupancy certificate is the document that says a building is fit to live in. Here is what it is, how it differs from a completion certificate, and why you should ask for it before you take the keys.',
    tags: ['Occupancy Certificate', 'RERA', 'Possession', 'Home Buyer Rights', 'Pune'],
    cover: {
      theme: 'golden',
      kicker: 'Buyer’s guide',
      lines: ['Occupancy', 'Certificate (OC)', 'Explained'],
      stats: [['Sec 11(4)(b)', 'developer gets OC'], ['2 months', 'to take possession'], ['Sec 17', 'conveyance deed']],
    },
    content: `
<p>When an under-construction project is finished, the keys are only half the handover. The other half is the paperwork, and the most important document in it is the <strong>occupancy certificate</strong>, or OC. This guide explains what an OC is, how it differs from a completion certificate, and what to check before you take possession.</p>

<h2>What is an occupancy certificate (OC)?</h2>
<p>An OC is issued by the local planning authority (in the Pune region, usually the Pune Municipal Corporation, the Pimpri Chinchwad Municipal Corporation or PMRDA) after it inspects a finished building. It certifies that the building was built according to the sanctioned plans and is fit to be occupied, with provision for water, sanitation and electricity.</p>
<p>The RERA Act defines it in <strong>Section 2(zf)</strong> as the certificate, by whatever name called, issued by the competent authority permitting occupation of a building.</p>

<h2>What is a completion certificate?</h2>
<p>A completion certificate (defined in <strong>Section 2(q)</strong> of the RERA Act) certifies that the project has been developed according to the sanctioned plan, layout plan and specifications. Different authorities use different names and steps for it, and in many cities the completion and occupancy certificates are issued together or as one document.</p>
<p>Don’t confuse it with the <strong>commencement certificate</strong>, which is often also called a “CC” in Maharashtra. A commencement certificate is the permission to <em>start</em> construction, issued before work begins.</p>

<div class="table-scroll"><table>
<caption>Three certificates buyers hear about</caption>
<thead><tr><th>Certificate</th><th>When it is issued</th><th>What it says</th></tr></thead>
<tbody>
<tr><td>Commencement certificate</td><td>Before construction starts</td><td>The building plans are approved and work can begin</td></tr>
<tr><td>Completion certificate</td><td>When construction is finished</td><td>The project was built as per the sanctioned plans</td></tr>
<tr><td>Occupancy certificate (OC)</td><td>After inspection of the finished building</td><td>The building is fit to be lived in</td></tr>
</tbody></table></div>

<h2>What RERA says</h2>
<ul>
  <li><strong>The developer must get it (Section 11(4)(b)).</strong> The promoter is responsible for obtaining the completion certificate or the occupancy certificate, or both, and making it available to buyers individually or to their association.</li>
  <li><strong>Conveyance follows the OC (Section 17).</strong> The developer must execute a registered conveyance deed in your favour and transfer the common areas to the association. Where no local law sets a period, the RERA Act sets a deadline of three months from the date of the OC. In Maharashtra, if a developer does not convey the land and building to the society, the society can apply for deemed conveyance.</li>
  <li><strong>Buyers take possession after the OC (Section 19(10)).</strong> Every buyer must take physical possession of the flat within two months of the occupancy certificate being issued.</li>
</ul>

<h2>Why you should not move in without an OC</h2>
<ul>
  <li><strong>The building has not been cleared as fit to live in.</strong> It may not match the approved plans, and the authority could act against unauthorised occupation.</li>
  <li><strong>Utilities can be a problem.</strong> Permanent water and electricity connections are usually tied to the OC.</li>
  <li><strong>Loans and resale get harder.</strong> Many banks ask for the OC before they lend on a resale flat, so a flat without one can be harder to sell later.</li>
  <li><strong>Conveyance is held up.</strong> Without the OC, the society cannot get the land and building transferred to it.</li>
</ul>
<p>If the possession date has passed and the developer is offering “fit-out possession” without an OC, read <a href="/blog/possession-delay-rera-buyer-rights-maharera-complaint">your rights when possession is delayed</a>.</p>

<h2>Part OC</h2>
<p>Large projects in Pune are often built in phases, and the authority may issue a <strong>part occupancy certificate</strong> for some towers, wings or floors. If you are buying in such a project, check that the part OC covers your specific building and floor.</p>

<h2>How to check the OC</h2>
<ol>
  <li><strong>Ask the developer for a copy</strong> before you take possession, and keep it with your agreement and payment receipts.</li>
  <li><strong>Check the details:</strong> the issuing authority, the date, the survey number, and the building, wing and floors it covers.</li>
  <li><strong>Look at the project’s MahaRERA page,</strong> where developers upload their approvals and completion documents. Our guide shows <a href="/blog/how-to-check-maharera-registration-number">how to find a project on MahaRERA</a>.</li>
  <li><strong>For a resale flat,</strong> ask the seller or the housing society for the OC before you pay a token amount.</li>
</ol>
<p>The OC is one of several papers to check. See the full list of <a href="/blog/documents-to-check-before-buying-flat-pune">documents to check before buying a flat</a>, or skip the wait by looking at <a href="/status/ready-to-move">ready-to-move projects</a>.</p>

<h2>FAQs</h2>
<h3>Can I take possession of a flat without an OC?</h3>
<p>You shouldn’t. Under the RERA Act, possession follows the OC, and living in a building without one can cause problems with utilities, loans, resale and conveyance.</p>
<h3>Who is responsible for getting the OC?</h3>
<p>The developer. Section 11(4)(b) of the RERA Act makes the promoter responsible for obtaining it and making it available to buyers.</p>
<h3>Is a completion certificate the same as an OC?</h3>
<p>Not exactly. A completion certificate says the project was built as per the sanctioned plans; an OC says the building is fit to occupy. Some authorities issue them together.</p>
<h3>What is a part OC?</h3>
<p>An occupancy certificate for only some towers, wings or floors of a project. Check that it covers your flat.</p>

<blockquote>This guide is general information, not legal advice. Rules and procedures differ between authorities and change over time. Have the documents checked by a property lawyer and verify project details on the official MahaRERA website.</blockquote>
`,
  };
}

function agreementForSaleArticle() {
  return {
    slug: 'agreement-for-sale-clauses-to-check-maharera',
    title: 'Agreement for Sale: 12 Clauses to Check Before You Sign for a Flat in Maharashtra',
    seo_title: 'Agreement for Sale: Clauses to Check Before Signing',
    seo_description:
      'The clauses to read in a builder’s agreement for sale: carpet area, possession date, delay interest, parking, defects, cancellation and payment schedule, with what RERA says.',
    excerpt:
      'The agreement for sale decides what you get, when you get it and what happens if things go wrong. Here are the clauses to read line by line before you sign, and what the RERA Act says about each.',
    tags: ['Agreement for Sale', 'RERA', 'MahaRERA', 'Home Buyer Rights', 'Home Buying Guide'],
    cover: {
      theme: 'slate',
      kicker: 'Buyer’s guide',
      lines: ['Agreement for', 'Sale: Clauses', 'to Check'],
      stats: [['10%', 'max before agreement'], ['5 years', 'defect liability'], ['Sec 13', 'registered agreement']],
    },
    content: `
<p>After the booking form, the <strong>agreement for sale</strong> is the most important document you will sign when you buy an under-construction flat. It is registered, it fixes the price, the flat and the possession date, and it is what you will rely on if the project runs late. This guide lists the clauses to read carefully, and what the RERA Act says about them.</p>

<h2>Why the agreement matters</h2>
<p>Under <strong>Section 13 of the RERA Act</strong>, a developer cannot take more than <strong>10% of the cost</strong> of a flat as an advance or application fee before entering into a written agreement for sale and registering it. The agreement must state the specifications of the flat, the dates and manner of payment, the date of possession and the interest payable on default.</p>
<p>In Maharashtra, MahaRERA has prescribed a model form of agreement for sale. Developers can add clauses, but they should not dilute the buyer’s rights in the model agreement or the Act. Ask for the draft agreement well before the registration date so you have time to read it, ideally with a property lawyer.</p>

<h2>The clauses to check</h2>
<ol>
  <li><strong>The flat itself.</strong> The unit number, floor, wing, building and the project’s MahaRERA registration number should all be written in. Check them against your booking form and the floor plan attached to the agreement.</li>
  <li><strong>Carpet area.</strong> The price must be based on RERA carpet area: the net usable floor area, excluding external walls, service shafts, and exclusive balconies or terraces. Balconies and terraces should be listed separately. See <a href="/blog/carpet-area-vs-built-up-vs-super-built-up-area">carpet vs built-up vs super built-up area</a>.</li>
  <li><strong>Total price and what it includes.</strong> Look for a breakup of the agreement value, and a list of other charges: GST, parking, maintenance deposit, society formation, legal charges and so on. Anything not written in can be added later.</li>
  <li><strong>Payment schedule.</strong> Payments should be linked to construction stages, not to dates. Our guide to <a href="/blog/payment-plans-construction-linked-subvention-flats-pune">payment plans for new flats</a> explains the options.</li>
  <li><strong>Possession date.</strong> The agreement should state a clear date. Compare it with the completion date on the project’s MahaRERA page. Our guide shows <a href="/blog/how-to-check-maharera-registration-number">how to find a project on MahaRERA</a>.</li>
  <li><strong>Delay compensation.</strong> Under <strong>Section 18</strong>, if the developer fails to give possession as per the agreement, you can withdraw and get a refund with interest, or stay and get interest for every month of delay. In Maharashtra, the rules set this interest at the State Bank of India’s highest marginal cost of lending rate (MCLR) plus 2%. Read more on <a href="/blog/possession-delay-rera-buyer-rights-maharera-complaint">your rights when possession is delayed</a>.</li>
  <li><strong>Interest on your late payments.</strong> If you pay late, you pay interest too. Under RERA the rate should be the same both ways, so check that the agreement doesn’t charge you a higher rate than the developer pays you.</li>
  <li><strong>Force majeure.</strong> RERA lists force majeure as war, flood, drought, fire, cyclone, earthquake or other natural calamities. Be careful of a clause that adds wide extra reasons, like “delay in approvals” or “labour shortage”, to extend the possession date.</li>
  <li><strong>Parking.</strong> Under RERA, a garage (a covered space with a roof and walls on three sides) can be sold, but open parking is a common area. The type of parking and the slot number should be written in.</li>
  <li><strong>Specifications and amenities.</strong> The brands and quality of flooring, windows, doors, fittings, lifts and the list of amenities should be attached. Under <strong>Section 14</strong>, the developer cannot change the sanctioned plans and specifications of your flat without your consent.</li>
  <li><strong>Defect liability.</strong> Under <strong>Section 14(3)</strong>, if you find a structural defect or a defect in workmanship, quality or services within <strong>five years of possession</strong>, the developer must fix it free of charge within 30 days. The agreement should not shorten this period.</li>
  <li><strong>Cancellation and refund.</strong> Read what happens if you cancel: how much is forfeited and how quickly the rest is refunded. Also check what happens if the developer cancels, which should only be for clear reasons, with notice.</li>
</ol>

<h2>Other points to look for</h2>
<ul>
  <li><strong>Society and conveyance.</strong> The agreement should say when the developer will form the housing society and transfer the land and building to it. This follows the occupancy certificate; see our guide to the <a href="/blog/occupancy-certificate-oc-completion-certificate-pune">occupancy certificate (OC)</a>.</li>
  <li><strong>Maintenance.</strong> Check how much is collected in advance, for how many months, and from when you start paying it.</li>
  <li><strong>Transfer of the project.</strong> Under <strong>Section 15</strong>, the developer cannot hand the project over to another developer without the written consent of two-thirds of the buyers and the approval of the authority.</li>
  <li><strong>Annexures.</strong> The title certificate, the approved plans, the floor plan of your flat and the specifications are usually attached. Make sure they are actually there, and match what you were shown. Our list of <a href="/blog/documents-to-check-before-buying-flat-pune">documents to check before buying a flat</a> covers them.</li>
</ul>

<h2>Registration and stamp duty</h2>
<p>The agreement for sale is registered at the sub-registrar’s office, and in Maharashtra stamp duty is paid on it at the time of registration. Get the stamp duty and registration amounts from the developer in advance; our guide to <a href="/blog/stamp-duty-registration-charges-pune">stamp duty and registration charges in Pune</a> shows how they are worked out. Keep the registered agreement, the receipts and the index II safely: you will need them for your home loan, for resale and for any complaint.</p>

<h2>FAQs</h2>
<h3>Can a developer take more than 10% before the agreement?</h3>
<p>No. Section 13 of the RERA Act says a developer cannot take more than 10% of the cost as an advance before a registered agreement for sale.</p>
<h3>Is the agreement for sale the same as the sale deed?</h3>
<p>No. The agreement for sale is a promise to sell, signed while the flat is being built. Ownership passes later, through the conveyance to the society, or a sale deed for the flat.</p>
<h3>Can I ask the developer to change a clause?</h3>
<p>Yes, you can ask, especially for clauses that go beyond the MahaRERA model agreement. Get any change in writing in the agreement itself, not in a side letter.</p>
<h3>Should I get a lawyer to read the agreement?</h3>
<p>It is worth it. A property lawyer can check the agreement against the model form and the project’s title documents for a small fee compared with the price of the flat.</p>

<blockquote>This guide is general information, not legal advice. Rules and the MahaRERA model agreement change over time. Have the agreement checked by a property lawyer and verify project details on the official MahaRERA website.</blockquote>
`,
  };
}

function paymentPlansArticle() {
  return {
    slug: 'payment-plans-construction-linked-subvention-flats-pune',
    title: 'Payment Plans for New Flats: Construction-Linked, Down Payment and Subvention Explained',
    seo_title: 'Construction-Linked vs Down Payment vs Subvention Plans',
    seo_description:
      'How construction-linked, down payment, flexi and subvention (20:80) payment plans work for under-construction flats in Pune, their risks, and how to check a demand letter.',
    excerpt:
      'The payment plan decides how much of your money is with the developer before your flat is built. Here is how the common plans work, the discount and risk in each, and what to check before you pay a demand letter.',
    tags: ['Payment Plan', 'Home Loan', 'Under Construction', 'RERA', 'Pune'],
    cover: {
      theme: 'ember',
      kicker: 'Buyer’s guide',
      lines: ['Payment Plans', 'for New Flats', 'Explained'],
      stats: [['10%', 'max before agreement'], ['70%', 'in separate account'], ['Stage-wise', 'demand letters']],
    },
    content: `
<p>When you buy an under-construction flat, you don’t pay the full price on day one. You pay in parts, according to a <strong>payment plan</strong>. The plan you choose decides how much of your money the developer holds before the flat is ready, how soon your home loan EMIs start, and how much risk you carry if the project is delayed. This guide explains the common plans and what to check before each payment.</p>

<h2>What RERA says about payments</h2>
<ul>
  <li><strong>No more than 10% before the agreement.</strong> Under Section 13 of the RERA Act, a developer cannot take more than 10% of the cost as an advance before a registered agreement for sale. See <a href="/blog/agreement-for-sale-clauses-to-check-maharera">clauses to check in the agreement for sale</a>.</li>
  <li><strong>The schedule goes in the agreement.</strong> The dates and manner of payment must be written in the agreement.</li>
  <li><strong>70% goes into a separate account.</strong> Under Section 4(2)(l)(D), developers must deposit 70% of the money collected from buyers in a separate bank account, to be used only for the cost of land and construction of that project. Withdrawals have to be in proportion to the work completed, certified by an engineer, an architect and a chartered accountant.</li>
  <li><strong>Interest works both ways.</strong> If you pay late, the developer can charge interest; if the developer delivers late, it pays you interest at the same rate.</li>
</ul>

<h2>The common payment plans</h2>
<div class="table-scroll"><table>
<caption>Payment plans at a glance</caption>
<thead><tr><th>Plan</th><th>How you pay</th><th>Good for</th><th>Main risk</th></tr></thead>
<tbody>
<tr><td>Construction-linked (CLP)</td><td>In stages as the building goes up</td><td>Most buyers</td><td>Small; you pay as work is done</td></tr>
<tr><td>Down payment</td><td>Most of the price soon after booking</td><td>Buyers with cash who want a discount</td><td>Your money is stuck if the project stalls</td></tr>
<tr><td>Flexi</td><td>A larger first payment, then stages</td><td>Buyers who want some discount with less risk</td><td>Partly the same as down payment</td></tr>
<tr><td>Subvention (e.g. 20:80)</td><td>A small part upfront; the bank pays the rest to the developer</td><td>Buyers paying rent who can’t afford EMI + rent</td><td>You owe the bank even if the developer defaults</td></tr>
</tbody></table></div>

<h3>1. Construction-linked plan (CLP)</h3>
<p>This is the most common plan. After the booking amount and a payment on signing the agreement, each further payment is due when a stage of construction is complete: the plinth, each slab, the walls and plaster, the plumbing and lifts, and finally possession. If work slows down, your payments slow down too. The MahaRERA model agreement follows this approach.</p>

<h3>2. Down payment plan</h3>
<p>You pay most of the price, often 90% or more, soon after the agreement, usually in return for a discount. The saving can be real, but so is the risk: if the project is delayed or stalls, most of your money is already with the developer. Consider it only with an established developer whose project is well under way.</p>

<h3>3. Flexi plan</h3>
<p>A middle path: you pay a larger share upfront than in a CLP, for a smaller discount, and the rest is linked to construction.</p>

<h3>4. Subvention plans (20:80, 10:90)</h3>
<p>You pay a small part of the price, and the bank disburses most of the loan to the developer early. The developer agrees to pay the interest on your loan (the pre-EMI) until possession, so you pay nothing more until then.</p>
<p>The catch: the loan is in <strong>your</strong> name. If the developer stops paying the interest or the project is delayed, the bank will ask you to pay, even if your flat is not ready. Regulators have cautioned lenders about these schemes in the past. If you take one, read the tripartite agreement between you, the developer and the bank carefully, and know what happens if the developer stops paying.</p>

<h2>Home loans during construction</h2>
<p>With a construction-linked plan, the bank releases your loan in parts as each demand letter comes in. Until the full loan is disbursed you can choose to pay:</p>
<ul>
  <li><strong>Pre-EMI:</strong> interest only on the amount released so far. It is lower now, but you have not started paying off the loan.</li>
  <li><strong>Full EMI:</strong> the normal EMI from the start, which reduces the loan sooner and the total interest you pay.</li>
</ul>
<p>Our guide to <a href="/blog/home-loan-emi-eligibility-pune">home loan EMI and eligibility</a> shows how much you can borrow and what the EMI will be.</p>

<h2>How to check a demand letter</h2>
<ol>
  <li><strong>Match the stage.</strong> The letter should name a stage in your agreement’s payment schedule, such as “completion of the 8th slab”.</li>
  <li><strong>Check the progress.</strong> Compare it with the project’s latest progress update on MahaRERA, and, if you can, with what you see on site. Our guide shows <a href="/blog/how-to-check-maharera-registration-number">how to find a project on MahaRERA</a>.</li>
  <li><strong>Check the amount.</strong> It should be the agreed percentage of the agreement value, plus GST. Under-construction flats attract 5% GST (1% for affordable housing) on each instalment; see <a href="/blog/ready-to-move-vs-under-construction-flats-pune">ready-to-move vs under-construction flats</a>.</li>
  <li><strong>Pay to the right account.</strong> Pay only to the bank account named in the agreement or the demand letter on the developer’s letterhead, never in cash, and keep every receipt.</li>
</ol>

<h2>FAQs</h2>
<h3>Which payment plan is safest?</h3>
<p>A construction-linked plan, because your payments follow the actual progress of the building.</p>
<h3>Is a down payment discount worth it?</h3>
<p>Only if you trust the developer to deliver on time. Compare the discount with the interest you would earn on the money, and with the risk of a delay.</p>
<h3>Can a developer ask for payment before the stage is complete?</h3>
<p>Under a construction-linked plan, a payment is due only when the stage in the agreement is complete. If the progress on MahaRERA or on site does not match, ask the developer for proof before you pay.</p>
<h3>Who pays the interest if a subvention developer defaults?</h3>
<p>You do. The loan is in your name, so the bank can ask you to pay even though the developer had agreed to.</p>

<blockquote>This guide is general information, not legal or financial advice. Check the terms with your bank and a property lawyer, and verify project details on the official MahaRERA website before you pay.</blockquote>
`,
  };
}

const KRERA = 'K-RERA no.';
const BLR_TAGLINE = 'Bengaluru’s live real-estate map';
const BLR_NOTE = `<blockquote>Configurations and possession dates are as registered with Karnataka RERA and listed on Mappingg in October 2026, and may change. Most of these projects have not published prices yet, so ask the developer for a price sheet, and always confirm the details on the Karnataka RERA website before you book.</blockquote>`;

function bengaluruEastArticle(h) {
  return {
    slug: 'new-projects-in-whitefield-bengaluru-east',
    title: 'New Projects in Whitefield & East Bengaluru (2026): 150+ Projects by Possession Date & Developer',
    seo_title: 'New Projects in Whitefield & East Bengaluru 2026',
    seo_description:
      '150+ K-RERA registered projects in Bengaluru East (Whitefield, Varthur, KR Puram): Sobha, Prestige, Brigade and Sumadhura launches, homes due by 2027, plots and commercial space.',
    excerpt:
      'Bengaluru East is the busiest housing market on our map, with more than 150 K-RERA registered projects. Here they are by developer, possession date, home size and plotted layouts, with K-RERA numbers.',
    tags: ['Bengaluru East', 'Whitefield', 'Bengaluru', 'New Projects', 'K-RERA'],
    cover: {
      theme: 'midnight',
      kicker: 'Locality guide',
      lines: ['New Projects in', 'Whitefield &', 'East Bengaluru'],
      stats: [['151', 'projects tracked'], ['₹97 L', 'homes from'], ['K-RERA', 'numbers listed']],
      tagline: BLR_TAGLINE,
    },
    content: `
<p>East Bengaluru, around Whitefield, Varthur, Mahadevapura and KR Puram, grew up around the city’s big IT parks, and it is still where the most new homes are being built. On the <a href="/cities/bengaluru">Mappingg map of Bengaluru</a> we track <strong>151 projects</strong> in ${h.loc('Bengaluru East')}, the taluk that Karnataka RERA uses for this side of the city. This guide sorts them by developer, possession date and home size so you can shortlist faster.</p>

<h2>Why buy in East Bengaluru?</h2>
<ul>
  <li><strong>Close to work:</strong> Whitefield, ITPL and the Outer Ring Road tech parks are among the biggest office clusters in India.</li>
  <li><strong>Metro:</strong> the Purple Line now runs to Whitefield (Kadugodi), which makes the commute into the city easier.</li>
  <li><strong>Choice:</strong> large townships by national developers sit next to smaller, single-tower projects, so there is something at most budgets.</li>
  <li><strong>Rental demand</strong> from tech employees, if you are buying to invest.</li>
</ul>

<h2>Projects with published prices</h2>
<p>Only a few projects here have published a starting price on our map. ${h.link(304)} by Brigade Group starts at ₹97 Lacs and also offers 1 BHK homes. ${h.link(299)} by Arvind SmartSpaces and ${h.link(337)} by Sumadhura start at about ₹2.2 Cr for 3 and 4 BHK homes, and ${h.link(312)} by Sobha at ₹3.6 Cr.</p>
${h.table([304, 299, 337, 312], 'East Bengaluru projects with published prices', KRERA)}

<h2>Projects due by 2027</h2>
<p>Most launches here are due between 2028 and 2031. If you want to move in sooner, these projects have the earliest completion dates registered with K-RERA:</p>
${h.table([852, 560, 945, 947, 960, 866, 918, 917, 966, 951, 828], 'East Bengaluru projects due by mid-2027', KRERA)}
<p>A project near completion costs more but carries less risk. Our guide to <a href="/blog/ready-to-move-vs-under-construction-flats-pune">ready-to-move vs under-construction flats</a> explains the trade-off; it is written for Pune, but the logic is the same.</p>

<h2>Projects by the big developers</h2>
<h3>Sobha</h3>
<p>Sobha has more phases here than any other developer on our map: five phases of Sobha Neopolis, ${h.link(963)} (due December 2028), ${h.link(964)}, ${h.link(961)}, ${h.link(962)} and ${h.link(965)}; two phases of Sobha Infinia, ${h.link(898)} and ${h.link(899)}; ${h.link(900)}; and ${h.link(560)}, which offers 4 BHK homes due in December 2026.</p>
<h3>Prestige Group</h3>
<p>${h.link(889)} offers studios and 3 and 4 BHK homes due in December 2028, with ${h.link(316)} in the same development. ${h.link(879)} offers 3 and 4 BHK homes, and ${h.link(951)} 2, 3 and 4 BHK homes due in June 2027.</p>
<h3>Sumadhura Group</h3>
<p>Sumadhura’s projects include ${h.link(318)}, ${h.link(320)}, ${h.link(319)}, ${h.link(483)} (which also has villas), ${h.link(334)}, ${h.link(878)} and ${h.link(828)}, due in June 2027.</p>
<h3>Brigade, Century, Adarsh and Concorde</h3>
<p>Brigade has ${h.link(304)}, ${h.link(662)} and ${h.link(668)}, a studio project. Century Real Estate has ${h.link(907)} and ${h.link(807)}; Adarsh has ${h.link(966)}, ${h.link(857)}, ${h.link(808)}, ${h.link(538)} and ${h.link(817)}; and Concorde has ${h.link(738)} and ${h.link(799)}.</p>

<h2>Studios and 1 BHK homes</h2>
<p>For a first home or a rental investment, look at ${h.link(668)} (studios), ${h.link(559)} (1 and 3 BHK, due August 2027), ${h.link(817)}, ${h.link(818)} and ${h.link(780)}, which offer 1 BHK homes alongside bigger ones.</p>

<h2>Large homes: 4 BHK, 5 BHK and villas</h2>
<p>For a bigger home, ${h.link(909)} offers 4 and 5+ BHK homes due in October 2027. ${h.link(471)} offers 5+ BHK homes, ${h.link(437)} 3, 4 and 5+ BHK homes, ${h.link(946)} 3 and 5+ BHK homes, and ${h.link(799)} 3, 4 and 5+ BHK homes.</p>

<h2>Plotted layouts and commercial space</h2>
<p>If you’d rather build your own home, these plotted layouts are registered with K-RERA: ${h.link(637)} (due July 2027), ${h.link(771)}, ${h.link(800)}, ${h.link(768)} and ${h.link(941)}. Check that a plot is approved for residential use and has a clear title before you pay a token amount. For offices and shops, ${h.link(295)} by Godrej Properties and ${h.link(411)} are under construction.</p>

<h2>Checklist before you book in East Bengaluru</h2>
<ol>
  <li><strong>Check the K-RERA registration</strong> on rera.karnataka.gov.in. Large projects register each phase or tower separately, so make sure your tower is covered. Our <a href="/blog/new-projects-in-bengaluru">Bengaluru city guide</a> explains how.</li>
  <li><strong>Ask about the khata</strong> (A-khata or B-khata), which affects loans, approvals and resale.</li>
  <li><strong>Ask about water.</strong> Some projects in the east rely on borewells or tankers; ask how the project will get water and what it costs.</li>
  <li><strong>Drive the commute at peak hours.</strong> Traffic around Whitefield, Varthur and the Outer Ring Road can be slow; check each project on the <a href="/map">live map</a>.</li>
  <li><strong>Compare carpet area</strong>, not the BHK label. See <a href="/blog/carpet-area-vs-built-up-vs-super-built-up-area">carpet vs built-up vs super built-up area</a>.</li>
</ol>

<h2>FAQs: New projects in East Bengaluru</h2>
<h3>How many new projects are there in East Bengaluru?</h3>
<p>We track 151 K-RERA registered projects in the Bengaluru East taluk, more than any other part of the city on our map.</p>
<h3>Which East Bengaluru projects can I move into soonest?</h3>
<p>${h.link(852)} (October 2026), ${h.link(560)} and several others are due by the end of 2026; see the table of projects due by 2027 above.</p>
<h3>What is the cheapest new project in East Bengaluru?</h3>
<p>Of the projects with a published price, ${h.link(304)} starts lowest, at ₹97 Lacs. Most others have not published prices yet.</p>
<h3>What about the rest of Bengaluru?</h3>
<p>See our guides to <a href="/blog/new-projects-in-sarjapur-anekal-bengaluru">Sarjapur and Anekal</a>, <a href="/blog/new-projects-in-south-bengaluru">South Bengaluru</a> and <a href="/blog/new-projects-in-north-bengaluru-yelahanka">North Bengaluru and Yelahanka</a>.</p>

${BLR_NOTE}
`,
  };
}

function anekalArticle(h) {
  return {
    slug: 'new-projects-in-sarjapur-anekal-bengaluru',
    title: 'New Projects in Sarjapur & Anekal, Bengaluru (2026): Townships, Plots & Homes Due Soon',
    seo_title: 'New Projects in Sarjapur & Anekal Bengaluru 2026',
    seo_description:
      '119 K-RERA registered projects in Anekal taluk (Sarjapur, Attibele, Chandapura): Prestige City, Sobha Townpark, Lodha, Godrej and Nambiar townships, 16 plotted layouts and homes due by 2027.',
    excerpt:
      'South-east Bengaluru around Sarjapur and Attibele is where the big townships are coming up. Here are the 119 projects on our map in Anekal taluk, by township, possession date, home size and plotted layouts.',
    tags: ['Sarjapur', 'Anekal', 'Bengaluru', 'New Projects', 'Plots'],
    cover: {
      theme: 'emerald',
      kicker: 'Locality guide',
      lines: ['New Projects in', 'Sarjapur &', 'Anekal, Bengaluru'],
      stats: [['119', 'projects tracked'], ['16', 'plotted layouts'], ['₹2.45 Cr', 'Lodha Elanza from']],
      tagline: BLR_TAGLINE,
    },
    content: `
<p>The south-east edge of Bengaluru, from Sarjapur to Attibele and Chandapura, falls in <strong>Anekal taluk</strong>. Land here is more plentiful than in the city, so this is where many of the large townships and plotted layouts are being built. On the <a href="/cities/bengaluru">Mappingg map of Bengaluru</a> we track <strong>119 projects</strong> in ${h.loc('Anekal')}. This guide groups them by township, possession date, home size and plots.</p>

<h2>Why look at Sarjapur and Anekal?</h2>
<ul>
  <li><strong>Townships:</strong> several projects are planned as townships, with homes, schools, shops and open space inside one gated area.</li>
  <li><strong>Close to the tech corridors</strong> on Sarjapur Road, the Outer Ring Road and Electronic City.</li>
  <li><strong>Plots:</strong> Anekal has more K-RERA registered plotted layouts than any other part of the city on our map.</li>
  <li><strong>The trade-off:</strong> many areas are still developing, so roads, water and public transport can lag behind the homes. Check them for each project.</li>
</ul>

<h2>The big townships</h2>
<h3>The Prestige City</h3>
<p>Prestige Group’s township has three phases on our map: ${h.link(308)} (2 and 3 BHK, due March 2030), ${h.link(307)} (3 and 4 BHK, June 2030) and ${h.link(294)} (November 2030).</p>
<h3>Sobha Townpark</h3>
<p>Sobha has four phases: ${h.link(837)} (1, 2 and 3 BHK, December 2030), ${h.link(836)} (June 2031), ${h.link(838)} and ${h.link(835)}, the last due in June 2033.</p>
<h3>Mana Skanda The Right Life</h3>
<p>This township has five registered projects: ${h.link(654)} and ${h.link(655)} (June 2030), ${h.link(461)}, ${h.link(462)} and ${h.link(420)}, which also has 1 BHK homes.</p>
<h3>Lodha, Godrej, Nambiar and Adarsh</h3>
<p>Lodha has ${h.link(781)}, ${h.link(344)} and ${h.link(315)}, which starts at ₹2.45 Cr for 3 BHK homes. ${h.link(298)} by Godrej Properties offers 2 and 3 BHK homes. Nambiar has two phases of District 25, ${h.link(644)} and ${h.link(336)}, and ${h.link(874)} with 4 BHK homes. Adarsh Welkin Park has ${h.link(968)} (December 2027), ${h.link(969)} and ${h.link(657)}.</p>
${h.table([308, 307, 837, 654, 781, 315, 298, 644, 968], 'Selected township projects in Anekal', KRERA)}

<h2>Projects due by 2027</h2>
<p>Most launches here are due between 2029 and 2031. These have the earliest completion dates registered with K-RERA:</p>
${h.table([511, 558, 801, 846, 934, 948, 959, 829, 635, 493, 513], 'Anekal projects due by mid-2027', KRERA)}

<h2>Large homes: 4 BHK, 5 BHK and villas</h2>
<p>For a bigger home, ${h.link(829)} and ${h.link(830)} offer 4 BHK homes due in December 2026. ${h.link(937)} offers 4 BHK villas, ${h.link(634)} and ${h.link(811)} 4 BHK homes due in 2028, and ${h.link(955)} and ${h.link(770)} 5+ BHK homes. ${h.link(425)} and ${h.link(802)} offer 4 and 5+ BHK homes.</p>

<h2>Studios and 1 BHK homes</h2>
<p>Smaller homes are rarer in Anekal. Look at ${h.link(454)}, which has studios, and ${h.link(645)}, ${h.link(823)}, ${h.link(547)} and ${h.link(775)}, which have 1 BHK homes alongside bigger ones.</p>

<h2>Plotted layouts</h2>
<p>We track 16 plotted layouts here, more than anywhere else in Bengaluru. Those due first are ${h.link(796)} and ${h.link(939)} (December 2026), ${h.link(784)} (January 2027), ${h.link(772)} (September 2027), ${h.link(495)}, ${h.link(790)}, ${h.link(834)} and ${h.link(850)}. Others include ${h.link(347)}, ${h.link(763)}, ${h.link(512)}, ${h.link(664)}, ${h.link(416)}, ${h.link(457)}, ${h.link(409)} and ${h.link(673)}.</p>
${h.table([796, 939, 784, 772, 495, 790], 'Plotted layouts due first in Anekal', KRERA)}
<p>Before you buy a plot, check the layout approval (by BMRDA or the local planning authority), that the land has been converted for residential use, the khata, and a clear title going back at least 30 years. A lawyer can check these for a small fee.</p>

<h2>Checklist before you book in Anekal</h2>
<ol>
  <li><strong>Check the K-RERA registration</strong> of your exact phase or tower. Townships register each phase separately.</li>
  <li><strong>Check the roads and water.</strong> Ask how the project will get water, and drive the route to work at peak hours. Open each project on the <a href="/map">live map</a> to see the roads around it.</li>
  <li><strong>Ask which amenities are in your phase,</strong> and when the township’s clubhouse, school or shops are due.</li>
  <li><strong>Ask about the khata</strong> and whether the project is under a panchayat or a city authority.</li>
  <li><strong>Visit the site.</strong> Our <a href="/blog/site-visit-checklist-before-buying-flat-pune">site visit checklist</a> lists what to look at.</li>
</ol>

<h2>FAQs: New projects in Sarjapur and Anekal</h2>
<h3>Is Sarjapur in Anekal taluk?</h3>
<p>Sarjapur is in Anekal taluk of Bengaluru Urban district, which is how Karnataka RERA, and our map, group projects in this area.</p>
<h3>Which townships are coming up in Anekal?</h3>
<p>On our map: The Prestige City, Sobha Townpark, Mana Skanda The Right Life, Nambiar District 25, Lodha Haven and Adarsh Welkin Park, among others.</p>
<h3>Are there plots for sale in Sarjapur and Anekal?</h3>
<p>Yes. We track 16 K-RERA registered plotted layouts here, the earliest due in December 2026.</p>
<h3>What about the rest of Bengaluru?</h3>
<p>See our guides to <a href="/blog/new-projects-in-whitefield-bengaluru-east">Whitefield and East Bengaluru</a>, <a href="/blog/new-projects-in-south-bengaluru">South Bengaluru</a> and <a href="/blog/new-projects-in-north-bengaluru-yelahanka">North Bengaluru and Yelahanka</a>.</p>

${BLR_NOTE}
`,
  };
}

function southBengaluruArticle(h) {
  return {
    slug: 'new-projects-in-south-bengaluru',
    title: 'New Projects in South Bengaluru (2026): Lodha, Prestige, Sobha & 120+ More by Possession Date',
    seo_title: 'New Projects in South Bengaluru 2026: K-RERA List',
    seo_description:
      '124 K-RERA registered projects in South Bengaluru: homes from ₹1.22 Cr, Lodha Azur, Prestige Southern Star, Sobha, Mahindra and Assetz launches, studios, plots and homes due by 2027.',
    excerpt:
      'South Bengaluru has 124 K-RERA registered projects on our map, from studios to 5 BHK homes and plotted layouts. Here they are by price, possession date, developer and home size.',
    tags: ['South Bengaluru', 'Bengaluru', 'New Projects', 'K-RERA', 'Kanakapura Road'],
    cover: {
      theme: 'dusk',
      kicker: 'Locality guide',
      lines: ['New Projects in', 'South Bengaluru', '2026 Buyer’s Guide'],
      stats: [['124', 'projects tracked'], ['₹1.22 Cr', 'homes from'], ['13', 'plotted layouts']],
      tagline: BLR_TAGLINE,
    },
    content: `
<p>South Bengaluru, from the older neighbourhoods around Banashankari and JP Nagar out to the newer suburbs along Kanakapura Road, Bannerghatta Road and Mysore Road, falls in the <strong>Bengaluru South</strong> taluk. It is one of the city’s most established residential areas, and still one of the busiest for new launches. On the <a href="/cities/bengaluru">Mappingg map of Bengaluru</a> we track <strong>124 projects</strong> in ${h.loc('Bengaluru South')}.</p>

<h2>Why buy in South Bengaluru?</h2>
<ul>
  <li><strong>Established neighbourhoods</strong> with schools, hospitals and markets already in place.</li>
  <li><strong>Metro:</strong> the Green Line runs down Kanakapura Road, and the Purple Line west along Mysore Road.</li>
  <li><strong>Greener edges:</strong> projects further out sit close to the Turahalli forest, the Bannerghatta National Park side and the lakes in the south.</li>
  <li><strong>Every size of home,</strong> from studios to 5 BHK homes and plots.</li>
</ul>

<h2>Projects with published prices</h2>
<p>${h.link(305)} by Arvind SmartSpaces starts at ₹1.22 Cr for 2 to 4 BHK homes, and ${h.link(335)} by Godrej Properties at ₹1.49 Cr. Puravankara’s ${h.link(317)} starts at ₹2.55 Cr and ${h.link(341)} at ₹3.10 Cr for 3 BHK homes, and ${h.link(322)} by Sobha at ₹3.4 Cr.</p>
${h.table([305, 335, 317, 341, 322], 'South Bengaluru projects with published prices', KRERA)}

<h2>Projects due by 2027</h2>
${h.table([954, 505, 490, 849, 922, 549, 910, 913, 957, 938], 'South Bengaluru projects due by mid-2027', KRERA)}
<p>${h.link(954)} is due in December 2026, and ${h.link(957)}, which has studios and 1, 2 and 3 BHK homes, in April 2027.</p>

<h2>Projects by the big developers</h2>
<ul>
  <li><strong>Lodha:</strong> three Azur projects, ${h.link(921)} (October 2029), ${h.link(920)} and ${h.link(773)}, with 2 to 5+ BHK homes.</li>
  <li><strong>Prestige Group:</strong> ${h.link(797)}, with 1 to 4 BHK homes due in September 2029.</li>
  <li><strong>Sobha:</strong> ${h.link(564)} (3 and 4 BHK, December 2028) and ${h.link(322)}.</li>
  <li><strong>Mahindra Lifespaces:</strong> ${h.link(683)}, with 3, 4 and 5+ BHK homes.</li>
  <li><strong>Assetz:</strong> ${h.link(957)}, ${h.link(901)}, ${h.link(944)}, ${h.link(764)}, ${h.link(674)} and ${h.link(374)}.</li>
  <li><strong>Brigade, Provident, Shriram and Sattva:</strong> ${h.link(296)}, ${h.link(311)}, ${h.link(291)}, ${h.link(935)}, ${h.link(778)}, ${h.link(861)}, ${h.link(343)} and ${h.link(345)}.</li>
  <li><strong>Others:</strong> ${h.link(882)}, ${h.link(300)}, ${h.link(690)} and ${h.link(895)}.</li>
</ul>

<h2>Studios and 1 BHK homes</h2>
<p>${h.link(831)} offers studios, and ${h.link(422)} and ${h.link(465)} 1 BHK homes. ${h.link(524)}, ${h.link(565)}, ${h.link(863)} and ${h.link(913)} offer 1 BHK homes alongside bigger ones.</p>

<h2>Large homes: 4 BHK and above</h2>
<p>${h.link(849)} offers 4 and 5+ BHK homes due in December 2026. ${h.link(482)} and ${h.link(473)} offer 4 BHK homes due in 2028, and ${h.link(430)} and ${h.link(485)} 4 BHK homes due later. For a mix of 3 and 4 BHK homes, see ${h.link(552)}, ${h.link(675)} and ${h.link(911)}.</p>

<h2>Plotted layouts</h2>
<p>We track 13 plotted layouts in South Bengaluru. ${h.link(660)} is due in December 2026, ${h.link(794)} in March 2027, ${h.link(792)} in May 2027 and ${h.link(887)} in October 2027. Others include ${h.link(550)}, ${h.link(440)}, ${h.link(441)}, ${h.link(442)}, ${h.link(822)}, ${h.link(652)}, ${h.link(496)}, ${h.link(497)} and ${h.link(363)}.</p>
<p>For a plot, check the layout approval, the land conversion to residential use, the khata, and a title going back at least 30 years before you pay.</p>

<h2>Checklist before you book in South Bengaluru</h2>
<ol>
  <li><strong>Check the K-RERA registration</strong> of your exact phase or tower on rera.karnataka.gov.in.</li>
  <li><strong>Ask about the khata</strong> (A-khata or B-khata) and who the civic authority is; the outer suburbs may be under a panchayat.</li>
  <li><strong>Check the distance to the metro</strong> and the main roads on the <a href="/map">live map</a>.</li>
  <li><strong>Read the agreement for sale</strong> before you sign. Our <a href="/blog/agreement-for-sale-clauses-to-check-maharera">agreement for sale guide</a> is written for Maharashtra, but most clauses are the same under the RERA Act.</li>
  <li><strong>Budget for the extra costs:</strong> stamp duty, registration and GST on under-construction homes.</li>
</ol>

<h2>FAQs: New projects in South Bengaluru</h2>
<h3>What is the cheapest new project in South Bengaluru?</h3>
<p>Of the projects with a published price, ${h.link(305)} starts lowest, at ₹1.22 Cr. Most others have not published prices yet.</p>
<h3>Which South Bengaluru projects are due first?</h3>
<p>${h.link(954)}, ${h.link(505)}, ${h.link(490)} and ${h.link(849)} are due in December 2026.</p>
<h3>Are there plots in South Bengaluru?</h3>
<p>Yes, 13 K-RERA registered plotted layouts on our map, the first due in December 2026.</p>
<h3>What about the rest of Bengaluru?</h3>
<p>See our guides to <a href="/blog/new-projects-in-whitefield-bengaluru-east">Whitefield and East Bengaluru</a>, <a href="/blog/new-projects-in-sarjapur-anekal-bengaluru">Sarjapur and Anekal</a> and <a href="/blog/new-projects-in-north-bengaluru-yelahanka">North Bengaluru and Yelahanka</a>.</p>

${BLR_NOTE}
`,
  };
}

function northBengaluruArticle(h) {
  return {
    slug: 'new-projects-in-north-bengaluru-yelahanka',
    title: 'New Projects in North Bengaluru & Yelahanka (2026): Embassy, Godrej, Prestige & 90+ More',
    seo_title: 'New Projects in North Bengaluru & Yelahanka 2026',
    seo_description:
      '93 K-RERA registered projects in North Bengaluru and Yelahanka, towards the airport: Brigade Lumina from ₹1.45 Cr, Embassy, Godrej, Prestige, L&T and Assetz launches, plots and homes due by 2027.',
    excerpt:
      'North Bengaluru, on the airport side of the city, has 93 K-RERA registered projects on our map across Bengaluru North and Yelahanka. Here they are by price, possession date, developer and plots.',
    tags: ['North Bengaluru', 'Yelahanka', 'Bengaluru', 'New Projects', 'K-RERA'],
    cover: {
      theme: 'sky',
      kicker: 'Locality guide',
      lines: ['New Projects in', 'North Bengaluru', '& Yelahanka'],
      stats: [['93', 'projects tracked'], ['₹1.45 Cr', 'homes from'], ['Airport', 'side of the city']],
      tagline: BLR_TAGLINE,
    },
    content: `
<p>North Bengaluru, from Hebbal and Thanisandra out to Yelahanka and the road to Kempegowda International Airport, has become one of the city’s fastest-growing housing markets. On the <a href="/cities/bengaluru">Mappingg map of Bengaluru</a> we track <strong>93 projects</strong> here: 56 in ${h.loc('Bengaluru North')} and 37 in ${h.loc('Yelahanka')}, the two taluks Karnataka RERA uses for this side of the city.</p>

<h2>Why buy in North Bengaluru?</h2>
<ul>
  <li><strong>The airport:</strong> the international airport and the business parks around it bring jobs to the north.</li>
  <li><strong>Roads and metro:</strong> the airport road and the planned metro lines towards the airport and Hebbal are improving access.</li>
  <li><strong>Space:</strong> more land than in the city, so larger projects, townships and plots.</li>
  <li><strong>Big developers</strong>, including Embassy, Godrej, Prestige, Brigade, L&amp;T and Puravankara, are all building here.</li>
</ul>

<h2>Projects with published prices</h2>
<p>${h.link(306)} by Brigade Group starts at ₹1.45 Cr for 2 and 3 BHK homes. ${h.link(338)} by Godrej Properties, a mixed development with 3, 3.5 and 4.5 BHK homes, starts at ₹2.90 Cr. Most other projects have not published prices yet.</p>
${h.table([306, 338], 'North Bengaluru projects with published prices', KRERA)}

<h2>Projects due by 2027</h2>
${h.table([933, 545, 685, 871, 896, 554, 848, 556, 967, 902], 'North Bengaluru projects due by 2027', KRERA)}
<p>${h.link(933)} is due in November 2026, and ${h.link(545)} and ${h.link(685)} in December 2026.</p>

<h2>Projects by the big developers</h2>
<ul>
  <li><strong>Embassy:</strong> ${h.link(428)}, with 1, 2 and 3 BHK homes, and ${h.link(626)}, with 4 and 5+ BHK homes.</li>
  <li><strong>Godrej Properties:</strong> ${h.link(677)} (3 and 4 BHK, May 2030), ${h.link(346)} and ${h.link(338)}.</li>
  <li><strong>Prestige, Brigade and L&amp;T:</strong> ${h.link(702)}, ${h.link(812)} and ${h.link(809)}, each with homes from 1 BHK upwards.</li>
  <li><strong>Puravankara:</strong> two phases of Northern Lights, ${h.link(463)} (December 2029) and ${h.link(464)}.</li>
  <li><strong>Bhartiya City:</strong> five Nikoo Homes projects, ${h.link(949)}, ${h.link(301)}, ${h.link(302)}, ${h.link(292)} and ${h.link(293)}.</li>
  <li><strong>Century Real Estate:</strong> ${h.link(556)} (August 2027), ${h.link(883)}, ${h.link(458)} and ${h.link(447)}.</li>
  <li><strong>Assetz:</strong> ${h.link(906)}, ${h.link(928)}, ${h.link(548)}, ${h.link(905)}, ${h.link(791)} and ${h.link(439)}.</li>
  <li><strong>Vajram, Sattva, TVS Emerald and others:</strong> ${h.link(927)}, ${h.link(348)}, ${h.link(816)}, ${h.link(886)}, ${h.link(309)}, ${h.link(514)}, ${h.link(456)}, ${h.link(774)}, ${h.link(297)}, ${h.link(894)} and ${h.link(769)}.</li>
</ul>

<h2>Large homes: 4 BHK and above</h2>
<p>${h.link(844)} and ${h.link(845)} offer 5+ BHK homes due in May 2028. ${h.link(827)}, ${h.link(862)} and ${h.link(833)} offer 4 BHK homes, and ${h.link(626)}, ${h.link(447)} and ${h.link(466)} offer 4 BHK and larger homes due between 2030 and 2032.</p>

<h2>Plotted layouts</h2>
<p>We track nine plotted layouts in the north. ${h.link(915)} is due in October 2026, and ${h.link(474)}, ${h.link(501)}, ${h.link(653)} and ${h.link(766)} in December 2026. Century Real Estate has three phases of Century OneWorld Seraya: ${h.link(658)}, ${h.link(509)} and ${h.link(333)}. ${h.link(765)} is due in October 2030.</p>
<p>For a plot, check the layout approval, the land conversion to residential use, the khata, and a title going back at least 30 years before you pay.</p>

<h2>Checklist before you book in North Bengaluru</h2>
<ol>
  <li><strong>Check the K-RERA registration</strong> of your exact phase or tower on rera.karnataka.gov.in.</li>
  <li><strong>Check the flight path.</strong> Some areas close to the airport and the Yelahanka air base have height limits and aircraft noise; visit at different times of day.</li>
  <li><strong>Ask about water and the khata,</strong> especially for projects further out, which may be under a panchayat.</li>
  <li><strong>Check the commute</strong> on the <a href="/map">live map</a>, including the traffic at Hebbal.</li>
  <li><strong>Check the occupancy certificate</strong> before you take possession. See our <a href="/blog/occupancy-certificate-oc-completion-certificate-pune">OC and CC guide</a>.</li>
</ol>

<h2>FAQs: New projects in North Bengaluru</h2>
<h3>What is the cheapest new project in North Bengaluru?</h3>
<p>Of the projects with a published price, ${h.link(306)} starts lowest, at ₹1.45 Cr.</p>
<h3>Which North Bengaluru projects are due first?</h3>
<p>${h.link(933)} (November 2026), ${h.link(545)} and ${h.link(685)} (December 2026).</p>
<h3>Is Yelahanka part of North Bengaluru?</h3>
<p>Yes. Karnataka RERA lists it as a separate taluk, so our map shows Yelahanka and Bengaluru North separately, but both are covered in this guide.</p>
<h3>What about the rest of Bengaluru?</h3>
<p>See our guides to <a href="/blog/new-projects-in-whitefield-bengaluru-east">Whitefield and East Bengaluru</a>, <a href="/blog/new-projects-in-sarjapur-anekal-bengaluru">Sarjapur and Anekal</a> and <a href="/blog/new-projects-in-south-bengaluru">South Bengaluru</a>.</p>

${BLR_NOTE}
`,
  };
}

function homeLoanTaxArticle() {
  return {
    slug: 'home-loan-tax-benefits-80c-24b',
    title: 'Home Loan Tax Benefits in India: Principal, Interest, Joint Loans & the New Tax Regime',
    seo_title: 'Home Loan Tax Benefits: Section 80C, 24(b) & New Regime',
    seo_description:
      'How much tax you can save on a home loan: up to ₹1.5 lakh on principal and ₹2 lakh on interest under the old regime, joint loans, under-construction homes, let-out flats and the new regime.',
    excerpt:
      'A home loan can cut your income tax, but how much depends on the tax regime you pick, whether the home is ready and whether you live in it. Here is how the deductions work, with examples.',
    tags: ['Home Loan', 'Income Tax', 'Section 80C', 'Section 24(b)', 'Home Buying Guide'],
    cover: {
      theme: 'morning',
      kicker: 'Buyer’s guide',
      lines: ['Home Loan', 'Tax Benefits', 'Explained'],
      stats: [['₹1.5 L', 'on principal'], ['₹2 L', 'on interest'], ['Old regime', 'for full benefit']],
    },
    content: `
<p>If you are taking a <strong>home loan</strong>, part of what you repay each year can lower your income tax. The two main deductions are on the <strong>principal</strong> you repay and the <strong>interest</strong> you pay. How much you can claim depends on which tax regime you choose, whether the home is complete, and whether you live in it or rent it out. This guide explains each case.</p>
<p>The deductions below are best known by their section numbers in the Income-tax Act, 1961: <strong>Section 80C</strong> for principal and <strong>Section 24(b)</strong> for interest. The Income-tax Act, 2025, which applies from April 2026, renumbers the sections, but banks, employers and most guides still use these names.</p>

<h2>The deductions at a glance</h2>
<div class="table-scroll"><table>
<caption>Home loan tax deductions for an individual (per year)</caption>
<thead><tr><th>What you pay</th><th>Old regime</th><th>New regime</th></tr></thead>
<tbody>
<tr><td>Principal repaid</td><td>Up to ₹1.5 lakh (Section 80C, shared with PF, PPF, insurance etc.)</td><td>Not allowed</td></tr>
<tr><td>Interest: home you live in</td><td>Up to ₹2 lakh (Section 24(b))</td><td>Not allowed</td></tr>
<tr><td>Interest: home you rent out</td><td>Full interest against rent; loss set off against other income up to ₹2 lakh</td><td>Against the rent only; no set-off of a loss</td></tr>
<tr><td>Stamp duty and registration</td><td>Within the ₹1.5 lakh 80C limit, in the year you pay</td><td>Not allowed</td></tr>
</tbody></table></div>

<h2>1. Principal: up to ₹1.5 lakh</h2>
<p>The principal part of your EMI counts towards the <strong>₹1.5 lakh</strong> Section 80C limit. The limit is shared with your provident fund, PPF, life insurance, ELSS and children’s tuition fees, so if your PF already uses most of it, the home loan adds little.</p>
<ul>
  <li><strong>Stamp duty and registration</strong> also count, but only in the year you pay them. See <a href="/blog/stamp-duty-registration-charges-pune">stamp duty and registration charges in Pune</a>.</li>
  <li><strong>You must hold the home for five years.</strong> If you sell it within five years of the end of the financial year in which you got possession, the principal deductions you claimed are added back to your income.</li>
  <li><strong>Only after completion.</strong> The principal deduction starts once construction is complete.</li>
</ul>

<h2>2. Interest on a home you live in: up to ₹2 lakh</h2>
<p>Under the old regime, you can deduct up to <strong>₹2 lakh</strong> a year of interest on a loan for a home you live in. You can treat up to two homes as self-occupied, but the ₹2 lakh limit is for both together.</p>
<p>Two conditions apply. The loan must be for buying or building the home, and construction must be completed within <strong>five years</strong> from the end of the financial year in which you took the loan. If it takes longer, the limit drops to ₹30,000 a year, which is a real risk with a <a href="/blog/possession-delay-rera-buyer-rights-maharera-complaint">delayed project</a>.</p>

<h2>3. Interest paid during construction</h2>
<p>For an under-construction flat, you cannot claim interest until the home is complete. The interest you paid before completion (the pre-EMI or EMI interest) is added up and claimed in <strong>five equal parts</strong>, starting in the year construction is completed. Each year’s part counts within the same ₹2 lakh limit. Our guide to <a href="/blog/payment-plans-construction-linked-subvention-flats-pune">payment plans</a> explains pre-EMI.</p>

<h2>4. Interest on a home you rent out</h2>
<p>If you rent the home out, the rent is taxed, and you can deduct the full interest from it, plus a standard 30% deduction on the rent after municipal taxes. If the interest is more than the rent, the result is a loss:</p>
<ul>
  <li><strong>Old regime:</strong> you can set up to ₹2 lakh of the loss against your salary or other income, and carry the rest forward for up to eight years, to be set against future rent.</li>
  <li><strong>New regime:</strong> you can still deduct the interest from the rent, but a loss cannot be set against your salary.</li>
</ul>

<h2>Joint home loans</h2>
<p>If you buy with your spouse or a family member and you are both <strong>co-owners and co-borrowers</strong>, each of you can claim the deductions separately: up to ₹1.5 lakh on principal and ₹2 lakh on interest each, in the share in which you own the home and repay the loan. For a couple both paying tax under the old regime, that can double the benefit. Being only a co-borrower, without a share in the home, is not enough.</p>

<h2>Old or new regime?</h2>
<p>The new regime has lower tax rates but no deductions for the home you live in. The old regime keeps the deductions but has higher rates. A large interest and principal claim can make the old regime cheaper, especially in the first years of a loan, when most of the EMI is interest. Work out your tax both ways each year. Salaried people can usually switch between regimes each year when filing; those with business income have fewer chances to switch.</p>

<h2>Example</h2>
<p>Say you take a ₹60 lakh loan for 20 years at 8.5% for a completed flat that you live in. Your EMI is about ₹52,000. In the first year you pay roughly ₹5 lakh of interest and ₹1.2 lakh of principal. Under the old regime you can claim ₹2 lakh of interest and the ₹1.2 lakh principal (if your 80C limit isn’t already used up), a total of ₹3.2 lakh. At a 30% tax rate, that saves close to ₹1 lakh in tax. Use our guide to <a href="/blog/home-loan-emi-eligibility-pune">home loan EMI and eligibility</a> to work out your own numbers.</p>

<h2>FAQs</h2>
<h3>Can I claim home loan interest in the new tax regime?</h3>
<p>Not for a home you live in. For a home you rent out, you can deduct the interest from the rent, but not set a loss against your salary.</p>
<h3>Can I claim tax benefits on an under-construction flat?</h3>
<p>Not until construction is complete. Then the interest paid during construction is claimed in five equal parts.</p>
<h3>Can both husband and wife claim on one home loan?</h3>
<p>Yes, if both are co-owners and co-borrowers and both pay the EMIs. Each can claim within their own limits.</p>
<h3>Is there an extra deduction for first-time buyers?</h3>
<p>The extra deductions for first-time buyers (Sections 80EE and 80EEA) applied only to loans sanctioned before April 2017 and March 2022 respectively. They are not available on new loans.</p>

<blockquote>This guide is general information based on the rules as we understand them in October 2026, not tax advice. Tax rules change with each Budget. Check your own case with a chartered accountant before you file.</blockquote>
`,
  };
}

function resaleArticle() {
  return {
    slug: 'buying-resale-flat-checklist-pune',
    title: 'Buying a Resale Flat in Pune: 12 Checks Before You Pay the Token',
    seo_title: 'Buying a Resale Flat in Pune: Documents & Checklist',
    seo_description:
      'What to check before you buy a resale flat in Pune: title chain, society share certificate and NOC, OC, dues, loan closure, TDS, stamp duty and the society transfer.',
    excerpt:
      'A resale flat is ready to move into and you can see exactly what you get, but the paperwork is different from a new project. Here are the documents and checks before you pay a token, and the steps to transfer it into your name.',
    tags: ['Resale Flat', 'Pune', 'Home Buying Guide', 'Housing Society', 'Documents'],
    cover: {
      theme: 'sunrise',
      kicker: 'Buyer’s guide',
      lines: ['Buying a', 'Resale Flat', 'in Pune'],
      stats: [['12', 'checks'], ['1% TDS', 'from ₹50 Lacs'], ['No GST', 'on resale']],
    },
    content: `
<p>A <strong>resale flat</strong> has real advantages. You can see the flat, the building and the neighbours before you buy, you can move in straight away, and there is no GST. But there is no RERA registration to check and no developer to hold to a promise, so the checks you do yourself matter more. This guide lists the documents and checks before you pay a token, and the steps to transfer the flat into your name.</p>

<h2>Resale vs new: what is different</h2>
<ul>
  <li><strong>No GST</strong> on a completed flat, unlike an under-construction one. See <a href="/blog/ready-to-move-vs-under-construction-flats-pune">ready-to-move vs under-construction flats</a>.</li>
  <li><strong>Stamp duty and registration are the same</strong> as for a new flat, on the agreement value or the ready reckoner rate, whichever is higher. See <a href="/blog/stamp-duty-registration-charges-pune">stamp duty and registration charges in Pune</a>.</li>
  <li><strong>RERA usually doesn’t apply</strong> to a sale between two owners, so your protection is in the documents and the agreement.</li>
  <li><strong>The housing society</strong> has to accept you as a member, so it becomes part of the deal.</li>
</ul>

<h2>Documents to ask the seller for</h2>
<ol>
  <li><strong>The chain of agreements.</strong> Every agreement from the builder’s original sale to the seller, registered, with the stamp duty paid. A gap in the chain is a red flag.</li>
  <li><strong>Index II</strong> for the seller’s purchase, which shows the registration at the sub-registrar’s office.</li>
  <li><strong>The share certificate</strong> issued by the housing society in the seller’s name, which shows they are a member.</li>
  <li><strong>A no-objection certificate (NOC) from the society</strong> for the sale, and a statement that there are no dues.</li>
  <li><strong>The occupancy certificate (OC)</strong> for the building. Without it, the building may not be legal to live in, and banks may not lend. See our <a href="/blog/occupancy-certificate-oc-completion-certificate-pune">OC and CC guide</a>.</li>
  <li><strong>Paid bills:</strong> the latest property tax, electricity and maintenance receipts, so you don’t inherit dues.</li>
  <li><strong>Loan papers, if the flat is mortgaged:</strong> a letter from the seller’s bank stating the amount outstanding, and, after it is paid off, a loan closure letter and the original documents returned by the bank.</li>
</ol>
<p>Our list of <a href="/blog/documents-to-check-before-buying-flat-pune">documents to check before buying a flat</a> covers the building-level documents in more detail.</p>

<h2>Checks to do yourself</h2>
<ol start="8">
  <li><strong>A title search.</strong> Get a lawyer to search the sub-registrar’s records for at least 30 years and give a title report. It shows any other sale, mortgage or claim on the flat.</li>
  <li><strong>Check who owns it.</strong> If the flat is jointly owned or inherited, every owner, or every legal heir, has to sign. For an inherited flat, ask for the death certificate and the will, probate or heirship documents.</li>
  <li><strong>Check the area.</strong> Measure the carpet area and compare it with the agreement. Older agreements often show built-up or super built-up area; see <a href="/blog/carpet-area-vs-built-up-vs-super-built-up-area">carpet vs built-up vs super built-up area</a>.</li>
  <li><strong>Check the building.</strong> Look for cracks, leaks and damp, the condition of the lifts, the water supply and the parking. Ask whether a structural audit has been done if the building is older. Our <a href="/blog/site-visit-checklist-before-buying-flat-pune">site visit checklist</a> lists what to look at.</li>
  <li><strong>Check for changes.</strong> An enclosed balcony, a merged terrace or a moved wall may not be in the approved plan, and the society or the municipal corporation can ask for it to be undone.</li>
</ol>

<h2>The money: token, TDS and loans</h2>
<ul>
  <li><strong>Keep the token small</strong> and pay it against a written receipt that states the price, the flat and the date for the agreement, and what happens to the token if the deal falls through.</li>
  <li><strong>TDS.</strong> If the price is ₹50 lakh or more and the seller is resident in India, you must deduct 1% TDS from the payment and deposit it with the government (Form 26QB). If the seller is a non-resident, the TDS rate is much higher; ask a chartered accountant.</li>
  <li><strong>Home loans.</strong> Banks value the flat themselves and may lend less than the price on an older building, or for a shorter term. Get your loan approved before you sign. See <a href="/blog/home-loan-emi-eligibility-pune">home loan EMI and eligibility</a>.</li>
  <li><strong>Pay by bank transfer only</strong>, to the seller’s account, and to their bank if there is a loan outstanding.</li>
</ul>

<h2>Transferring the flat</h2>
<ol>
  <li><strong>Sign and register</strong> the agreement for sale at the sub-registrar’s office, with stamp duty paid. Both sides and two witnesses attend.</li>
  <li><strong>Apply to the society</strong> for membership and the transfer of the share certificate. The society can charge a transfer premium, but it is capped by state rules, so ask for it in writing.</li>
  <li><strong>Transfer the property tax and the electricity connection</strong> to your name.</li>
  <li><strong>Keep the originals</strong> of every document, including the full chain of earlier agreements, safely.</li>
</ol>

<h2>FAQs</h2>
<h3>Is GST payable on a resale flat?</h3>
<p>No. GST applies only to under-construction flats bought from a developer.</p>
<h3>Is stamp duty lower on a resale flat?</h3>
<p>No, it is worked out the same way as for a new flat in Maharashtra.</p>
<h3>Can I buy a resale flat in a building without an OC?</h3>
<p>It is risky. Banks may not lend, and the building may face action. Ask a lawyer before you go ahead.</p>
<h3>Who pays the society transfer charges?</h3>
<p>It depends on what the buyer and seller agree. Write it into the agreement.</p>

<blockquote>This guide is general information, not legal or tax advice. Rules change over time. Have the documents checked by a property lawyer before you pay, and confirm TDS and tax questions with a chartered accountant.</blockquote>
`,
  };
}

// ---- price & BHK guides (computed from the live pins) ----------------------------

// Residential pins with a clean price and BHK mix inside a city's map area.
// Prices are each project's listed *starting* price (usually its smallest home),
// parsed by lib/home/finder.ts, which ignores anything without a clear unit.
const AREA_BOX = {
  pune: { lat: [18.3, 18.85], lng: [73.55, 74.25] },
  mumbai: { lat: [18.85, 19.5], lng: [72.75, 73.45] },
};
// Known data problems kept out of the averages: #257 lists "₹103.96 – 111.2 Cr"
// (lakhs typed as crores); #75 and #975 duplicate #21 and #180.
const PRICE_SKIP = new Set([257, 75, 975]);

function pricedHomes(h, area) {
  const box = AREA_BOX[area];
  return h.all
    .filter((p) => !PRICE_SKIP.has(Number(p.number)))
    .filter((p) => !/commercial|office|retail|shop|plot|land/i.test(p.type || ''))
    .filter((p) => Number(p.lat) >= box.lat[0] && Number(p.lat) <= box.lat[1] && Number(p.lng) >= box.lng[0] && Number(p.lng) <= box.lng[1])
    .map((p) => ({ p, price: parsePriceLakh(p.price), bhk: bhkSizes(p.configuration), area: parseAreaSqft(p.sqft) }))
    .filter((x) => x.price && x.bhk.length);
}

const lakh = (v) => (v >= 100 ? `₹${+(v / 100).toFixed(2)} Cr` : `₹${Math.round(v)} L`);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const bhkName = (k) => (k >= 4 ? '4+ BHK' : `${k} BHK`);
/** The bucket of a project's smallest home: 1, 2, 3 or 4 (= 4 and above). */
const smallest = (bhk) => Math.min(4, Math.floor(Math.min(...bhk)));

/** "By BHK" table: how many projects start at each size, and their starting prices. */
function bhkTable(homes, caption) {
  const rows = [1, 2, 3, 4].map((k) => {
    const g = homes.filter((x) => smallest(x.bhk) === k);
    const offer = homes.filter((x) => x.bhk.some((b) => (k === 4 ? b >= 4 : Math.floor(b) === k))).length;
    if (!g.length && !offer) return '';
    return `<tr><td>${bhkName(k)}</td><td>${offer}</td><td>${g.length}</td><td>${g.length ? lakh(Math.min(...g.map((x) => x.price.min))) : '—'}</td><td>${g.length ? lakh(median(g.map((x) => x.price.min))) : '—'}</td></tr>`;
  }).join('');
  return `<div class="table-scroll"><table><caption>${esc(caption)}</caption>` +
    `<thead><tr><th>Home size</th><th>Projects offering it</th><th>Projects whose smallest home is this size*</th><th>Their lowest starting price</th><th>Their median starting price</th></tr></thead>` +
    `<tbody>${rows}</tbody></table></div>` +
    `<p><small>* A project’s listed starting price is usually the price of its smallest home, so prices are grouped by each project’s smallest size. Homes of the same size inside projects that also sell smaller units can cost less than the figures shown here. Prices are the developers’ listed starting prices on our map; final prices depend on floor, view and the exact unit.</small></p>`;
}

/** Locality comparison: projects, starting-price range, BHK on offer, approx. ₹ per sq ft. */
function localityTable(h, homes, caption, minProjects = 2) {
  const by = new Map();
  for (const x of homes) {
    const name = localitiesOf(x.p.location)[0];
    if (!name || /^(pune|pune city|haveli|mulshi|mumbai|mumbai city)$/i.test(name)) continue;
    if (!by.has(name)) by.set(name, []);
    by.get(name).push(x);
  }
  const rows = [...by.entries()]
    .filter(([, xs]) => xs.length >= minProjects)
    .map(([name, xs]) => {
      const lo = Math.min(...xs.map((x) => x.price.min)), hi = Math.max(...xs.map((x) => x.price.min));
      const sizes = [...new Set(xs.flatMap((x) => x.bhk.map((b) => Math.min(4, Math.floor(b)))))].sort((a, b) => a - b);
      // Starting price ÷ smallest listed area, only where both are published.
      // Ignore mismatched price/area pairs (bad source data): keep ₹3,000–60,000 per sq ft.
      const rates = xs.filter((x) => x.area && x.area.min > 0).map((x) => (x.price.min * 100000) / x.area.min).filter((r) => r >= 3000 && r <= 60000);
      const rate = rates.length ? `≈ ₹${(Math.round(median(rates) / 100) * 100).toLocaleString('en-IN')}` : '—';
      return { name, n: xs.length, lo, hi, sizes, rate };
    })
    .sort((a, b) => a.lo - b.lo);
  const body = rows.map((r) => `<tr><td>${h.loc(r.name)}</td><td>${r.n}</td><td>${lakh(r.lo)}${r.hi > r.lo ? ` – ${lakh(r.hi)}` : ''}</td>` +
    `<td>${r.sizes.map((s) => (s >= 4 ? '4+' : s)).join(', ')} BHK</td><td>${r.rate}</td></tr>`).join('');
  return `<div class="table-scroll"><table><caption>${esc(caption)}</caption>` +
    `<thead><tr><th>Locality</th><th>Projects</th><th>Starting prices</th><th>Sizes on offer</th><th>Approx. ₹ / sq ft**</th></tr></thead>` +
    `<tbody>${body}</tbody></table></div>` +
    `<p><small>** Rough guide: each project’s starting price divided by its smallest listed carpet area, then the median for the locality. Shown only where projects publish both. Always confirm the per-sq-ft rate on carpet area with the developer.</small></p>`;
}

function punePricesArticle(h) {
  const homes = pricedHomes(h, 'pune');
  const affordable = [244, 240, 221, 211, 233, 199, 241, 111];
  const mid = [204, 203, 202, 238, 165, 198, 13, 135, 201, 270];
  const upper = [21, 200, 47, 166, 246, 247, 4, 18, 113, 117];
  const premium = [87, 93, 159, 37, 136, 194];
  const two = homes.filter((x) => smallest(x.bhk) === 2).map((x) => x.price.min);
  const three = homes.filter((x) => smallest(x.bhk) === 3).map((x) => x.price.min);

  return {
    slug: 'flat-prices-in-pune-by-locality-and-bhk',
    title: 'Flat Prices in Pune (2026): 1, 2, 3 & 4 BHK Rates by Locality',
    seo_title: 'Flat Prices in Pune 2026: 2 & 3 BHK Rates by Area',
    seo_description:
      `Flat prices in Pune 2026: starting prices of ${homes.length}+ new projects by locality & BHK — Kharadi, Mundhwa, Hinjewadi, Wakad, Baner & more, with ₹/sq ft.`,
    excerpt:
      'How much does a 2 BHK or 3 BHK flat cost in Pune? We compared the listed starting prices of every priced new project on our map, locality by locality, so you can see where your budget fits before you visit.',
    tags: ['Pune', 'Flat Prices', 'Property Rates', '2 BHK', '3 BHK', 'Price per sq ft'],
    cover: {
      theme: 'golden',
      kicker: 'Price guide',
      lines: ['Flat Prices', 'in Pune 2026', 'by Locality & BHK'],
      stats: [[`${homes.length}+`, 'priced projects'], [lakh(Math.min(...homes.map((x) => x.price.min))), 'lowest entry'], ['1–4+ BHK', 'by locality']],
    },
    content: `
<p><strong>How much does a flat cost in Pune?</strong> It depends far more on the locality than most buyers expect: around ₹1 crore can buy a 3 BHK in parts of Lohegaon or Undri, but only a 2 BHK in Baner or Kharadi. To make this easy to compare, we took the listed starting price of every new residential project on the <a href="/map">Mappingg live map</a> in Pune that publishes one (${homes.length} projects today) and grouped them by home size and by locality.</p>

<p>Use this page to answer three questions quickly: <em>what is a realistic price for the BHK I want, which localities fit my budget, and which projects should I visit first?</em> Every project below links to its own page with configuration, possession date and RERA number.</p>

<h2>Flat prices in Pune by BHK</h2>
<p>Most new projects in Pune start with 2 or 3 BHK homes. Projects that also offer a 1 BHK are rare, and are mostly in Pimpri-Chinchwad and the eastern edge of the city. Here is what the starting prices look like, grouped by each project’s smallest home:</p>
${bhkTable(homes, 'New flats in Pune: starting prices by home size')}
<p>For a deeper look at a single size, see our guides to <a href="/blog/2-bhk-flats-in-pune">2 BHK flats in Pune</a> and <a href="/blog/3-bhk-flats-in-pune">3 BHK flats in Pune</a>. If your ceiling is ₹1 crore, start with <a href="/blog/flats-under-1-crore-in-pune">flats under ₹1 Cr in Pune</a>.</p>

<h2>Flat prices in Pune by locality</h2>
<p>The table below lists every locality with at least two priced new projects, from the lowest starting price up. The last column is a rough ₹-per-sq-ft guide, worked out only where projects publish both a price and a carpet area.</p>
${localityTable(h, homes, 'Starting prices of new projects by Pune locality')}

<h2>Most affordable localities: homes starting under ₹85 Lacs</h2>
<p>The lowest prices on our map are on the city’s growing edges: <strong>Chikhali and Charholi</strong> in Pimpri-Chinchwad, <strong>Lohegaon</strong> near the airport, <strong>Undri and Hadapsar</strong> in the south-east, and <strong>Sus</strong> and <strong>Loni Kalbhor</strong>. Expect longer commutes to the main IT parks, but larger homes for the money and plenty of new social infrastructure coming up.</p>
${h.table(affordable, 'Affordable new projects in Pune')}

<h2>Mid-range: ₹80 Lacs – ₹1.25 Cr in the IT corridors</h2>
<p>This is the busiest band in Pune. In the west, <strong>Hinjewadi, Tathawade, Ravet, Wakad and Mahalunge</strong> serve the Rajiv Gandhi Infotech Park. In the east, the first homes in <strong>Mundhwa and Kharadi</strong> start at around ₹1 Cr. Most of these are 2 and 3 BHK homes in large gated communities.</p>
${h.table(mid, 'Mid-range new projects in Pune')}

<h2>Upper-mid: ₹1.25 Cr – ₹2.25 Cr for 3 BHK family homes</h2>
<p>Bigger 3 and 4 BHK homes in established neighbourhoods such as Kharadi, Balewadi, Wakad, Pimple Saudagar, Mundhwa and Magarpatta mostly start here. This band has the widest choice of large developers.</p>
${h.gallery([4, 21, 200, 117, 166, 18])}
${h.table(upper, 'Upper-mid new projects in Pune')}

<h2>Premium: ₹2.25 Cr and above</h2>
<p>Above ₹2.25 Cr you are looking at larger 3.5 and 4.5 BHK homes in Kharadi, Hadapsar’s Magarpatta side, Kothrud, Viman Nagar, Kalyani Nagar and Koregaon Park. See our full <a href="/blog/luxury-flats-villas-in-pune">luxury flats and villas in Pune</a> guide for more.</p>
${h.table(premium, 'Premium new projects in Pune')}

<h2>How to compare flat prices fairly</h2>
<ol>
  <li><strong>Compare on carpet area.</strong> RERA requires developers to sell by carpet area. Divide the all-in price by the carpet area to compare projects. Our <a href="/blog/carpet-area-vs-built-up-vs-super-built-up-area">carpet vs built-up area guide</a> explains why.</li>
  <li><strong>Add the costs on top of the price.</strong> Stamp duty, registration, GST on under-construction homes, parking, maintenance deposits and legal fees can add a meaningful amount. See <a href="/blog/stamp-duty-registration-charges-pune">stamp duty &amp; registration charges in Pune</a>.</li>
  <li><strong>Check the possession date on MahaRERA.</strong> A cheaper project that is three years away may cost you more in rent and pre-EMI than a ready one. <a href="/blog/ready-to-move-vs-under-construction-flats-pune">Ready-to-move vs under-construction</a> compares the two.</li>
  <li><strong>Confirm the price on the day.</strong> Listed prices are starting prices for the smallest unit. Ask for the cost sheet of the exact flat you like.</li>
</ol>

<h2>FAQs: flat prices in Pune</h2>
<h3>What is the price of a 2 BHK flat in Pune?</h3>
<p>Among new projects on our map whose smallest home is a 2 BHK, starting prices run from about ${lakh(Math.min(...two))} to well above ₹2 Cr, with a median starting price around ${lakh(median(two))}. Pimpri-Chinchwad, Lohegaon and Undri are at the lower end; Baner, Kharadi and Mundhwa at the higher end.</p>
<h3>What is the price of a 3 BHK flat in Pune?</h3>
<p>Projects whose smallest home is a 3 BHK have a median starting price of about ${lakh(median(three))}, and the cheapest start near ${lakh(Math.min(...three))}. 3 BHK homes inside 2 &amp; 3 BHK projects often cost less. Value pockets include Hinjewadi and Wakad in the west and Hadapsar in the east; Koregaon Park, Kalyani Nagar and Viman Nagar are the most expensive.</p>
<h3>Which is the cheapest area to buy a flat in Pune?</h3>
<p>On our map, the lowest starting prices are in Chikhali, Charholi, Lohegaon, Undri and Hadapsar. Check the commute to your workplace before you decide, because the savings can be offset by travel time.</p>
<h3>Where can I see all these projects on a map?</h3>
<p>Open the <a href="/map">Mappingg live map</a> to see every project with its price, BHK options and possession date, or browse <a href="/cities/pune">all projects in Pune</a>.</p>

<blockquote>Prices are the developers’ listed starting prices as shown on Mappingg when this guide was updated. They change often and are not an offer. Confirm the current price, carpet area and payment plan with the developer before you book.</blockquote>
`,
  };
}

function mumbaiBhkBudgetArticle(h) {
  const homes = pricedHomes(h, 'mumbai');
  const under50 = [151, 153, 150, 154, 120, 223, 192, 224];
  const to1cr = [152, 124, 155, 122, 222, 225, 180];
  const to2cr = [174, 183, 177, 131, 132];
  const above = [147, 173, 156, 137, 149, 195];
  const one = homes.filter((x) => x.bhk.some((b) => Math.floor(b) === 1));
  const under1cr = homes.filter((x) => x.price.min < 100).length;

  return {
    slug: 'flats-in-mumbai-thane-navi-mumbai-by-bhk-and-budget',
    title: 'Flats in Mumbai, Thane & Navi Mumbai by BHK and Budget (2026): 1, 2 & 3 BHK Prices',
    seo_title: '1, 2 & 3 BHK Flats in Mumbai & Thane 2026: Prices',
    seo_description:
      `New 1, 2 & 3 BHK flats in Mumbai, Thane, Kalyan-Dombivli & Navi Mumbai by budget — ${under1cr} projects under ₹1 Cr, 1 BHK from ${lakh(Math.min(...one.map((x) => x.price.min)))}, with RERA numbers.`,
    excerpt:
      'Where can you buy a 1, 2 or 3 BHK in the Mumbai region for your budget? Every priced new project on our map across Mumbai, Thane, Kalyan-Dombivli and Navi Mumbai — sorted by price band, with BHK options, possession dates and MahaRERA numbers.',
    tags: ['Mumbai', 'Thane', 'Navi Mumbai', 'Kalyan Dombivli', '1 BHK', '2 BHK', 'Flats Under 1 Crore'],
    cover: {
      theme: 'metro',
      kicker: 'Budget guide · MMR',
      lines: ['Flats in Mumbai,', 'Thane & Navi Mumbai', 'by BHK & Budget'],
      stats: [[`${homes.length}`, 'priced projects'], [`${under1cr}`, 'under ₹1 Cr'], ['1–4 BHK', 'configurations']],
      tagline: 'Mumbai’s live real-estate map',
    },
    content: `
<p>Looking for <strong>flats in Mumbai</strong> but not sure how far your budget will go? In the Mumbai Metropolitan Region (MMR), the answer depends mostly on which side of the city you choose. New homes in Khar and Bandra start in the crores, while 1 and 2 BHK homes in Kalyan, Dombivli and parts of Navi Mumbai start under ₹50 Lacs. This guide groups every priced new residential project on the <a href="/map">Mappingg live map</a> in the region (${homes.length} today) by <strong>BHK and budget</strong>, so you can see your options side by side.</p>

<h2>1, 2 &amp; 3 BHK prices in the Mumbai region</h2>
${bhkTable(homes, 'New flats in Mumbai & MMR: starting prices by home size')}
<p>1 BHK homes are still widely available in the region, unlike in Pune, especially along the Kalyan-Dombivli corridor and in Thane’s Manpada area. 3 BHK and larger homes mostly start above ₹1.5 Cr, except in a few large townships.</p>

<h2>Prices by locality</h2>
${localityTable(h, homes, 'Starting prices of new projects by locality (Mumbai region)')}

<h2>Flats under ₹50 Lacs: 1 &amp; 2 BHK in Thane, Kalyan &amp; Dombivli</h2>
<p>The most affordable new homes on our map are in ${h.loc('Manpada')} (Thane), ${h.loc('Dombivli')}, ${h.loc('Kalyan')} and ${h.loc('Kharghar')}. Most are 1 and 2 BHK homes in large townships with their own schools, shops and open spaces, often close to a suburban railway station. Our <a href="/blog/new-projects-in-kalyan-dombivli-palava-thane">Kalyan, Dombivli, Palava &amp; Thane guide</a> covers these areas in more detail.</p>
${h.gallery([151, 153, 154, 120, 192, 224], 'Mumbai region')}
${h.table(under50, 'New 1 & 2 BHK flats under ₹50 Lacs in the Mumbai region')}

<h2>Flats from ₹50 Lacs to ₹1 Crore</h2>
<p>This band adds bigger 2 BHK and some 3 BHK homes from established developers such as Rustomjee, Lodha and Nivasa in Kalyan-Dombivli, plus ${h.loc('Panvel')}, which is close to the new Navi Mumbai International Airport.</p>
${h.table(to1cr, 'New flats from ₹50 Lacs to ₹1 Cr in the Mumbai region')}

<h2>2 &amp; 3 BHK flats from ₹1 Crore to ₹2 Crore</h2>
<p>Navi Mumbai’s planned nodes (${h.loc('Airoli')}, ${h.loc('Juinagar')} and ${h.loc('Kharghar')}) and Panvel offer 2, 3 and 4 BHK homes in this range. They come with wide roads, CIDCO planning and good rail links. See our <a href="/blog/new-projects-in-navi-mumbai">new projects in Navi Mumbai</a> guide for the full list.</p>
${h.table(to2cr, 'New 2 & 3 BHK flats from ₹1–2 Cr in the Mumbai region')}

<h2>Premium flats above ₹2 Crore</h2>
<p>Above ₹2 Cr the choice spans large 3 and 4 BHK homes at ${h.loc('Palava')} and ${h.loc('Thane')}, sea-facing homes in ${h.loc('Vashi')}, and luxury residences in ${h.loc('Khar')} and ${h.loc('Bandra')}. For Mumbai city projects, read <a href="/blog/new-projects-in-mumbai-andheri-borivali-south-mumbai">new projects in Andheri, Borivali &amp; South Mumbai</a>.</p>
${h.table(above, 'Premium new projects above ₹2 Cr in the Mumbai region')}

<h2>Tips for buying a flat in the Mumbai region</h2>
<ol>
  <li><strong>Compare carpet area, not the brochure size.</strong> Homes in the Mumbai region are often compact, so a small difference in carpet area changes the real price per sq ft a lot. See <a href="/blog/carpet-area-vs-built-up-vs-super-built-up-area">carpet vs built-up area</a>.</li>
  <li><strong>Check the commute on a map.</strong> Distance to the nearest suburban railway or Metro station matters more than kilometres. Open each project on the <a href="/map">live map</a>.</li>
  <li><strong>Verify the MahaRERA registration.</strong> Every project in Maharashtra must be registered before it is sold. <a href="/blog/how-to-check-maharera-registration-number">Here’s how to check a MahaRERA number</a>.</li>
  <li><strong>Budget for the extra costs.</strong> Stamp duty, registration, GST on under-construction homes, and society and maintenance charges come on top of the listed price.</li>
</ol>

<h2>FAQs: flats in Mumbai by BHK and budget</h2>
<h3>Can I buy a flat under ₹50 Lacs in the Mumbai region?</h3>
<p>Yes. On our map, new 1 and 2 BHK homes start under ₹50 Lacs in Thane (Manpada), Dombivli, Kalyan and Kharghar, for example ${h.link(151)}, ${h.link(153)} and ${h.link(154)}.</p>
<h3>What is the starting price of a 2 BHK in Navi Mumbai?</h3>
<p>Among projects on our map, 2 BHK homes in Navi Mumbai start from under ₹75 Lacs in Kharghar and Panvel (for example ${h.link(224)} and ${h.link(225)}), and go up to ₹1.5–2 Cr in Airoli and Juinagar.</p>
<h3>Where are the 1 BHK flats in Mumbai?</h3>
<p>${one.length} priced projects on our map in the region include a 1 BHK, mostly in Kalyan, Dombivli, Thane and Navi Mumbai. Browse <a href="/cities/mumbai">all projects in Mumbai &amp; MMR</a> to filter further.</p>
<h3>Are these prices final?</h3>
<p>No. They are the developers’ listed starting prices, usually for the smallest unit. Ask for a cost sheet for the exact flat, floor and parking before you book.</p>

<blockquote>Prices are the developers’ listed starting prices as shown on Mappingg when this guide was updated. They change often and are not an offer. Confirm the current price, carpet area and payment plan with the developer before you book.</blockquote>
`,
  };
}

function nriArticle() {
  return {
    slug: 'nri-guide-buying-property-in-india-pune',
    title: 'Buying Property in India as an NRI: Rules, Payments, Home Loans, Power of Attorney & Tax',
    seo_title: 'NRI Guide to Buying Property in India (Pune, 2026)',
    seo_description:
      'What NRIs and OCI cardholders can buy in India, how to pay from NRE/NRO accounts, NRI home loans, power of attorney for registration, rental income tax, TDS when you sell and repatriation.',
    excerpt:
      'NRIs and OCI cardholders can buy flats and offices in India without RBI permission, but the payment, paperwork and tax rules differ from a resident’s. Here is how it works, from booking to selling and sending the money back.',
    tags: ['NRI', 'Home Buying Guide', 'Pune', 'Home Loan', 'Income Tax'],
    cover: {
      theme: 'forest',
      kicker: 'Buyer’s guide',
      lines: ['Buying Property', 'in India', 'as an NRI'],
      stats: [['No RBI', 'permission'], ['NRE / NRO', 'payments'], ['2 homes', 'repatriable']],
    },
    content: `
<p>Many Indians living abroad buy a flat back home, to live in later, for their parents, or to rent out. <strong>Non-resident Indians (NRIs)</strong> and <strong>Overseas Citizens of India (OCI cardholders)</strong> can buy most property in India without any special permission, but the money has to come in a particular way, registration needs either a visit or a power of attorney, and tax works differently when you rent or sell. This guide covers each step.</p>

<h2>What NRIs and OCIs can and cannot buy</h2>
<div class="table-scroll"><table>
<caption>Property NRIs and OCI cardholders can buy in India</caption>
<thead><tr><th>Type of property</th><th>Can you buy it?</th></tr></thead>
<tbody>
<tr><td>Flats, villas, residential plots</td><td>Yes, any number, no RBI permission needed</td></tr>
<tr><td>Offices, shops and other commercial property</td><td>Yes, no RBI permission needed</td></tr>
<tr><td>Agricultural land, plantations, farmhouses</td><td>No (only by inheritance)</td></tr>
<tr><td>Any property by inheritance or gift from a relative</td><td>Yes (agricultural land by inheritance only)</td></tr>
</tbody></table></div>
<p>These rules come from the Foreign Exchange Management Act (FEMA) and its rules on non-debt instruments. Foreign citizens who are not OCI cardholders are under stricter rules and generally need RBI approval, so this guide is for NRIs and OCIs.</p>

<h2>How to pay</h2>
<p>The payment for the property must come through normal banking channels. You can pay from:</p>
<ul>
  <li><strong>Money sent from abroad</strong> into India through a bank (an inward remittance).</li>
  <li><strong>Your NRE or FCNR(B) account</strong>, which holds money earned abroad.</li>
  <li><strong>Your NRO account</strong>, which holds money earned in India, such as rent or dividends.</li>
</ul>
<p>You cannot pay in foreign currency notes or traveller’s cheques, or from a bank account outside India directly to the developer. Keep the bank advice for every remittance (the foreign inward remittance certificate or a bank statement showing it). It is your proof of where the money came from, and you will need it if you sell and want to send the money back abroad.</p>
<p>Stamp duty and registration charges are the same as for a resident; see <a href="/blog/stamp-duty-registration-charges-pune">stamp duty and registration charges in Pune</a>. If you buy from a resident seller or a developer and the price is ₹50 lakh or more, you deduct 1% TDS just like a resident buyer.</p>

<h2>Home loans for NRIs</h2>
<p>Most Indian banks and housing finance companies lend to NRIs. The loan is in rupees and is repaid from your NRE or NRO account or by remittances from abroad, not in cash.</p>
<ul>
  <li><strong>How much:</strong> the same limits as for residents, up to 75–90% of the property value depending on the loan size. Stamp duty and registration are paid from your own money.</li>
  <li><strong>What banks ask for:</strong> your passport and visa or OCI card, overseas work contract or business proof, recent salary slips and bank statements, sometimes an overseas credit report, and your PAN.</li>
  <li><strong>A co-applicant in India</strong> (often a parent or spouse) or a power of attorney holder makes the paperwork easier, because the bank needs someone to sign and deal with it locally.</li>
  <li><strong>Term:</strong> often shorter than for residents, depending on your age and the type of work you do abroad.</li>
</ul>
<p>Our guide to <a href="/blog/home-loan-emi-eligibility-pune">home loan EMI and eligibility</a> shows how banks work out how much you can borrow.</p>

<h2>Buying without flying in: power of attorney</h2>
<p>The agreement for sale has to be registered at the sub-registrar’s office, with photographs and fingerprints of the parties. If you cannot come to India for that, you can give a trusted person, usually a family member, a <strong>power of attorney (PoA)</strong> to sign and register for you.</p>
<ol>
  <li><strong>Make it specific.</strong> A special power of attorney that names the flat, the project and what the holder can do (sign, pay, register, take possession) is safer than a general one, and banks and sub-registrars accept it more easily.</li>
  <li><strong>Sign it in front of the right official.</strong> Sign before an Indian embassy or consulate officer, or before a local notary and then have it apostilled if the country is part of the Hague Apostille Convention.</li>
  <li><strong>Get it stamped in India.</strong> A PoA signed abroad has to be stamped (adjudicated) in India within three months of reaching India. In Pune, that is done at the office of the Collector of Stamps.</li>
  <li><strong>Cancel it when the work is done,</strong> in writing, so it can’t be misused later.</li>
</ol>

<h2>Checks you still have to do</h2>
<p>From abroad it is harder to visit the site and meet the developer, so the checks matter more:</p>
<ul>
  <li><strong>Check the RERA registration</strong> and the project’s progress reports. RERA protects NRIs exactly as it protects residents, and you can file a complaint online. See <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA registration number</a>.</li>
  <li><strong>Get a video site visit</strong>, or ask someone you trust to visit. Our <a href="/blog/site-visit-checklist-before-buying-flat-pune">site visit checklist</a> lists what they should look at.</li>
  <li><strong>Read the agreement</strong> before you or your PoA holder sign it. See <a href="/blog/agreement-for-sale-clauses-to-check-maharera">clauses to check in the agreement for sale</a>.</li>
  <li><strong>Pay only to the project’s bank account</strong> named in the agreement, never to an individual.</li>
</ul>

<h2>Tax while you own the flat</h2>
<ul>
  <li><strong>Rent is taxed in India.</strong> A tenant who pays rent to an NRI must deduct TDS (about 31% including cess) before paying you, unless you get a lower deduction certificate from the Income Tax Department. You can claim the TDS back when you file your Indian return.</li>
  <li><strong>Home loan deductions</strong> are available to NRIs under the old tax regime, on the same terms as residents. See <a href="/blog/home-loan-tax-benefits-80c-24b">home loan tax benefits</a>.</li>
  <li><strong>Tax where you live.</strong> Your country of residence may also tax the rent. A double taxation avoidance agreement (DTAA) usually lets you claim credit for the Indian tax.</li>
</ul>

<h2>Tax when you sell</h2>
<p>If you sell after holding the property for more than <strong>24 months</strong>, the gain is long-term and is taxed at 12.5% plus surcharge and cess. If you sell earlier, the gain is short-term and is taxed at your slab rate.</p>
<p>When the seller is an NRI, the buyer must deduct TDS on the <strong>capital gain at the rates above</strong>, not the 1% that applies to a resident seller. The buyer needs a TAN for this. Because buyers often deduct on the whole price to be safe, sellers usually apply to the Income Tax Department for a <strong>lower deduction certificate</strong> before the sale, so that TDS is taken only on the actual gain.</p>

<h2>Sending the money back abroad</h2>
<ul>
  <li><strong>Up to what you paid in foreign exchange:</strong> the sale money of up to <strong>two residential properties</strong> can be sent back, up to the amount you originally paid from abroad or from your NRE/FCNR account (including loan EMIs paid that way).</li>
  <li><strong>Anything more</strong> goes to your NRO account. From the NRO account you can send up to <strong>USD 1 million a financial year</strong> abroad, after tax, with Forms 15CA and 15CB filed through your bank and a chartered accountant.</li>
</ul>
<p>This is why the remittance records from when you bought matter: they decide how much you can send back easily.</p>

<h2>FAQs</h2>
<h3>Do NRIs need RBI permission to buy a flat in India?</h3>
<p>No. NRIs and OCI cardholders can buy residential and commercial property without RBI permission. Only agricultural land, plantations and farmhouses are off limits, except by inheritance.</p>
<h3>Can an NRI buy a flat jointly with a resident?</h3>
<p>Yes. The money for the purchase still has to come through the routes above.</p>
<h3>Can I pay the developer from my bank account abroad?</h3>
<p>No. Send the money to India first, or pay from your NRE, FCNR or NRO account.</p>
<h3>Do I need a PAN?</h3>
<p>Yes, in practice. It is needed for registration above certain values, for a home loan, for TDS and for filing a tax return on rent or a sale.</p>

<blockquote>This guide is general information based on the rules as we understand them in October 2026, not legal or tax advice. FEMA and tax rules change, and your country of residence has its own rules. Check your case with a chartered accountant and a property lawyer before you buy or sell.</blockquote>
`,
  };
}

function maintenanceArticle() {
  return {
    slug: 'maintenance-charges-sinking-fund-society-handover-pune',
    title: 'Maintenance Charges After Possession in Pune: Advance Maintenance, Sinking Fund, GST & Society Handover',
    seo_title: 'Flat Maintenance Charges in Pune: What You Pay & Why',
    seo_description:
      'What you pay at and after possession of a flat in Pune: advance maintenance, society charges, sinking and repair funds, GST on maintenance, property tax, and how the developer hands over to the society.',
    excerpt:
      'Getting the keys is not the last payment. Here is what you pay at possession, how monthly maintenance is worked out, when GST applies, and how the developer has to hand the building and the money over to your housing society.',
    tags: ['Maintenance Charges', 'Housing Society', 'Pune', 'Home Buying Guide', 'Possession'],
    cover: {
      theme: 'mint',
      kicker: 'Buyer’s guide',
      lines: ['Maintenance', 'Charges After', 'Possession'],
      stats: [['12–24 mo', 'advance'], ['₹7,500', 'GST threshold'], ['5 yrs', 'defect liability']],
    },
    content: `
<p>When you take possession of a new flat, the developer’s demand letter usually has a second page: <strong>advance maintenance</strong>, society charges, deposits and more. After that comes a monthly maintenance bill for as long as you own the flat. This guide explains what each charge is for, how monthly maintenance is worked out, when GST applies, and how the developer hands the building over to the housing society.</p>

<h2>What you pay at possession</h2>
<div class="table-scroll"><table>
<caption>Typical charges collected at possession of a new flat</caption>
<thead><tr><th>Charge</th><th>What it is for</th></tr></thead>
<tbody>
<tr><td>Advance maintenance</td><td>Usually 12 to 24 months of maintenance, used to run the building until the society takes over</td></tr>
<tr><td>Society formation and legal charges</td><td>Registering the housing society and its documents</td></tr>
<tr><td>Share money and entrance fee</td><td>Your membership of the society; small amounts</td></tr>
<tr><td>Corpus or sinking fund deposit</td><td>A one-time amount kept for major repairs in future years</td></tr>
<tr><td>Electricity and water connection deposits</td><td>Meters and connections, often paid through the developer</td></tr>
<tr><td>Club membership</td><td>The clubhouse, if it was not included in the price</td></tr>
</tbody></table></div>
<p>All of these should be in the agreement for sale or the cost sheet you got at booking. If a charge appears at possession that isn’t in either, ask for the clause that allows it. Our guide to <a href="/blog/stamp-duty-registration-charges-pune">stamp duty and hidden costs</a> covers the costs at booking and registration.</p>

<h2>When maintenance starts</h2>
<p>Until possession is offered, the developer pays for running the building. Once the developer has the <a href="/blog/occupancy-certificate-oc-completion-certificate-pune">occupancy certificate</a> and offers you possession, the agreement usually says you pay maintenance from that date, often after a short notice period, <strong>whether or not you move in</strong>. Delaying possession to avoid maintenance doesn’t work.</p>

<h2>How monthly maintenance is worked out</h2>
<p>New projects in Pune usually charge maintenance at a rate <strong>per square foot</strong> of area each month, so a bigger flat pays more. Under the Maharashtra model bye-laws that most housing societies adopt, some costs (such as staff and common services) are shared equally per flat, while others (such as the sinking fund) are shared by area. Ask which area the rate is on: carpet area or a larger figure. See <a href="/blog/carpet-area-vs-built-up-vs-super-built-up-area">carpet vs built-up vs super built-up area</a>.</p>
<p><strong>Example:</strong> at ₹4 per sq ft a month on an 800 sq ft flat, maintenance is ₹3,200 a month, and 24 months in advance is ₹76,800 (plus GST if it applies). Projects with large clubhouses, pools and many lifts cost more to run, so look at the expected maintenance as well as the price when you compare projects.</p>
<p>Monthly maintenance typically pays for security, housekeeping, lifts, generators and pumps (running and annual contracts), common-area electricity, the water supply, the sewage treatment plant, garden upkeep, insurance and the society’s office costs.</p>

<h2>Sinking fund and repair fund</h2>
<p>The Maharashtra model bye-laws require a society to put money aside every year for the building’s future:</p>
<ul>
  <li><strong>Sinking fund:</strong> at least 0.25% of the construction cost of each flat every year, kept for major repairs or rebuilding.</li>
  <li><strong>Repairs and maintenance fund:</strong> about 0.75% of the construction cost of each flat a year, for regular repairs.</li>
</ul>
<p>These are part of your maintenance bill. A healthy sinking fund means that a big repair, such as waterproofing the terrace or replacing lifts, doesn’t need a large one-off demand from every member.</p>

<h2>GST on maintenance</h2>
<p>GST at <strong>18%</strong> applies to maintenance only when both of these are true:</p>
<ol>
  <li>The society’s total collections are more than <strong>₹20 lakh a year</strong>, and</li>
  <li>Your contribution is more than <strong>₹7,500 a month</strong>.</li>
</ol>
<p>If your bill is more than ₹7,500, GST is charged on the whole amount, not just the part above ₹7,500. Most flats in Pune pay less than that, so most owners don’t pay GST on monthly maintenance. Advance maintenance collected by the <strong>developer</strong> before handover is different: developers usually charge GST on it, so check the demand letter.</p>

<h2>Property tax</h2>
<p>Property tax is separate from maintenance. The Pune Municipal Corporation (PMC) or Pimpri-Chinchwad Municipal Corporation (PCMC) assesses each flat after the occupancy certificate and sends the bill to the owner. PMC gives a concession on property tax for a home the owner lives in; apply for it with the form PMC asks for, as it isn’t always applied automatically. Some societies collect property tax with the maintenance bill and pay it on members’ behalf.</p>

<h2>If you rent the flat out</h2>
<p>Societies in Maharashtra can charge <strong>non-occupancy charges</strong> on flats that are rented out, but these are capped at 10% of the service charges (not counting municipal taxes). A society can’t charge you more than that just because you don’t live there. If you sell, the society can charge a transfer premium, which state rules cap at ₹25,000.</p>

<h2>Society formation and handover</h2>
<p>Under MahaRERA rules, the developer has to apply to register the housing society within <strong>three months</strong> of the date when 51% of the flats have been booked. After the building is complete, the developer must transfer the building and the land (the conveyance) to the society within the time set in the agreement and the rules. If the developer doesn’t, the society can apply to the District Deputy Registrar of co-operative societies for <strong>deemed conveyance</strong>.</p>
<p>At handover, the society should get from the developer:</p>
<ul>
  <li><strong>The money:</strong> the unspent advance maintenance, the corpus or sinking fund deposits and any other deposits collected from members, with audited accounts.</li>
  <li><strong>The documents:</strong> approved and as-built plans, the commencement and occupancy certificates, fire and lift approvals, and the conveyance papers.</li>
  <li><strong>Warranties and contracts:</strong> for lifts, generators, pumps, the sewage treatment plant and fire systems, so the society knows when they expire.</li>
</ul>

<h2>Defects after possession</h2>
<p>Under RERA, if you find a structural defect or a defect in workmanship, quality or services within <strong>five years</strong> of possession, the developer has to fix it within 30 days of being told, at no cost. Report defects in writing and keep a copy. If the developer doesn’t act, you can complain to MahaRERA. See our guide to <a href="/blog/possession-delay-rera-buyer-rights-maharera-complaint">RERA rights and MahaRERA complaints</a>.</p>

<h2>Before you book: questions to ask</h2>
<ul>
  <li>What will monthly maintenance be, per sq ft and on which area?</li>
  <li>How many months of advance maintenance will you collect, and is GST extra?</li>
  <li>Is there a corpus or sinking fund deposit, and how much?</li>
  <li>Is club membership included in the price?</li>
  <li>When will the society be formed, and when will the conveyance be done?</li>
</ul>

<h2>FAQs</h2>
<h3>Do I have to pay maintenance if my flat is empty?</h3>
<p>Yes. Maintenance is due from the date possession is offered, whether or not you live there.</p>
<h3>Is GST charged on society maintenance?</h3>
<p>Only if the society collects more than ₹20 lakh a year and your bill is more than ₹7,500 a month. Then it is 18% on the whole bill.</p>
<h3>What happens to the advance maintenance I paid the developer?</h3>
<p>The developer uses it to run the building until handover, and must pass the unspent balance, with accounts, to the society.</p>
<h3>Who decides the maintenance amount after handover?</h3>
<p>The society’s managing committee and general body, under its bye-laws.</p>

<blockquote>This guide is general information based on the rules as we understand them in October 2026, not legal advice. Your agreement for sale and your society’s bye-laws set the details. Check them, and ask a property lawyer about any dispute.</blockquote>
`,
  };
}

function gstOnFlatsArticle() {
  return {
    slug: 'gst-on-flats-under-construction-ready-to-move',
    title: 'GST on Flats in 2026: Under-Construction vs Ready-to-Move, the 1% Affordable Rate & What Else Is Taxed',
    seo_title: 'GST on Flats: 5%, 1% or Nil? Under-Construction vs Ready',
    seo_description:
      'How much GST you pay on a new flat: 5% on under-construction homes, 1% on affordable housing, no GST on ready-to-move flats with an OC or on resale. With Pune examples and what parking, clubhouse and maintenance attract.',
    excerpt:
      'GST can add lakhs to the price of a new flat, or nothing at all. Here is when it is 5%, when it is 1%, when there is no GST, and how it applies to parking, the clubhouse and maintenance.',
    tags: ['GST', 'Home Buying Guide', 'Under Construction', 'Pune', 'Taxes'],
    cover: {
      theme: 'sky',
      kicker: 'Buyer’s guide',
      lines: ['GST on Flats', 'Under-Construction', 'vs Ready'],
      stats: [['5%', 'under construction'], ['1%', 'affordable'], ['Nil', 'ready with OC']],
    },
    content: `
<p>The price on a new project’s brochure often doesn’t include <strong>GST</strong>. Depending on the flat, it can add 5% to the price, just 1%, or nothing at all. This guide explains which rate applies to you, what “affordable housing” means for GST, and how GST works on parking, the clubhouse and maintenance.</p>

<h2>The GST rates on homes</h2>
<div class="table-scroll"><table>
<caption>GST on buying a home (rates in force since 1 April 2019)</caption>
<thead><tr><th>What you buy</th><th>GST</th></tr></thead>
<tbody>
<tr><td>Under-construction flat (not affordable housing)</td><td><strong>5%</strong>, without input tax credit</td></tr>
<tr><td>Under-construction flat that counts as affordable housing</td><td><strong>1%</strong>, without input tax credit</td></tr>
<tr><td>Ready-to-move flat, whole price paid after the completion / occupancy certificate</td><td><strong>No GST</strong></td></tr>
<tr><td>Resale flat bought from its owner</td><td><strong>No GST</strong></td></tr>
<tr><td>Under-construction office or shop</td><td>12%, with input tax credit</td></tr>
</tbody></table></div>
<p>The 5% and 1% are effective rates: the law treats a third of the price as the value of the land, which isn’t taxed, and charges GST on the rest. You simply pay 5% (or 1%) of the agreement value.</p>
<p>“Without input tax credit” means the developer can’t claim back the GST it paid on cement, steel and contractors. That cost is part of the developer’s price, so you won’t see it as a separate line.</p>

<h2>What counts as affordable housing for GST</h2>
<p>A flat gets the 1% rate only if <strong>both</strong> of these are true:</p>
<ol>
  <li><strong>Carpet area</strong> of up to <strong>60 sq m (about 645 sq ft)</strong> in the metro cities, or up to <strong>90 sq m (about 968 sq ft)</strong> anywhere else; and</li>
  <li>The price (the gross amount charged) is <strong>₹45 lakh or less</strong>.</li>
</ol>
<p>For this rule, the metro cities are Bengaluru, Chennai, Delhi NCR (Delhi, Noida, Greater Noida, Ghaziabad, Gurugram and Faridabad), Hyderabad, Kolkata and Mumbai including the whole Mumbai Metropolitan Region, so Thane, Navi Mumbai, Kalyan and Dombivli use the 60 sq m limit. <strong>Pune is not on the list</strong>, so in Pune and Pimpri-Chinchwad a flat of up to 90 sq m carpet area qualifies, as long as the price is within ₹45 lakh.</p>
<p>The limit is on <a href="/blog/carpet-area-vs-built-up-vs-super-built-up-area">carpet area</a>, the figure on the RERA registration and in the agreement, not the larger “super built-up” area in some brochures.</p>

<h2>Examples</h2>
<div class="table-scroll"><table>
<caption>GST on three under-construction flats in Pune</caption>
<thead><tr><th>Flat</th><th>Carpet area</th><th>Agreement value</th><th>Rate</th><th>GST</th></tr></thead>
<tbody>
<tr><td>1 BHK, Ravet</td><td>420 sq ft</td><td>₹38 lakh</td><td>1%</td><td>₹38,000</td></tr>
<tr><td>2 BHK, Wakad</td><td>720 sq ft</td><td>₹78 lakh</td><td>5% (price over ₹45 lakh)</td><td>₹3,90,000</td></tr>
<tr><td>3 BHK, Kharadi</td><td>1,100 sq ft</td><td>₹1.45 crore</td><td>5%</td><td>₹7,25,000</td></tr>
</tbody></table></div>
<p>The same 1 BHK bought after the occupancy certificate, with the whole price paid then, would have no GST. That is one reason ready-to-move flats can cost less in total than the headline prices suggest. See <a href="/blog/ready-to-move-vs-under-construction-flats-pune">ready-to-move vs under-construction flats</a>.</p>

<h2>When there is no GST</h2>
<ul>
  <li><strong>Completed flats.</strong> GST doesn’t apply where the entire price is received after the competent authority issues the completion certificate or the <a href="/blog/occupancy-certificate-oc-completion-certificate-pune">occupancy certificate</a>. Ask the developer for a copy of the certificate before you rely on this.</li>
  <li><strong>Resale flats.</strong> Buying from an individual owner is a sale of property, not a supply by a business, so there is no GST. See our <a href="/blog/buying-resale-flat-checklist-pune">resale flat checklist</a>.</li>
  <li><strong>Land and plots on their own.</strong> Sale of land isn’t taxed under GST (development services that come with a plot can be).</li>
</ul>
<p>If you booked during construction and the OC arrives before your last payments, how GST applies to the later instalments is something to confirm with the developer in writing, and to check in the agreement.</p>

<h2>GST on parking, clubhouse and other charges</h2>
<ul>
  <li><strong>Car parking, floor-rise and preferential location charges</strong> that are part of the price of the flat in the same agreement take the same rate as the flat (5% or 1%).</li>
  <li><strong>Club membership, maintenance and other services</strong> charged separately are generally taxed at <strong>18%</strong>.</li>
  <li><strong>Advance maintenance</strong> collected by the developer at possession usually has 18% GST added. Monthly maintenance paid to your housing society has GST only above ₹7,500 a month (and ₹20 lakh a year for the society). See <a href="/blog/maintenance-charges-sinking-fund-society-handover-pune">maintenance charges after possession</a>.</li>
  <li><strong>Stamp duty and registration</strong> are state charges, not GST, and are worked out separately. See <a href="/blog/stamp-duty-registration-charges-pune">stamp duty and registration charges in Pune</a>.</li>
</ul>

<h2>How GST is collected</h2>
<p>On an under-construction flat, the developer adds GST to each instalment as it falls due: with a <a href="/blog/payment-plans-construction-linked-subvention-flats-pune">construction-linked plan</a>, at each slab or stage. Each demand letter should show the instalment and the GST on it separately, along with the developer’s GSTIN. Keep every receipt; together they show how much GST you paid in total.</p>
<p>GST on a home you buy to live in can’t be claimed back, and it isn’t part of the home-loan tax deductions. It does count as part of what you paid for the flat when you later work out capital gains on selling it.</p>

<h2>Questions to ask before you book</h2>
<ul>
  <li>Is the quoted price “all inclusive”, or is GST extra?</li>
  <li>Which rate applies, 5% or 1%, and on what carpet area and price?</li>
  <li>Are parking and floor-rise charges in the same agreement as the flat?</li>
  <li>Which charges at possession (club, maintenance, legal) will have 18% GST?</li>
  <li>When is the occupancy certificate expected?</li>
</ul>

<h2>FAQs</h2>
<h3>Is GST charged on a ready-to-move flat?</h3>
<p>Not if the whole price is paid after the completion or occupancy certificate has been issued.</p>
<h3>Is there GST on a resale flat?</h3>
<p>No. You pay stamp duty and registration, but not GST.</p>
<h3>Is a ₹50 lakh, 600 sq ft flat in Pune “affordable” for GST?</h3>
<p>No. The carpet area is within 90 sq m, but the price is above ₹45 lakh, so the rate is 5%.</p>
<h3>Can the developer charge 12% or 18% on my flat?</h3>
<p>Not on the flat itself; residential flats are at 5% or 1%. 18% applies to separate services such as maintenance or club membership.</p>

<blockquote>This guide is general information based on the GST rates and rules as we understand them in October 2026, not tax advice. Rates can change through GST Council decisions. Check your cost sheet and agreement, and ask a chartered accountant about your own case.</blockquote>
`,
  };
}

function capitalGainsArticle() {
  return {
    slug: 'capital-gains-tax-on-sale-of-flat-india',
    title: 'Capital Gains Tax on Selling a Flat in India (2026): 12.5% LTCG, Indexation, Section 54 & 54EC',
    seo_title: 'Capital Gains Tax on Selling a Flat: Rates & Exemptions',
    seo_description:
      'How capital gains on selling a flat are taxed: short-term vs long-term, the 12.5% rate and the indexation choice for older homes, what you can deduct, and saving tax with Section 54, 54EC and the capital gains account scheme.',
    excerpt:
      'Selling a flat at a profit means capital gains tax, but how much depends on how long you owned it and what you do with the money. Here are the rates, what you can deduct, and the exemptions for buying another home.',
    tags: ['Capital Gains', 'Income Tax', 'Selling Property', 'Home Buying Guide', 'Taxes'],
    cover: {
      theme: 'slate',
      kicker: 'Tax guide',
      lines: ['Capital Gains', 'Tax on Selling', 'a Flat'],
      stats: [['24 mo', 'long-term'], ['12.5%', 'LTCG'], ['₹10 Cr', 'Sec 54 cap']],
    },
    content: `
<p>When you sell a flat for more than it cost you, the profit is a <strong>capital gain</strong> and is taxed. How much tax depends on how long you owned the flat, what you can add to its cost, and whether you put the money into another home or specified bonds. This guide covers the rules for resident individuals selling a home in India.</p>

<h2>Short-term or long-term?</h2>
<div class="table-scroll"><table>
<caption>How the gain on a flat is taxed</caption>
<thead><tr><th>You owned the flat for</th><th>Type of gain</th><th>Tax</th></tr></thead>
<tbody>
<tr><td>24 months or less</td><td>Short-term capital gain (STCG)</td><td>Added to your income and taxed at your slab rate</td></tr>
<tr><td>More than 24 months</td><td>Long-term capital gain (LTCG)</td><td><strong>12.5%</strong> without indexation (see below for older homes)</td></tr>
</tbody></table></div>
<p>Health and education cess of 4% is added to the tax, and surcharge too on higher incomes. The holding period usually runs from the date you acquired the flat, normally the registration of your purchase. For a flat bought under construction, the date of allotment can matter, so ask your chartered accountant which date applies to you.</p>

<h2>The 12.5% rate and the indexation choice</h2>
<p>For sales on or after <strong>23 July 2024</strong>, long-term gains on property are taxed at <strong>12.5% without indexation</strong>. Before that, the rate was 20% with indexation, which raises the cost of the flat in line with inflation.</p>
<p>For a resident individual or HUF selling a home <strong>acquired before 23 July 2024</strong>, the tax is the lower of:</p>
<ul>
  <li>12.5% of the gain without indexation, or</li>
  <li>20% of the gain worked out with indexation.</li>
</ul>
<p>Indexation usually wins for homes owned for many years with only a modest rise in price; the flat 12.5% usually wins when the price has risen a lot. Work out both, or ask your CA to.</p>

<h2>Working out the gain</h2>
<p><strong>Capital gain = sale price − expenses on the sale − cost of the flat − cost of improvements</strong></p>
<ul>
  <li><strong>Cost of the flat:</strong> what you paid the seller or developer, plus <a href="/blog/stamp-duty-registration-charges-pune">stamp duty and registration</a>, GST on an under-construction purchase, and brokerage you paid when buying.</li>
  <li><strong>Improvements:</strong> lasting additions such as a new room or structural work, with bills. Routine repairs and painting don’t count.</li>
  <li><strong>Sale expenses:</strong> brokerage and legal fees you pay to sell.</li>
  <li><strong>Homes bought before 1 April 2001:</strong> you can use the fair market value on 1 April 2001 as the cost instead.</li>
</ul>
<p><strong>Example:</strong> you bought a flat in 2016 for ₹50 lakh and paid ₹3.5 lakh in stamp duty and registration. In 2026 you sell it for ₹90 lakh and pay ₹90,000 in brokerage. The gain is ₹90 lakh − ₹0.9 lakh − ₹53.5 lakh = <strong>₹35.6 lakh</strong>. At 12.5% plus 4% cess, the tax is about <strong>₹4.63 lakh</strong>. Because the flat was bought before July 2024, check whether 20% with indexation comes out lower.</p>

<h2>If the sale price is below the stamp duty value</h2>
<p>If you sell for less than the government’s stamp duty value (the ready reckoner value in Maharashtra) and the difference is more than <strong>10%</strong>, the tax law treats the stamp duty value as your sale price. Selling far below the ready reckoner rate on paper doesn’t lower the tax, and the buyer can be taxed on the difference too.</p>

<h2>Saving tax: buy another home (Section 54)</h2>
<p>If you reinvest a long-term gain in <strong>one residential house in India</strong>, the gain is exempt up to the amount invested:</p>
<ul>
  <li><strong>Buy</strong> the new home within 1 year before or 2 years after the sale, or <strong>build</strong> it within 3 years.</li>
  <li>The exemption is capped at <strong>₹10 crore</strong> of gain.</li>
  <li>Once in your lifetime, if the gain is up to ₹2 crore, you can split it across <strong>two</strong> homes.</li>
  <li>If you sell the new home within <strong>3 years</strong>, the exemption is taken back.</li>
</ul>
<p>Not ready to buy before your return is due? Deposit the unused gain in the <strong>Capital Gains Account Scheme</strong> at a bank before the income tax return due date, and use it for the new home within the time limits. Money left unused at the end is taxed then.</p>

<h2>Saving tax: specified bonds (Section 54EC)</h2>
<p>You can also invest up to <strong>₹50 lakh</strong> of the long-term gain in specified bonds (such as those of NHAI, REC, PFC and IRFC) within <strong>6 months</strong> of the sale. They are locked in for <strong>5 years</strong> and the interest is taxable. You can use Section 54 and 54EC together on the same sale.</p>

<h2>TDS when you sell</h2>
<p>If the price is <strong>₹50 lakh or more</strong>, the buyer must deduct <strong>1% TDS</strong>, pay it to the government and file Form 26QB, and give you Form 16B. The TDS shows in your Form 26AS and counts towards your tax. Give the buyer your PAN, or the TDS rate goes up. Sellers who are NRIs are taxed differently, with TDS on the gain at much higher rates. See our <a href="/blog/nri-guide-buying-property-in-india-pune">NRI property guide</a>.</p>

<h2>Selling within 5 years? Check your home-loan deductions</h2>
<p>If you claimed the Section 80C deduction for home-loan principal repayment, stamp duty or registration, and you sell the flat within <strong>5 years</strong> from the end of the year you got possession, the deductions you claimed are added back to your income in the year of sale. See <a href="/blog/home-loan-tax-benefits-80c-24b">home loan tax benefits</a>.</p>

<h2>Reporting the sale</h2>
<p>Report the sale and the gain in your income tax return, in the capital gains schedule (ITR-2 or ITR-3 rather than ITR-1), even if the gain is fully exempt. Keep your purchase and sale deeds, receipts for stamp duty, GST and brokerage, bills for improvements, and proof of any reinvestment.</p>

<h2>FAQs</h2>
<h3>How long must I own a flat for the gain to be long-term?</h3>
<p>More than 24 months.</p>
<h3>Can I still use indexation?</h3>
<p>Yes, if you are a resident individual or HUF and the flat was acquired before 23 July 2024: you pay the lower of 12.5% without indexation and 20% with it.</p>
<h3>Do I pay capital gains tax if I buy another flat with the money?</h3>
<p>Not on the part you reinvest under Section 54, within the time limits and the ₹10 crore cap.</p>
<h3>Is there tax if I sell at a loss?</h3>
<p>No tax. You can carry the loss forward for up to 8 years, as long as you file your return on time. A long-term loss can only be set off against long-term gains; a short-term loss can be set off against either.</p>

<blockquote>This guide is general information about income tax as we understand it in October 2026, not tax advice. From April 2026 the Income-tax Act, 2025 replaced the 1961 Act and many section numbers changed; we use the familiar old numbers here. Rates and limits change in Budgets, so ask a chartered accountant before you sell.</blockquote>
`,
  };
}

// ---- photos ---------------------------------------------------------------------

function noidaArticle(h) {
  const UP = 'UP RERA no.';
  return {
    slug: 'new-projects-in-noida-greater-noida-yamuna-expressway',
    title: 'New Projects in Noida (2026): Noida, Greater Noida West, Greater Noida & Yamuna Expressway',
    seo_title: 'New Projects in Noida & Greater Noida 2026: UP RERA List',
    seo_description:
      '50+ new residential projects in Noida, Greater Noida West, Greater Noida and the Yamuna Expressway (YEIDA) by Godrej, Sobha, Eldeco, Gaurs and more — with possession dates and UP RERA numbers.',
    excerpt:
      'Every Noida-region project on our map, area by area: the projects due first, large 4 and 5 BHK homes, Godrej, Sobha, Eldeco and Gaurs launches, and the Yamuna Expressway sectors — with UP RERA numbers.',
    tags: ['Noida', 'Greater Noida', 'Yamuna Expressway', 'New Projects', 'UP RERA'],
    cover: {
      theme: 'sky',
      kicker: 'City guide',
      lines: ['New Projects in', 'Noida & Greater Noida', '2026 Buyer’s Guide'],
      stats: [['50+', 'projects tracked'], ['Dec 2026', 'earliest possession'], ['UP RERA', 'numbers listed']],
      tagline: 'Delhi NCR’s live real-estate map',
    },
    content: `
<p>Looking for <strong>new projects in Noida</strong>? The Noida region now has some of the most active housing launches in Delhi NCR, from large towers in Greater Noida West to new townships along the Yamuna Expressway. On the <a href="/cities/delhi">Mappingg map of Delhi NCR</a> we track more than 50 projects in Noida, Greater Noida and the Yamuna Expressway area, and every one of them in this guide shows its Uttar Pradesh RERA (UP RERA) registration number. This guide sorts them by area, possession date and home size so you can shortlist faster.</p>

<h2>How the Noida region is divided</h2>
<p>Three development authorities plan the region, and the authority matters: it decides the sector names, the approvals and who gives the final completion certificate.</p>
<ul>
  <li><strong>Noida</strong> (Noida Authority): numbered sectors such as Sector 75, 105, 128 and 150, including the sectors along the Noida–Greater Noida Expressway.</li>
  <li><strong>Greater Noida and Greater Noida West</strong> (Greater Noida Authority): Greek-letter sectors such as Pi, Mu, Sigma, Zeta and Omicron, plus Greater Noida West (also called Noida Extension) and the Tech Zones.</li>
  <li><strong>Yamuna Expressway</strong> (YEIDA): sectors such as 22A, 22D and 25 along the expressway towards Jewar, where the Noida International Airport is being built.</li>
</ul>

<h2>Projects due first: possession by 2027</h2>
<p>Most new launches in the Noida region are due between 2028 and 2031. These projects on our map have the earliest possession dates declared to UP RERA:</p>
${h.table([623, 516, 872, 617, 75, 570, 611], 'Noida-region projects due by 2027', UP)}
<p>${h.link(611)} is a Central Government Employees Welfare Housing Organisation (CGEWHO) scheme, which is normally open only to eligible central government employees. Check eligibility before you plan around it.</p>

<h2>Large homes: 4 BHK, 5 BHK and penthouses</h2>
<p>If you want a bigger home, ${h.link(617)} on the Noida Expressway (Sector 128) offers 4 and 5+ BHK homes, ${h.link(515)} in Sector 105 has 4 BHK, 5+ BHK and penthouses, and ${h.link(529)} in Sector 151 also offers penthouses. In Greater Noida, ${h.link(578)} by Gaurs has 4 and 5+ BHK homes, while ${h.link(590)} in Sector 94 and ${h.link(583)} in Dadri focus on 4 BHK homes.</p>
${h.table([617, 515, 529, 578, 590, 583], 'Noida-region projects with 4 BHK homes and larger', UP)}

<h2>Projects by the big developers</h2>
<p>Godrej Properties has five projects on our map here: ${h.link(581)} in Sector 146, ${h.link(615)} in Greater Noida Sector 12, ${h.link(580)} in Sigma III, ${h.link(616)} in Jhatta and the commercial ${h.link(579)} in Sector 44. Sobha has ${h.link(530)} in Sector 36 and ${h.link(531)} in Greater Noida. Eldeco has ${h.link(573)} in Omicron 1A, ${h.link(574)} and ${h.link(613)} on the Yamuna Expressway, and ${h.link(623)}. Gaurs has ${h.link(578)}, ${h.link(614)} and ${h.link(577)}. Also on the map are ${h.link(621)} by Larsen &amp; Toubro, ${h.link(575)} by Experion and ${h.link(75)} by Prateek.</p>
${h.table([581, 615, 580, 616, 530, 531, 573, 621, 575], 'Noida-region projects by large developers', UP)}

<h2>Area by area</h2>
<h3>Noida and the Noida–Greater Noida Expressway</h3>
<p>Along the expressway, look at ${h.link(617)} (Sector 128), ${h.link(581)} (Sector 146), ${h.link(566)} (Sector 150) and ${h.link(529)} (Sector 151). Elsewhere in Noida, the map shows ${h.link(515)} in Sector 105, ${h.link(590)} in Sector 94, ${h.link(788)} in Sector 75, ${h.link(575)} in Sector 45 and ${h.link(530)} in Sector 36.</p>
<h3>Greater Noida West (Noida Extension)</h3>
<p>${h.link(571)} and ${h.link(615)} are in Sector 12, ${h.link(532)} in Sector 1 and ${h.link(872)} in Tech Zone IV (due December 2026). ${h.link(589)} and ${h.link(619)} are also nearby.</p>
<h3>Greater Noida</h3>
<p>The Greek-letter sectors have ${h.link(858)} in Sector Pi, ${h.link(785)} in Sector Mu, ${h.link(580)} in Sigma III, ${h.link(520)} in Zeta I, ${h.link(521)} in Eta 2, ${h.link(573)} in Omicron 1A and ${h.link(612)} in Chi 5. Also here are ${h.link(567)} in Sector 2, ${h.link(578)} in Sector 20, ${h.link(865)} in Techzone 7, ${h.link(586)}, ${h.link(610)}, ${h.link(531)} and ${h.link(611)}. Around Momnathal, ${h.link(623)} and ${h.link(75)} are among the earliest projects due on our map.</p>
<h3>Yamuna Expressway (YEIDA)</h3>
<p>Sector 22D has the most launches: ${h.link(574)}, ${h.link(613)}, ${h.link(614)}, ${h.link(577)}, ${h.link(568)} and ${h.link(522)}. In Sector 22A, ${h.link(585)} and ${h.link(542)} also offer 1 BHK and studio homes. ${h.link(618)} is in Sector 25 (Jaypee Greens Sports City), and ${h.link(519)} is in the YEIDA area too. Most of these are due between 2028 and 2031.</p>
<h3>Dadri and Wave City</h3>
<p>Towards Dadri, the map shows ${h.link(570)} (due September 2027), ${h.link(516)} (December 2026), ${h.link(583)}, ${h.link(569)}, ${h.link(572)} and ${h.link(582)}. ${h.link(540)} is in Wave City, off NH-24.</p>

<h2>How to check a UP RERA number</h2>
<ol>
  <li>Find the registration number on the developer’s brochure, website or ads. In Uttar Pradesh it starts with <code>UPRERAPRJ</code>, and newer numbers end with the month and year of registration, for example <code>UPRERAPRJ123456/03/2025</code>.</li>
  <li>Search for it on the official UP RERA website, <strong>up-rera.in</strong>, under registered projects.</li>
  <li>Check that the promoter’s name, project name, plot and phase match what you are being sold. In Noida, the promoter registered with RERA is often a separate company from the brand on the hoarding, and large projects register each phase separately.</li>
  <li>Note the completion date the developer declared. That is the date you can hold them to, not the one in the sales pitch.</li>
</ol>
<p>The steps are much the same in every state. Our guide on <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a> explains in more detail what to look for in a RERA registration.</p>

<h2>Checklist before you book in Noida</h2>
<ol>
  <li><strong>Check the developer’s track record.</strong> Some older Noida and Greater Noida projects were delayed for years. Look at the developer’s past projects on UP RERA and visit one that is already handed over.</li>
  <li><strong>Ask about land dues to the authority.</strong> Registration of flats can be held up if the builder owes money to the Noida, Greater Noida or YEIDA authority. Ask whether the land dues are paid and get your lawyer to check.</li>
  <li><strong>Confirm the occupancy certificate timeline.</strong> In UP the authority issues the completion or occupancy certificate. Ask when the developer plans to apply for it. Our guide to the <a href="/blog/occupancy-certificate-oc-completion-certificate-pune">occupancy certificate</a> explains why it matters.</li>
  <li><strong>Compare carpet area</strong> and work out the price per sq ft on carpet area, not on super area. Our guide to <a href="/blog/carpet-area-vs-built-up-vs-super-built-up-area">carpet vs built-up vs super built-up area</a> shows how.</li>
  <li><strong>Check the commute.</strong> Open each project on the <a href="/map">live map</a> to see the expressways, metro lines and roads around it.</li>
</ol>

<h2>FAQs: New projects in Noida</h2>
<h3>Which Noida projects can I move into soonest?</h3>
<p>${h.link(623)}, ${h.link(516)}, ${h.link(872)} and ${h.link(617)} have declared possession in December 2026, the earliest among the projects in this guide.</p>
<h3>Where are most new projects in the Noida region?</h3>
<p>On our map, Greater Noida (including the Greek-letter sectors) and Sector 22D on the Yamuna Expressway have the most new launches.</p>
<h3>Why don’t these projects show prices?</h3>
<p>Most of these projects were added from their UP RERA registrations, which do not list selling prices. Ask the developer for a price sheet and compare it on carpet area.</p>
<h3>Where can I see all Noida projects on a map?</h3>
<p>Open the <a href="/cities/delhi">Delhi NCR page</a> for the full list, or the <a href="/map">interactive map</a>. Also looking at Gurugram? Read our guide to <a href="/blog/new-projects-in-gurugram">new projects in Gurugram</a>.</p>

<blockquote>Configurations and possession dates are as listed on Mappingg in November 2026 and may change. Always confirm with the developer and on the UP RERA website before you book.</blockquote>
`,
  };
}

function gurugramArticle(h) {
  const HR = 'HARERA no.';
  return {
    slug: 'new-projects-in-gurugram',
    title: 'New Projects in Gurugram (2026): Golf Course Extension, Dwarka Expressway & New Gurugram',
    seo_title: 'New Projects in Gurugram 2026: Prices & HARERA List',
    seo_description:
      'New residential projects and plotted colonies in Gurugram — Golf Course Extension Road, Dwarka Expressway and New Gurugram — by Godrej, Adani, Sobha and DLF, with prices from ₹2.03 Cr and HARERA numbers.',
    excerpt:
      'Every Gurugram project on our map: luxury apartments by Godrej, Adani and Sobha from ₹2.03 Cr, plotted colonies and independent floors, and the projects due first — with HARERA Gurugram numbers.',
    tags: ['Gurugram', 'Gurgaon', 'New Projects', 'Dwarka Expressway', 'HARERA'],
    cover: {
      theme: 'slate',
      kicker: 'City guide',
      lines: ['New Projects in', 'Gurugram', '2026 Buyer’s Guide'],
      stats: [['17', 'projects tracked'], ['₹2.03 Cr', 'homes from'], ['HARERA', 'numbers listed']],
      tagline: 'Delhi NCR’s live real-estate map',
    },
    content: `
<p>Looking for <strong>new projects in Gurugram</strong>? Gurugram (Gurgaon) has two very different kinds of new launch: high-rise luxury apartments by national developers, and plotted colonies where you buy land and build or buy an independent floor. On the <a href="/cities/delhi">Mappingg map of Delhi NCR</a> we track 17 Gurugram projects, each with its HARERA Gurugram registration number. This guide sorts them by budget, type and area.</p>

<h2>Where the new projects are</h2>
<ul>
  <li><strong>Golf Course Extension Road</strong> (Sectors 63, 63A and 68): premium apartments and independent floors.</li>
  <li><strong>Dwarka Expressway</strong> (Sectors 37D, 99A, 102, 104 and 106): the corridor towards Delhi’s Dwarka and the airport.</li>
  <li><strong>New Gurugram</strong> (Sectors 76 to 95): mostly plotted colonies and mid-rise projects off NH-48.</li>
  <li><strong>Other sectors:</strong> Sector 53 on Golf Course Road, Sector 80 and Sector 114.</li>
</ul>

<h2>Apartments with listed prices</h2>
<p>Five projects on our map have a starting price listed. ${h.link(393)} by Sobha in Sector 106 starts at ₹2.03 Cr for serviced residences. ${h.link(391)} by Adani Realty in Sectors 102 and 102A starts at ₹4.25 Cr for 3 and 4 BHK homes. On Golf Course Extension Road, ${h.link(394)} by Sobha starts at ₹5.86 Cr and ${h.link(390)} by Adani at ₹6.09 Cr for 4 BHK independent floors. ${h.link(388)} by Godrej Properties in Sector 53 starts at ₹9.84 Cr.</p>
${h.table([393, 391, 394, 390, 388], 'Gurugram projects with listed starting prices', HR)}
<p>Also on the map, without a listed price yet: ${h.link(392)} by Godrej Properties in Sector 63A (3, 4 and 5 BHK, due March 2031) and ${h.link(389)} by Eldeco in Sector 80 (3 BHK). Ask the developers for a price sheet.</p>

<h2>Plotted colonies and independent floors</h2>
<p>Most of the Gurugram projects on our map are plotted developments. Some of them are due soon:</p>
${h.table([591, 595, 562, 594, 546, 555, 543, 592, 593, 776], 'Plotted projects in Gurugram', HR)}
<p>${h.link(776)} is DLF’s plotted project in Sector 84. GLS Infraprojects has two: ${h.link(546)} in Sector 95 and ${h.link(555)} in Sector 92. ${h.link(593)} in Sector 104 sells independent floors on its plots.</p>
<p>Before you buy a plot, ask which licence the colony was approved under, whether the plot is for residential use, how many floors you may build and when the developer expects the completion certificate. Your lawyer should check the title and the licence with the Department of Town &amp; Country Planning, Haryana.</p>

<h2>Projects due first</h2>
<p>${h.link(591)} in Sector 37D and ${h.link(595)} in Sector 78 have declared completion in January 2027, ${h.link(562)} in Sector 76 in June 2027 and ${h.link(594)} in Sector 99A in December 2027. Among the apartment projects, ${h.link(390)} is due in September 2030, and the luxury towers are due between 2031 and 2033.</p>

<h2>How to check a HARERA Gurugram number</h2>
<ol>
  <li>Find the registration number on the developer’s brochure or ads. Projects registered with HARERA Gurugram look like <code>GGM/1042/774/2026/14</code>. The second-last part is the year of registration.</li>
  <li>Search for it on the official Haryana RERA website, <strong>haryanarera.gov.in</strong>, under the Gurugram registered projects.</li>
  <li>Check that the promoter, project name, sector and phase match what you are being sold. The promoter on the registration can be a different company from the brand you see in the ads.</li>
  <li>Note the completion date the developer declared. That is the date you can hold them to.</li>
</ol>
<p>Our guide on <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a> explains in more detail what to look for in any RERA registration.</p>

<h2>Checklist before you book in Gurugram</h2>
<ol>
  <li><strong>Compare carpet area.</strong> Gurugram ads often quote super area. Work out the price per sq ft on carpet area. Our guide to <a href="/blog/carpet-area-vs-built-up-vs-super-built-up-area">carpet vs built-up vs super built-up area</a> explains the difference.</li>
  <li><strong>Ask about water, power backup and sewage.</strong> Some newer sectors still depend on tankers or private supply. Ask how the project will be served.</li>
  <li><strong>Check the road access.</strong> Open each project on the <a href="/map">live map</a> to see whether the sector roads to it are built.</li>
  <li><strong>Budget for the extra costs:</strong> stamp duty, registration and GST on under-construction homes. Our guide to <a href="/blog/gst-on-flats-under-construction-ready-to-move">GST on flats</a> explains when GST applies.</li>
</ol>

<h2>FAQs: New projects in Gurugram</h2>
<h3>What is the cheapest new apartment project in Gurugram on Mappingg?</h3>
<p>Among the projects with a listed price, ${h.link(393)} starts at ₹2.03 Cr and ${h.link(391)} at ₹4.25 Cr.</p>
<h3>Which Gurugram projects are due first?</h3>
<p>${h.link(591)} and ${h.link(595)} have declared completion in January 2027, the earliest among the projects in this guide.</p>
<h3>Where can I see all Gurugram projects on a map?</h3>
<p>Open the <a href="/cities/delhi">Delhi NCR page</a> for the full list, or the <a href="/map">interactive map</a>. Also looking at Noida? Read our guide to <a href="/blog/new-projects-in-noida-greater-noida-yamuna-expressway">new projects in Noida and Greater Noida</a>.</p>

<blockquote>Prices, configurations and possession dates are as listed on Mappingg in November 2026 and may change. Always confirm with the developer and on the Haryana RERA website before you book.</blockquote>
`,
  };
}

// ---- locality vs locality (computed from the live pins) --------------------------

// Some developers list sizes as "2 / 3 BED"; count those as BHK here.
const homeSizes = (p) => bhkSizes(String(p.configuration || '').replace(/\bbeds?\b/gi, 'BHK'));

/** Live numbers for one locality: its homes (residential, or mixed-use with BHK sizes), prices, sizes, possession years. */
// `untyped: true` also counts projects with no type set that list BHK sizes.
function localityStats(h, name, skip = [], { untyped = false } = {}) {
  const inLoc = h.all.filter((p) => localitiesOf(p.location)[0] === name && !PRICE_SKIP.has(Number(p.number)) && !skip.includes(Number(p.number)));
  const homes = inLoc
    .filter((p) => p.status !== 'sold')
    .filter((p) => /residential/i.test(p.type || '')
      || ((/mixed/i.test(p.type || '') || (untyped && !String(p.type || '').trim())) && homeSizes(p).length));
  const priced = homes
    .map((p) => ({ p, price: parsePriceLakh(p.price), bhk: homeSizes(p), area: parseAreaSqft(p.sqft) }))
    .filter((x) => x.price && x.bhk.length);
  const offering = (k) => homes.filter((p) => homeSizes(p).some((b) => (k === 4 ? b >= 4 : Math.floor(b) === k))).length;
  const startsAt = (k) => priced.filter((x) => smallest(x.bhk) === k).map((x) => x.price.min);
  const rates = priced.filter((x) => x.area && x.area.min > 0).map((x) => (x.price.min * 100000) / x.area.min).filter((r) => r >= 3000 && r <= 60000);
  const years = homes.map((p) => String(p.possession_timeline || '').match(/20\d\d/g)).filter(Boolean).map((m) => Math.max(...m.map(Number)));
  const devs = new Set(homes.map((p) => String(p.developer || '').trim().toLowerCase()).filter(Boolean));
  const offices = inLoc.filter((p) => /commercial/i.test(p.type || '')).length;
  const prices = priced.map((x) => x.price.min);
  return {
    name, homes, priced, offices, devs: devs.size, offering, startsAt,
    lo: prices.length ? Math.min(...prices) : 0,
    med: median(prices),
    rate: rates.length ? Math.round(median(rates) / 100) * 100 : 0,
    ready: homes.filter((p) => p.status === 'available').length,
    upcoming: homes.filter((p) => p.status === 'upcoming').length,
    yearLo: years.length ? Math.min(...years) : 0,
    yearHi: years.length ? Math.max(...years) : 0,
  };
}

/** Side-by-side table of two localities' live numbers. */
function versusTable(a, b, caption) {
  const from = (s, k) => { const xs = s.startsAt(k); return xs.length ? `${lakh(Math.min(...xs))} <small>(${xs.length})</small>` : '—'; };
  const rows = [
    ['Home projects on the map (not sold out)', (s) => s.homes.length],
    ['…that publish a starting price and BHK mix', (s) => `${s.priced.length} of ${s.homes.length}`],
    ['Projects offering 2 BHK', (s) => s.offering(2)],
    ['Projects offering 3 BHK', (s) => s.offering(3)],
    ['Projects offering 4 BHK or larger', (s) => s.offering(4)],
    ['Lowest starting price', (s) => (s.lo ? lakh(s.lo) : '—')],
    ['Median starting price', (s) => (s.med ? lakh(s.med) : '—')],
    ['Lowest price, projects starting at 2 BHK*', (s) => from(s, 2)],
    ['Lowest price, projects starting at 3 BHK*', (s) => from(s, 3)],
    ['Approx. ₹ / sq ft (median)**', (s) => (s.rate ? `≈ ₹${s.rate.toLocaleString('en-IN')}` : '—')],
    ['Ready to move / upcoming', (s) => `${s.ready} / ${s.upcoming}`],
    ['Declared possession years', (s) => (s.yearLo ? (s.yearHi > s.yearLo ? `${s.yearLo} – ${s.yearHi}` : `${s.yearLo}`) : '—')],
    ['Developers building homes', (s) => s.devs],
    ['Office / commercial projects on the map', (s) => s.offices],
  ].filter(([label]) => !label.startsWith('Office') || a.offices + b.offices > 0);
  return `<div class="table-scroll"><table><caption>${esc(caption)}</caption>` +
    `<thead><tr><th></th><th>${esc(a.name)}</th><th>${esc(b.name)}</th></tr></thead><tbody>` +
    rows.map(([label, f]) => `<tr><td>${label}</td><td>${f(a)}</td><td>${f(b)}</td></tr>`).join('') +
    `</tbody></table></div>` +
    `<p><small>* Grouped by each project’s smallest home, since a listed starting price is usually the price of the smallest unit; the number of such projects is in brackets. ** Each project’s starting price divided by its smallest listed area, then the median, only where both are published. Figures are computed from the projects on Mappingg when this guide was updated.</small></p>`;
}

const cheaper = (a, b, f) => (f(a) && f(b) ? (f(a) < f(b) ? a.name : f(b) < f(a) ? b.name : '') : '');

function kharadiVsMundhwaArticle(h) {
  const k = localityStats(h, 'Kharadi');
  const m = localityStats(h, 'Mundhwa');
  const lowerMedian = cheaper(k, m, (s) => s.med);
  const lowerRate = cheaper(k, m, (s) => s.rate);

  return {
    slug: 'kharadi-vs-mundhwa-pune',
    title: 'Kharadi vs Mundhwa (2026): Which East Pune Locality Should You Buy In?',
    seo_title: 'Kharadi vs Mundhwa: Prices, BHK & Projects Compared',
    seo_description:
      `Kharadi vs Mundhwa compared from live data: ${k.homes.length} vs ${m.homes.length} home projects, starting prices, 2 & 3 BHK options, ₹/sq ft, possession years and who each locality suits best.`,
    excerpt:
      'Kharadi and Mundhwa sit next to each other in East Pune, but they are different markets. We compared every home project on our map in both, on price, BHK mix, possession and developers, to help you decide where to look first.',
    tags: ['Kharadi', 'Mundhwa', 'Pune', 'Locality Comparison', 'East Pune'],
    cover: {
      theme: 'midnight',
      kicker: 'Locality comparison',
      lines: ['Kharadi', 'vs Mundhwa', 'Which to Buy In?'],
      stats: [[`${k.homes.length} vs ${m.homes.length}`, 'home projects'], [`${lakh(k.med)} / ${lakh(m.med)}`, 'median start'], ['East Pune', 'side by side']],
    },
    content: `
<p><strong>Kharadi or Mundhwa?</strong> It is one of the most common questions from buyers looking in East Pune. The two localities are next to each other, share the same IT and business corridor, and many buyers shortlist projects in both. But they are different markets: Kharadi is built around its large office parks, while Mundhwa has grown into one of Pune’s busiest new-launch areas, with many premium 3 and 4 BHK projects.</p>
<p>Rather than give an opinion, we compared every home project we track in both localities on the <a href="/map">Mappingg live map</a>: ${k.homes.length} in ${h.loc('Kharadi')} and ${m.homes.length} in ${h.loc('Mundhwa')}. The numbers below are worked out from those projects’ listed details.</p>

<h2>Kharadi vs Mundhwa at a glance</h2>
${versusTable(k, m, 'Kharadi vs Mundhwa: new home projects on Mappingg')}
<p>${lowerMedian ? `On median starting price, <strong>${lowerMedian}</strong> is the cheaper of the two today` : 'Median starting prices are close in the two localities'}${lowerRate ? `, and on the rough price per sq ft, <strong>${lowerRate}</strong> comes out lower` : ''}. ${m.homes.length > k.homes.length ? 'Mundhwa has far more choice simply because it has more projects, especially in the 3 BHK and above range.' : 'Kharadi has as many or more home projects to choose from.'} Both are job hubs: Kharadi has EON IT Park and the World Trade Center, and Mundhwa has ${m.offices} office and commercial projects on our map against Kharadi’s ${k.offices}.</p>

<h2>Budget 2 BHK homes: around ₹1 Cr – ₹1.3 Cr</h2>
<p>Both localities have a handful of projects whose smallest home is a 2 BHK. These are the most affordable ways into either market. In Kharadi:</p>
${h.table([265, 272, 135, 21, 208], 'Kharadi: projects with 2 BHK homes')}
<p>And in Mundhwa:</p>
${h.table([19, 13, 25, 207], 'Mundhwa: projects with 2 BHK homes')}
<p>Also see <a href="/cities/pune/2-bhk-flats">all 2 BHK flats in Pune</a> and our guide to <a href="/blog/2-bhk-flats-in-pune">2 BHK flats in Pune</a>.</p>

<h2>3 BHK family homes: ₹1.5 Cr – ₹2.3 Cr</h2>
<p>This is where Mundhwa’s numbers stand out: most of its new projects are 3 and 4 BHK, from developers such as Godrej Properties, Kumar, Goel Ganga, Jhamtani and Kanchan. Kharadi’s 3 BHK-led projects are fewer but include larger campuses by Majestique, Duville, SSPL and Lodha.</p>
${h.gallery([92, 87, 184, 4, 18, 29])}
${h.table([184, 92, 226, 87], 'Kharadi: 3 BHK-led projects')}
${h.table([18, 29, 4, 12, 11, 17, 50, 35, 20], 'Mundhwa: 3 BHK-led projects')}

<h2>Premium and luxury homes</h2>
<p>At the top end, Kharadi has large-format residences such as ${h.link(81)} and ${h.link(98)}, and villas at ${h.link(84)}. Mundhwa has more luxury choice, from ${h.link(37)} and ${h.link(15)} to villa communities such as ${h.link(22)} and ${h.link(31)}. See our <a href="/blog/luxury-flats-villas-in-pune">luxury flats and villas in Pune</a> guide for more.</p>
${h.table([81, 98, 37, 15, 6, 2, 22], 'Premium projects in Kharadi and Mundhwa')}

<h2>Want to move in now?</h2>
<p>Most projects in both localities are under construction. On our map, ${m.ready ? `Mundhwa has ${m.ready} ready-to-move project${m.ready > 1 ? 's' : ''}, including ${h.link(54)} and ${h.link(36)}` : 'Mundhwa has no ready-to-move projects listed right now'}${k.ready ? `, and Kharadi has ${k.ready}` : ''}. If you need a home within a year, also look at resale flats; our <a href="/blog/buying-resale-flat-checklist-pune">resale flat checklist</a> covers what to check. <a href="/blog/ready-to-move-vs-under-construction-flats-pune">Ready-to-move vs under-construction</a> compares the costs.</p>

<h2>Which one suits you?</h2>
<div class="table-scroll"><table>
<caption>Kharadi or Mundhwa: a quick guide</caption>
<thead><tr><th>If you…</th><th>Look first in</th></tr></thead>
<tbody>
<tr><td>Work at EON IT Park, the World Trade Center or another Kharadi office</td><td>Kharadi</td></tr>
<tr><td>Want the widest choice of new 3 and 4 BHK projects</td><td>Mundhwa</td></tr>
<tr><td>Want a 2 BHK close to ₹1 Cr</td><td>Both: compare the 2 BHK tables above</td></tr>
<tr><td>Commute to Koregaon Park, Kalyani Nagar, Magarpatta or Hadapsar</td><td>Mundhwa</td></tr>
<tr><td>Commute to Viman Nagar, the airport or Nagar Road</td><td>Kharadi</td></tr>
<tr><td>Are buying to rent out to IT tenants</td><td>Kharadi, for its office base; check rents for the exact building</td></tr>
</tbody></table></div>
<p>These are starting points, not rules: traffic on the roads linking the two can make a short distance a long drive at peak hours. Drive the route at the time you would commute before you decide.</p>

<h2>Checks that apply in both</h2>
<ol>
  <li><strong>Verify the MahaRERA registration</strong> and the declared completion date. See <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
  <li><strong>Compare on carpet area</strong>, not the brochure’s headline size. Our <a href="/blog/carpet-area-vs-built-up-vs-super-built-up-area">carpet vs built-up area guide</a> explains why.</li>
  <li><strong>Add the extra costs:</strong> <a href="/blog/stamp-duty-registration-charges-pune">stamp duty and registration</a>, <a href="/blog/gst-on-flats-under-construction-ready-to-move">GST</a>, parking and maintenance deposits.</li>
  <li><strong>Visit at peak hours</strong> and use our <a href="/blog/site-visit-checklist-before-buying-flat-pune">site visit checklist</a>.</li>
</ol>

<h2>FAQs: Kharadi vs Mundhwa</h2>
<h3>Is Kharadi or Mundhwa cheaper?</h3>
<p>Among projects on our map, the median starting price is ${lakh(k.med)} in Kharadi and ${lakh(m.med)} in Mundhwa, and the lowest starting prices are ${lakh(k.lo)} and ${lakh(m.lo)}. The final price depends on the exact flat, so compare cost sheets for the same size.</p>
<h3>Which has more new projects?</h3>
<p>Mundhwa: ${m.homes.length} home projects on our map against ${k.homes.length} in Kharadi.</p>
<h3>Can I see both on one map?</h3>
<p>Yes. Open the <a href="/map">live map</a> and zoom into East Pune, or browse the ${h.loc('Kharadi', 'Kharadi')} and ${h.loc('Mundhwa', 'Mundhwa')} pages. For more detail on each, read our guides to <a href="/blog/new-projects-in-kharadi-pune">new projects in Kharadi</a> and <a href="/blog/new-projects-in-mundhwa-pune">new projects in Mundhwa</a>, or compare all localities in <a href="/blog/flat-prices-in-pune-by-locality-and-bhk">flat prices in Pune by locality</a>.</p>

<blockquote>All figures are computed from the projects listed on Mappingg when this guide was updated (November 2026): developers’ listed starting prices, configurations and declared possession dates. They change often and are not an offer. Confirm the price, carpet area and dates with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function hinjewadiVsWakadArticle(h) {
  const hj = localityStats(h, 'Hinjewadi');
  const w = localityStats(h, 'Wakad');
  const lowerMedian = cheaper(hj, w, (s) => s.med);
  const lowerRate = cheaper(hj, w, (s) => s.rate);

  return {
    slug: 'hinjewadi-vs-wakad-pune',
    title: 'Hinjewadi vs Wakad (2026): Flat Prices, BHK Options & Which to Choose',
    seo_title: 'Hinjewadi vs Wakad: Flat Prices & Projects Compared',
    seo_description:
      `Hinjewadi vs Wakad compared from live data: ${hj.homes.length} vs ${w.homes.length} home projects, starting prices from ${lakh(hj.lo)} and ${lakh(w.lo)}, 2 & 3 BHK options, ₹/sq ft and possession years.`,
    excerpt:
      'Hinjewadi has the IT park, Wakad has the established neighbourhood next door. We compared every home project on our map in both, on price, home sizes, possession and developers, to help you choose.',
    tags: ['Hinjewadi', 'Wakad', 'Pune', 'Locality Comparison', 'West Pune'],
    cover: {
      theme: 'forest',
      kicker: 'Locality comparison',
      lines: ['Hinjewadi', 'vs Wakad', 'Which to Buy In?'],
      stats: [[`${hj.homes.length} vs ${w.homes.length}`, 'home projects'], [`${lakh(hj.lo)} / ${lakh(w.lo)}`, 'lowest start'], ['West Pune', 'side by side']],
    },
    content: `
<p><strong>Hinjewadi or Wakad?</strong> If you work in the Rajiv Gandhi Infotech Park, these are usually the first two names on your list. Hinjewadi is home to the IT park itself and to large new townships around it. Wakad, just to the east across the Mumbai–Bengaluru highway, is a more settled residential area with schools, hospitals and shopping already in place, and is part of the Pimpri-Chinchwad Municipal Corporation.</p>
<p>To compare them fairly, we took every home project we track in both on the <a href="/map">Mappingg live map</a>: ${hj.homes.length} in ${h.loc('Hinjewadi')} and ${w.homes.length} in ${h.loc('Wakad')}. All the figures below are worked out from those projects’ listed details.</p>

<h2>Hinjewadi vs Wakad at a glance</h2>
${versusTable(hj, w, 'Hinjewadi vs Wakad: new home projects on Mappingg')}
<p>${lowerMedian ? `On median starting price, <strong>${lowerMedian}</strong> is the cheaper of the two today` : 'Median starting prices are close in the two localities'}${lowerRate ? `, and on the rough price per sq ft, <strong>${lowerRate}</strong> comes out lower` : ''}. Hinjewadi has more new projects, many of them inside large townships; Wakad has fewer, smaller launches because the area is largely built up.</p>

<h2>New projects in Hinjewadi</h2>
<p>Hinjewadi’s new homes are mostly 2 and 3 BHK, many of them in townships by Krisala-Hiranandani, Lodha and Kohinoor. Several start below ₹1 Cr, which is rare this close to a major IT hub.</p>
${h.gallery([204, 203, 182, 166, 205, 206])}
${h.table([204, 206, 203, 269, 268, 182, 263, 166, 205, 261], 'New home projects in Hinjewadi')}

<h2>New projects in Wakad</h2>
<p>Wakad has fewer launches, but they are in an area where daily needs are already met. Prices start a little higher for the same size, and include larger 3 BHK homes.</p>
${h.table([270, 271, 246, 117, 280, 320], 'New home projects in Wakad')}
<p>Also see <a href="/cities/pune/2-bhk-flats">all 2 BHK flats in Pune</a>, <a href="/cities/pune/3-bhk-flats">3 BHK flats in Pune</a> and the nearby <a href="/blog/new-projects-in-hinjewadi-baner-balewadi-pune">Hinjewadi, Baner and Balewadi guide</a>.</p>

<h2>Which one suits you?</h2>
<div class="table-scroll"><table>
<caption>Hinjewadi or Wakad: a quick guide</caption>
<thead><tr><th>If you…</th><th>Look first in</th></tr></thead>
<tbody>
<tr><td>Work inside the IT park (Phase 1, 2 or 3) and want the shortest commute</td><td>Hinjewadi, near your phase</td></tr>
<tr><td>Want the lowest entry price for a new 2 BHK</td><td>${cheaper(hj, w, (s) => (s.startsAt(2).length ? Math.min(...s.startsAt(2)) : 0)) || 'Either: compare the tables above'}</td></tr>
<tr><td>Want schools, hospitals and shopping already running</td><td>Wakad</td></tr>
<tr><td>Commute towards Baner, Aundh, Pimpri-Chinchwad or the Mumbai highway</td><td>Wakad</td></tr>
<tr><td>Are happy to wait for a township to fill in around you</td><td>Hinjewadi</td></tr>
</tbody></table></div>
<p>The roads into the IT park are among the most congested in Pune at peak hours, so a project a few kilometres away can take far longer than the map suggests. Drive the route at your commute time before you decide. Pune Metro Line 3 (Hinjewadi–Shivajinagar) is being built by PMRDA; check its current status on the PMRDA website rather than relying on a brochure’s promise.</p>

<h2>Checks that apply in both</h2>
<ol>
  <li><strong>Verify the MahaRERA registration</strong> and declared completion date. Some township phases have their own registration numbers, so check the one for your tower. See <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
  <li><strong>Ask about water supply.</strong> Newer areas sometimes rely partly on tankers; ask how the project is served today and after possession.</li>
  <li><strong>Compare on carpet area</strong> and add <a href="/blog/stamp-duty-registration-charges-pune">stamp duty</a>, <a href="/blog/gst-on-flats-under-construction-ready-to-move">GST</a> and parking to the price.</li>
  <li><strong>Check the payment plan.</strong> Our <a href="/blog/payment-plans-construction-linked-subvention-flats-pune">payment plans guide</a> explains construction-linked and subvention schemes.</li>
</ol>

<h2>FAQs: Hinjewadi vs Wakad</h2>
<h3>Is Hinjewadi or Wakad cheaper?</h3>
<p>Among projects on our map, the lowest starting price is ${lakh(hj.lo)} in Hinjewadi and ${lakh(w.lo)} in Wakad, and the median starting prices are ${lakh(hj.med)} and ${lakh(w.med)}. Compare cost sheets for the same size before you decide.</p>
<h3>Which has more new projects?</h3>
<p>Hinjewadi: ${hj.homes.length} home projects on our map against ${w.homes.length} in Wakad.</p>
<h3>Is Wakad in PCMC?</h3>
<p>Yes, Wakad is within the Pimpri-Chinchwad Municipal Corporation. Hinjewadi’s IT park is a MIDC area, and much of the housing around it falls under the Pune Metropolitan Region Development Authority (PMRDA). Ask the developer which authority approved the plans and collects property tax for your project.</p>
<h3>Where can I see them on a map?</h3>
<p>Open the <a href="/map">live map</a> and zoom into West Pune, or browse the ${h.loc('Hinjewadi', 'Hinjewadi')} and ${h.loc('Wakad', 'Wakad')} pages. To compare more localities, see <a href="/blog/flat-prices-in-pune-by-locality-and-bhk">flat prices in Pune by locality</a>.</p>

<blockquote>All figures are computed from the projects listed on Mappingg when this guide was updated (November 2026): developers’ listed starting prices, configurations and declared possession dates. They change often and are not an offer. Confirm the price, carpet area and dates with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function banerVsBalewadiArticle(h) {
  // #293 Rohan Leher II declares a December 2019 possession date, so it would skew
  // the possession-year row; it is shown in the tables but left out of the numbers.
  const b = localityStats(h, 'Baner', [293]);
  const bw = localityStats(h, 'Balewadi');
  const lowerMedian = cheaper(b, bw, (s) => s.med);
  const lowerRate = cheaper(b, bw, (s) => s.rate);

  return {
    slug: 'baner-vs-balewadi-pune',
    title: 'Baner vs Balewadi (2026): Flat Prices, BHK Options & Which to Choose',
    seo_title: 'Baner vs Balewadi: Flat Prices & Projects Compared',
    seo_description:
      `Baner vs Balewadi compared from live data: ${b.homes.length} vs ${bw.homes.length} home projects, starting prices, 2, 3 & 4 BHK options, ₹/sq ft, possession years and who each area suits.`,
    excerpt:
      'Baner and Balewadi share a border, a high street and a buyer profile, but their new projects are not the same. We compared every home project on our map in both, on price, home sizes, possession and developers.',
    tags: ['Baner', 'Balewadi', 'Pune', 'Locality Comparison', 'West Pune'],
    cover: {
      theme: 'dusk',
      kicker: 'Locality comparison',
      lines: ['Baner', 'vs Balewadi', 'Which to Buy In?'],
      stats: [[`${b.homes.length} vs ${bw.homes.length}`, 'home projects'], [`${lakh(b.med)} / ${lakh(bw.med)}`, 'median start'], ['West Pune', 'side by side']],
    },
    content: `
<p><strong>Baner or Balewadi?</strong> The two are next-door neighbours in West Pune, so close that many buyers treat them as one area. Both sit between Aundh and the Mumbai–Bengaluru highway, both are within the Pune Municipal Corporation, and both are a short drive from the Hinjewadi IT park. Baner is the older, busier of the two, built along Baner Road with Baner Hill behind it. Balewadi grew up around the Shree Shiv Chhatrapati Sports Complex and is now known for Balewadi High Street’s restaurants and offices.</p>
<p>To compare them fairly, we took every home project we track in both on the <a href="/map">Mappingg live map</a>: ${b.homes.length} in ${h.loc('Baner')} and ${bw.homes.length} in ${h.loc('Balewadi')}. The figures below are worked out from those projects’ listed details.</p>

<h2>Baner vs Balewadi at a glance</h2>
${versusTable(b, bw, 'Baner vs Balewadi: new home projects on Mappingg')}
<p>${lowerMedian ? `On median starting price, <strong>${lowerMedian}</strong> is the cheaper of the two today` : 'Median starting prices are close in the two localities'}${lowerRate ? `, and on the rough price per sq ft, <strong>${lowerRate}</strong> comes out lower` : ''}. Both are small markets for new homes because most of the land is already built on, so each new launch matters. Balewadi has more projects on our map right now, from compact 1 RK units to 4.5 BHK homes; Baner’s new projects are mostly 2 and 3 BHK, with one large 4 BHK project at the top.</p>

<h2>New projects in Baner</h2>
<p>${h.link(201)} and ${h.link(464)} are the entry points, with 2 and 3 BHK homes starting a little above ₹1 Cr. ${h.link(215)} is a premium project of 4 and 4.5 BHK homes over 2,000 sq ft. ${h.link(293)} is an older Rohan project whose declared completion date has passed, so ask the developer which towers still have homes and when they will be handed over.</p>
${h.gallery([201, 215])}
${h.table([201, 464, 215, 293], 'New home projects in Baner')}

<h2>New projects in Balewadi</h2>
<p>Balewadi has the wider spread. ${h.link(327)} by Krisala offers compact 1 RK and 1 BHK units, which mostly suit investors or single professionals. For families, ${h.link(230)}, ${h.link(200)} and ${h.link(217)} offer 2 BHK homes from about ₹1 Cr to ₹1.5 Cr, with larger homes in the same projects. ${h.link(216)} is 3 and 4 BHK, and ${h.link(162)} by Kundan Spaces offers 4 and 4.5 BHK homes due in 2031.</p>
${h.gallery([200, 216, 217, 162])}
${h.table([327, 230, 200, 217, 216, 162], 'New home projects in Balewadi')}
<p>Also see <a href="/cities/pune/2-bhk-flats">all 2 BHK flats in Pune</a>, <a href="/cities/pune/3-bhk-flats">3 BHK flats in Pune</a> and our wider <a href="/blog/new-projects-in-hinjewadi-baner-balewadi-pune">Hinjewadi, Baner and Balewadi guide</a>.</p>

<h2>Which one suits you?</h2>
<div class="table-scroll"><table>
<caption>Baner or Balewadi: a quick guide</caption>
<thead><tr><th>If you…</th><th>Look first in</th></tr></thead>
<tbody>
<tr><td>Want the lowest entry price, or a small unit to rent out</td><td>Balewadi</td></tr>
<tr><td>Want a 2 or 3 BHK from about ₹1 Cr – ₹1.8 Cr</td><td>Both: compare the two tables above</td></tr>
<tr><td>Want a large 4 BHK</td><td>Both: Majestique Elements in Baner, or Kundan Arvaana and Majestique Twilight in Balewadi</td></tr>
<tr><td>Commute towards Aundh, University Road or Shivajinagar</td><td>Baner</td></tr>
<tr><td>Commute to Hinjewadi or use the Mumbai–Bengaluru highway daily</td><td>Balewadi, or Baner near the highway end</td></tr>
<tr><td>Want an established market with schools and hospitals close by</td><td>Baner</td></tr>
</tbody></table></div>
<p>Baner Road and the roads around Balewadi Phata are slow at peak hours, so drive your commute at the time you would actually travel. Pune Metro Line 3 (Hinjewadi–Shivajinagar), being built by PMRDA, is planned to serve this corridor; check its current status on the PMRDA website rather than relying on a brochure.</p>

<h2>Checks that apply in both</h2>
<ol>
  <li><strong>Verify the MahaRERA registration</strong> and the declared completion date for your tower. See <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
  <li><strong>Compare on carpet area.</strong> Our <a href="/blog/carpet-area-vs-built-up-vs-super-built-up-area">carpet vs built-up area guide</a> explains why brochure sizes can mislead.</li>
  <li><strong>Add the extra costs:</strong> <a href="/blog/stamp-duty-registration-charges-pune">stamp duty and registration</a>, <a href="/blog/gst-on-flats-under-construction-ready-to-move">GST</a>, parking and maintenance deposits.</li>
  <li><strong>For small investment units</strong>, ask what rent similar units nearby actually get, and what the maintenance charge will be. Our <a href="/blog/maintenance-charges-sinking-fund-society-handover-pune">maintenance charges guide</a> covers what to ask.</li>
</ol>

<h2>FAQs: Baner vs Balewadi</h2>
<h3>Is Baner or Balewadi cheaper?</h3>
<p>Among projects on our map, the lowest starting price is ${lakh(b.lo)} in Baner and ${lakh(bw.lo)} in Balewadi, and the median starting prices are ${lakh(b.med)} and ${lakh(bw.med)}. Balewadi’s lowest figure is for a compact 1 RK unit, so compare cost sheets for the same home size before you decide.</p>
<h3>Are Baner and Balewadi the same area?</h3>
<p>No. They are separate localities that share a border, and both fall under the Pune Municipal Corporation. Balewadi High Street is in Balewadi, close to the Baner side.</p>
<h3>Where can I see them on a map?</h3>
<p>Open the <a href="/map">live map</a> and zoom into West Pune, or browse the ${h.loc('Baner', 'Baner')} and ${h.loc('Balewadi', 'Balewadi')} pages. To compare more areas, see <a href="/blog/flat-prices-in-pune-by-locality-and-bhk">flat prices in Pune by locality</a> and <a href="/blog/hinjewadi-vs-wakad-pune">Hinjewadi vs Wakad</a>.</p>

<blockquote>All figures are computed from the projects listed on Mappingg when this guide was updated (November 2026): developers’ listed starting prices, configurations and declared possession dates. They change often and are not an offer. Confirm the price, carpet area and dates with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function kalyanVsDombivliArticle(h) {
  const k = localityStats(h, 'Kalyan');
  const d = localityStats(h, 'Dombivli');
  const lowerMedian = cheaper(k, d, (s) => s.med);
  const lowerRate = cheaper(k, d, (s) => s.rate);

  return {
    slug: 'kalyan-vs-dombivli',
    title: 'Kalyan vs Dombivli (2026): Flat Prices, 1 & 2 BHK Options and Which to Choose',
    seo_title: 'Kalyan vs Dombivli: Flat Prices & Projects Compared',
    seo_description:
      `Kalyan vs Dombivli compared from live data: ${k.homes.length} vs ${d.homes.length} home projects, starting prices from ${lakh(k.lo)} and ${lakh(d.lo)}, 1, 2 & 3 BHK options, ₹/sq ft and possession years.`,
    excerpt:
      'Kalyan and Dombivli are two of the most affordable places to buy a new flat within reach of Mumbai. We compared every home project on our map in both, on price, home sizes, possession and developers.',
    tags: ['Kalyan', 'Dombivli', 'Mumbai', 'Thane', 'Locality Comparison'],
    cover: {
      theme: 'sky',
      kicker: 'Locality comparison',
      lines: ['Kalyan', 'vs Dombivli', 'Which to Buy In?'],
      stats: [[`${k.homes.length} vs ${d.homes.length}`, 'home projects'], [`${lakh(k.lo)} / ${lakh(d.lo)}`, 'lowest start'], ['Central line', 'side by side']],
      tagline: 'Pune & Mumbai’s live real-estate map',
    },
    content: `
<p><strong>Kalyan or Dombivli?</strong> For many families who work in Mumbai or Thane, these two are where a 1 or 2 BHK becomes affordable. Both are on the Central Railway suburban line and both are run by the Kalyan-Dombivli Municipal Corporation (KDMC). Dombivli is a station closer to Mumbai and is known as a settled, largely residential town. Kalyan is the bigger rail junction, where the lines to Kasara and Karjat split, and has more large townships on its edges.</p>
<p>To compare them, we took every home project we track in both on the <a href="/cities/mumbai">Mappingg map of Mumbai</a>: ${k.homes.length} in ${h.loc('Kalyan')} and ${d.homes.length} in ${h.loc('Dombivli')}. The figures below are worked out from those projects’ listed details.</p>

<h2>Kalyan vs Dombivli at a glance</h2>
${versusTable(k, d, 'Kalyan vs Dombivli: new home projects on Mappingg')}
<p>${lowerMedian ? `On median starting price, <strong>${lowerMedian}</strong> is the cheaper of the two today` : 'Median starting prices are close in the two localities'}${lowerRate ? `, and on the rough price per sq ft, <strong>${lowerRate}</strong> comes out lower` : ''}. In both, most new projects start with a 1 BHK below ₹60 Lacs, which is rare this close to Mumbai. Kalyan has more projects and more large townships; Dombivli’s list is shorter but includes some of the lowest entry prices on our map.</p>

<h2>New projects in Kalyan</h2>
<p>Lodha is the biggest developer here, with ${h.link(123)} (1 and 2 BHK from about ₹42 Lacs), ${h.link(122)} and the 3 BHK ${h.link(121)}. ${h.link(120)} by Runwal is a large mixed-use township with homes from 1 to 4 BHK. Smaller developers’ projects such as ${h.link(154)}, ${h.link(223)}, ${h.link(124)} and ${h.link(222)} start between about ₹44 Lacs and ₹60 Lacs. ${h.link(697)} by Birla Estates has not published a price on our map yet.</p>
${h.gallery([123, 120, 154, 223, 124, 121])}
${h.table([123, 154, 223, 120, 124, 122, 222, 121, 697], 'New home projects in Kalyan')}
<p>For offices and clinics, ${h.link(125)} and ${h.link(932)} by Lodha are on our map.</p>

<h2>New projects in Dombivli</h2>
<p>${h.link(153)} has the lowest starting price on our map in either town, with 1 and 2 BHK homes from ₹35 Lacs, though its declared completion is December 2031. ${h.link(192)} lists 2 BHK homes as ready for possession. ${h.link(152)} by Rustomjee and ${h.link(155)} offer 1, 2 and 3 BHK homes due in 2028, and Lodha has ${h.link(180)} and ${h.link(930)} for larger 2 and 3 BHK homes.</p>
${h.gallery([153, 192, 152, 155, 180])}
${h.table([153, 192, 152, 155, 180, 930], 'New home projects in Dombivli')}
<p>Nearby, the ${h.loc('Palava', 'Palava')} township between the two towns is covered in our <a href="/blog/new-projects-in-kalyan-dombivli-palava-thane">Kalyan, Dombivli, Palava and Thane guide</a>.</p>

<h2>Which one suits you?</h2>
<div class="table-scroll"><table>
<caption>Kalyan or Dombivli: a quick guide</caption>
<thead><tr><th>If you…</th><th>Look first in</th></tr></thead>
<tbody>
<tr><td>Want the lowest possible entry price for a new 1 BHK</td><td>${cheaper(k, d, (s) => s.lo) || 'Either: compare the tables above'}</td></tr>
<tr><td>Want a flat you can move into soon</td><td>Dombivli (check Kohinoor Highland’s possession status), or the ready phases of Kalyan townships</td></tr>
<tr><td>Want a large township with its own amenities</td><td>Kalyan</td></tr>
<tr><td>Commute daily to Thane or Mumbai by local train</td><td>Dombivli is one stop closer; both have fast trains</td></tr>
<tr><td>Travel often towards Karjat, Kasara, Nashik or Pune</td><td>Kalyan, for the junction</td></tr>
<tr><td>Want a 3 BHK</td><td>Both: Lodha Opulis in Kalyan, or Rustomjee Urban Woods and Lodha Casa Belvedere in Dombivli</td></tr>
</tbody></table></div>
<p>Distance from the station matters more than the town name: a project 15 minutes by road from the station adds that to every commute. Mumbai Metro Line 5 (Thane–Bhiwandi–Kalyan) is being built by MMRDA; check its current status on the MMRDA website rather than relying on a brochure’s promise.</p>

<h2>Checks that apply in both</h2>
<ol>
  <li><strong>Verify the MahaRERA registration</strong> for your exact tower and phase. Large townships often have several registrations with different completion dates. See <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
  <li><strong>Compare on carpet area.</strong> At these budgets, a 1 BHK can be anywhere from about 320 to 520 sq ft. Our <a href="/blog/carpet-area-vs-built-up-vs-super-built-up-area">carpet vs built-up area guide</a> explains how to compare.</li>
  <li><strong>Ask about water supply</strong> and how the project is served by KDMC today and after possession.</li>
  <li><strong>Work out the full cost</strong>, including stamp duty, registration, <a href="/blog/gst-on-flats-under-construction-ready-to-move">GST</a> and parking, and check your <a href="/blog/home-loan-emi-eligibility-pune">home loan EMI and eligibility</a>.</li>
</ol>

<h2>FAQs: Kalyan vs Dombivli</h2>
<h3>Is Kalyan or Dombivli cheaper?</h3>
<p>Among projects on our map, the lowest starting price is ${lakh(k.lo)} in Kalyan and ${lakh(d.lo)} in Dombivli, and the median starting prices are ${lakh(k.med)} and ${lakh(d.med)}. Compare cost sheets for the same carpet area before you decide.</p>
<h3>Which has more new projects?</h3>
<p>${k.homes.length >= d.homes.length ? 'Kalyan' : 'Dombivli'}: ${k.homes.length} home projects on our map in Kalyan against ${d.homes.length} in Dombivli.</p>
<h3>Are Kalyan and Dombivli in the same municipal corporation?</h3>
<p>Yes. Both are part of the Kalyan-Dombivli Municipal Corporation in Thane district. Some projects just outside its limits, such as parts of the Kalyan–Shil Road belt, may be under a different planning authority, so ask the developer who approved the plans for your project.</p>
<h3>Where can I see them on a map?</h3>
<p>Open the <a href="/map">live map</a>, or browse the ${h.loc('Kalyan', 'Kalyan')} and ${h.loc('Dombivli', 'Dombivli')} pages. To compare across the region, see <a href="/blog/flats-in-mumbai-thane-navi-mumbai-by-bhk-and-budget">flats in Mumbai, Thane and Navi Mumbai by BHK and budget</a>.</p>

<blockquote>All figures are computed from the projects listed on Mappingg when this guide was updated (November 2026): developers’ listed starting prices, configurations and declared possession dates. They change often and are not an offer. Confirm the price, carpet area and dates with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function thaneVsKalyanArticle(h) {
  // #744 Mahindra Happinest Kalyan is in Bhiwandi, only tagged "Thane" by district.
  const t = localityStats(h, 'Thane', [744], { untyped: true });
  const k = localityStats(h, 'Kalyan');
  const lowerMedian = cheaper(t, k, (s) => s.med);
  const lowerRate = cheaper(t, k, (s) => s.rate);

  return {
    slug: 'thane-vs-kalyan',
    title: 'Thane vs Kalyan (2026): Flat Prices, BHK Options and Which to Choose',
    seo_title: 'Thane vs Kalyan: Flat Prices & Projects Compared',
    seo_description:
      `Thane vs Kalyan compared from live data: ${t.homes.length} vs ${k.homes.length} home projects, starting prices from ${lakh(t.lo)} and ${lakh(k.lo)}, 1, 2 & 3 BHK options, ₹/sq ft and possession years.`,
    excerpt:
      'Thane is closer to Mumbai and costs more; Kalyan is further out and far cheaper. We compared every home project on our map in both, on price, home sizes, possession and developers, to show what the difference buys you.',
    tags: ['Thane', 'Kalyan', 'Mumbai', 'Locality Comparison', 'MMR'],
    cover: {
      theme: 'emerald',
      kicker: 'Locality comparison',
      lines: ['Thane', 'vs Kalyan', 'Which to Buy In?'],
      stats: [[`${t.homes.length} vs ${k.homes.length}`, 'home projects'], [`${lakh(t.med)} / ${lakh(k.med)}`, 'median start'], ['Central line', 'side by side']],
      tagline: 'Pune & Mumbai’s live real-estate map',
    },
    content: `
<p><strong>Thane or Kalyan?</strong> For families who work in Mumbai, this is often the real choice: pay more to live closer in Thane, or buy a bigger home for less money further up the Central line in Kalyan. Thane is a city in its own right, run by the Thane Municipal Corporation, with its own offices, malls and lakes. Kalyan, run by the Kalyan-Dombivli Municipal Corporation (KDMC), is a major rail junction a few stations further out, where most new projects are large townships along the Kalyan–Shil Road belt.</p>
<p>To compare them, we took every home project we track in both on the <a href="/cities/mumbai">Mappingg map of Mumbai</a>: ${t.homes.length} in ${h.loc('Thane')} and ${k.homes.length} in ${h.loc('Kalyan')}. The figures below are worked out from those projects’ listed details.</p>

<h2>Thane vs Kalyan at a glance</h2>
${versusTable(t, k, 'Thane vs Kalyan: new home projects on Mappingg')}
<p>${lowerMedian ? `On median starting price, <strong>${lowerMedian}</strong> is clearly the cheaper of the two` : 'Median starting prices are close in the two localities'}${lowerRate ? `, and on the rough price per sq ft, <strong>${lowerRate}</strong> also comes out lower` : ''}. In Kalyan, most new projects start with a 1 BHK at around ₹42 Lacs to ₹60 Lacs. In Thane, most start with a 2 BHK at about ₹1.5 Cr, so the same budget buys very different homes.</p>

<h2>New projects in Thane</h2>
<p>Dosti is the biggest name on our Thane map, with several phases of ${h.link(706)}, ${h.link(711)} and ${h.link(704)}, plus ${h.link(712)}. The cheapest ways in are ${h.link(707)}, with compact 1 RK and 1 BHK homes from about ₹64 Lacs, and ${h.link(703)}, with 2 BHK homes from about ₹67 Lacs. ${h.link(756)} by Rustomjee and ${h.link(751)} offer 2 and 3 BHK homes from about ₹1.5 Cr to ₹1.6 Cr, and ${h.link(691)} goes up to 4 BHK. ${h.link(156)} is a premium 3 and 4 BHK project from ₹4.5 Cr.</p>
${h.gallery([707, 703, 756, 751, 691, 706], 'Thane')}
${h.table([707, 703, 756, 704, 711, 706, 751, 712, 691, 156], 'New home projects in Thane')}
<p>For offices, ${h.link(609)} and ${h.link(424)} are on our map.</p>

<h2>New projects in Kalyan</h2>
<p>Lodha is the biggest developer here, with ${h.link(123)} (1 and 2 BHK from about ₹42 Lacs), ${h.link(122)} and the 3 BHK ${h.link(121)}. ${h.link(120)} by Runwal is a large mixed-use township with homes from 1 to 4 BHK. ${h.link(154)}, ${h.link(223)}, ${h.link(124)} and ${h.link(222)} start between about ₹44 Lacs and ₹60 Lacs. ${h.link(697)} by Birla Estates lists a June 2025 completion date, so ask the developer for the current status.</p>
${h.gallery([123, 120, 154, 223, 124, 121], 'Thane')}
${h.table([123, 154, 223, 120, 124, 122, 222, 697, 121], 'New home projects in Kalyan')}
<p>Dombivli, one station closer to Mumbai, is just as affordable: see <a href="/blog/kalyan-vs-dombivli">Kalyan vs Dombivli</a>.</p>

<h2>What the same budget buys</h2>
<div class="table-scroll"><table>
<caption>Thane or Kalyan: what each budget gets you (new projects on Mappingg)</caption>
<thead><tr><th>Budget</th><th>Thane</th><th>Kalyan</th></tr></thead>
<tbody>
<tr><td>Under ₹60 Lacs</td><td>Nothing new on our map</td><td>1 BHK, and some 2 BHK, in several townships</td></tr>
<tr><td>₹60 Lacs – ₹1 Cr</td><td>A compact 1 RK / 1 BHK or 2 BHK</td><td>2 BHK and 2.5 BHK homes</td></tr>
<tr><td>₹1.5 Cr – ₹2 Cr</td><td>A 2 or 3 BHK in most projects</td><td>A 3 BHK, e.g. Lodha Opulis</td></tr>
<tr><td>Above ₹2 Cr</td><td>Larger 3 and 4 BHK homes</td><td>Few options</td></tr>
</tbody></table></div>

<h2>Which one suits you?</h2>
<div class="table-scroll"><table>
<caption>Thane or Kalyan: a quick guide</caption>
<thead><tr><th>If you…</th><th>Look first in</th></tr></thead>
<tbody>
<tr><td>Want the shortest commute to Mumbai, or work in Thane itself</td><td>Thane</td></tr>
<tr><td>Want the most space for under ₹1 Cr</td><td>Kalyan</td></tr>
<tr><td>Want an established city with malls, hospitals and schools all around</td><td>Thane</td></tr>
<tr><td>Want a large township with its own amenities</td><td>Kalyan</td></tr>
<tr><td>Travel often towards Nashik, Karjat or Pune</td><td>Kalyan, for the junction</td></tr>
<tr><td>Are buying a first home on a tight budget</td><td>Kalyan, or <a href="/blog/kalyan-vs-dombivli">Dombivli</a></td></tr>
</tbody></table></div>
<p>Distance from the station matters as much as the town: many Kalyan projects are on the Kalyan–Shil Road, a drive from the station, and Thane projects can be far from Thane station too. Mumbai Metro Line 4 (through Thane) and Line 5 (Thane–Bhiwandi–Kalyan) are being built by MMRDA; check their current status on the MMRDA website rather than relying on a brochure’s promise.</p>

<h2>Checks that apply in both</h2>
<ol>
  <li><strong>Verify the MahaRERA registration</strong> for your exact wing and phase. Large projects such as Dosti West County and Runwal Garden City have several registrations with different completion dates. See <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
  <li><strong>Compare on carpet area.</strong> A Thane 2 BHK and a Kalyan 2 BHK can differ by 150 sq ft or more. Our <a href="/blog/carpet-area-vs-built-up-vs-super-built-up-area">carpet vs built-up area guide</a> explains how to compare.</li>
  <li><strong>Work out the full cost</strong>, including stamp duty, registration, <a href="/blog/gst-on-flats-under-construction-ready-to-move">GST</a> and parking, and check your <a href="/blog/home-loan-emi-eligibility-pune">home loan EMI and eligibility</a>.</li>
  <li><strong>Visit at peak hours</strong> with our <a href="/blog/site-visit-checklist-before-buying-flat-pune">site visit checklist</a>.</li>
</ol>

<h2>FAQs: Thane vs Kalyan</h2>
<h3>Is Thane or Kalyan cheaper?</h3>
<p>Among projects on our map, the lowest starting price is ${lakh(t.lo)} in Thane and ${lakh(k.lo)} in Kalyan, and the median starting prices are ${lakh(t.med)} and ${lakh(k.med)}. Compare cost sheets for the same carpet area before you decide.</p>
<h3>Which has more new projects?</h3>
<p>${t.homes.length >= k.homes.length ? 'Thane' : 'Kalyan'}: ${t.homes.length} home projects on our map in Thane against ${k.homes.length} in Kalyan.</p>
<h3>Are Thane and Kalyan in the same municipal corporation?</h3>
<p>No. Thane city is run by the Thane Municipal Corporation, and Kalyan by the Kalyan-Dombivli Municipal Corporation. Both are in Thane district. Ask the developer which authority approved the plans for your project.</p>
<h3>Where can I see them on a map?</h3>
<p>Open the <a href="/map">live map</a>, or browse the ${h.loc('Thane', 'Thane')} and ${h.loc('Kalyan', 'Kalyan')} pages. To compare across the region, see <a href="/blog/flats-in-mumbai-thane-navi-mumbai-by-bhk-and-budget">flats in Mumbai, Thane and Navi Mumbai by BHK and budget</a>.</p>

<blockquote>All figures are computed from the projects listed on Mappingg when this guide was updated (December 2026): developers’ listed starting prices, configurations and declared possession dates. They change often and are not an offer. Confirm the price, carpet area and dates with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function hadapsarVsKharadiArticle(h) {
  const hd = localityStats(h, 'Hadapsar');
  const k = localityStats(h, 'Kharadi');
  const lowerMedian = cheaper(hd, k, (s) => s.med);
  const lowerRate = cheaper(hd, k, (s) => s.rate);

  return {
    slug: 'hadapsar-vs-kharadi-pune',
    title: 'Hadapsar vs Kharadi (2026): Flat Prices, BHK Options & Which to Choose',
    seo_title: 'Hadapsar vs Kharadi: Flat Prices & Projects Compared',
    seo_description:
      `Hadapsar vs Kharadi compared from live data: ${hd.homes.length} vs ${k.homes.length} home projects, starting prices from ${lakh(hd.lo)} and ${lakh(k.lo)}, 2 & 3 BHK options, ₹/sq ft and possession years.`,
    excerpt:
      'Hadapsar and Kharadi are East Pune’s two big job hubs, on either side of Mundhwa. We compared every home project on our map in both, on price, home sizes, possession and developers, to help you choose.',
    tags: ['Hadapsar', 'Kharadi', 'Pune', 'Locality Comparison', 'East Pune'],
    cover: {
      theme: 'golden',
      kicker: 'Locality comparison',
      lines: ['Hadapsar', 'vs Kharadi', 'Which to Buy In?'],
      stats: [[`${hd.homes.length} vs ${k.homes.length}`, 'home projects'], [`${lakh(hd.lo)} / ${lakh(k.lo)}`, 'lowest start'], ['East Pune', 'side by side']],
    },
    content: `
<p><strong>Hadapsar or Kharadi?</strong> Both are large East Pune localities built around offices: Hadapsar has Magarpatta City, Amanora and the IT parks along Solapur Road, and Kharadi has EON IT Park and the World Trade Center on Nagar Road. Mundhwa sits between them. Hadapsar is the older, larger area with a wide spread of prices; Kharadi is newer and has many more premium launches.</p>
<p>To compare them fairly, we took every home project we track in both on the <a href="/map">Mappingg live map</a>: ${hd.homes.length} in ${h.loc('Hadapsar')} and ${k.homes.length} in ${h.loc('Kharadi')}. The figures below are worked out from those projects’ listed details.</p>

<h2>Hadapsar vs Kharadi at a glance</h2>
${versusTable(hd, k, 'Hadapsar vs Kharadi: new home projects on Mappingg')}
<p>${lowerMedian ? `On median starting price, <strong>${lowerMedian}</strong> is the cheaper of the two today` : 'Median starting prices are close in the two localities'}${lowerRate ? `, and on the rough price per sq ft, <strong>${lowerRate}</strong> comes out lower` : ''}. Hadapsar has the cheapest entry on either list, with 1 BHK homes below ₹50 Lacs. Kharadi has far more choice, from 2 BHK homes around ₹1 Cr to luxury apartments above ₹4 Cr.</p>

<h2>New projects in Hadapsar</h2>
<p>${h.link(221)} on the Hadapsar–Fursungi side is the lowest-priced, with 1 and 2 BHK homes from ₹45 Lacs. ${h.link(210)} in Handewadi offers 2 and 3 BHK homes from ₹66 Lacs, and ${h.link(759)} by Dosti starts just under ₹1 Cr. ${h.link(114)} is a 2 BHK project nearing possession. At the top end, ${h.link(518)} by Kumar World offers 3 and 3.5 BHK homes, and ${h.link(93)} has large 3.5 BHK homes listed as ready for possession.</p>
${h.gallery([221, 210, 759, 114, 518, 93])}
${h.table([221, 210, 759, 114, 518, 93], 'New home projects in Hadapsar')}
<p>Next door, ${h.link(47)} in Magarpatta offers 2 and 3 BHK homes from ₹1.25 Cr.</p>

<h2>New projects in Kharadi</h2>
<p>Kharadi’s more affordable homes are mostly in Upper Kharadi, towards Wagholi: ${h.link(100)}, ${h.link(316)}, ${h.link(265)}, ${h.link(99)} and ${h.link(272)} start between about ₹80 Lacs and ₹1.05 Cr. Closer to the IT parks, ${h.link(208)}, ${h.link(21)} and ${h.link(135)} start around ₹1.1 Cr to ₹1.3 Cr.</p>
${h.gallery([100, 316, 265, 208, 92, 184])}
${h.table([100, 316, 265, 272, 99, 89, 135, 21, 208], 'Kharadi: projects with 2 BHK homes')}
<p>For 3 BHK and larger, see ${h.link(184)}, ${h.link(92)}, ${h.link(226)} and ${h.link(87)}, and at the luxury end ${h.link(81)}, ${h.link(98)} and ${h.link(97)}. Our <a href="/blog/new-projects-in-kharadi-pune">Kharadi guide</a> covers them all.</p>
${h.table([184, 92, 226, 87, 81, 98], 'Kharadi: 3 BHK and larger')}

<h2>Which one suits you?</h2>
<div class="table-scroll"><table>
<caption>Hadapsar or Kharadi: a quick guide</caption>
<thead><tr><th>If you…</th><th>Look first in</th></tr></thead>
<tbody>
<tr><td>Want a new home under ₹70 Lacs</td><td>Hadapsar</td></tr>
<tr><td>Work at Magarpatta, Amanora or along Solapur Road</td><td>Hadapsar</td></tr>
<tr><td>Work at EON IT Park, the World Trade Center or on Nagar Road</td><td>Kharadi</td></tr>
<tr><td>Want the widest choice of new 3 and 4 BHK projects</td><td>Kharadi</td></tr>
<tr><td>Want a ready or nearly ready home</td><td>Hadapsar: Marvel Bounty 2 and Wadhwa Solitaire</td></tr>
<tr><td>Travel often to the airport</td><td>Kharadi</td></tr>
</tbody></table></div>
<p>Solapur Road in Hadapsar and Nagar Road in Kharadi both slow down badly at peak hours, so a short distance on the map can be a long drive. Drive the route at your commute time before you decide. If you are torn between the two, also look at Mundhwa between them: see <a href="/blog/kharadi-vs-mundhwa-pune">Kharadi vs Mundhwa</a>.</p>

<h2>Checks that apply in both</h2>
<ol>
  <li><strong>Verify the MahaRERA registration</strong> and the declared completion date for your tower. See <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
  <li><strong>Check who supplies water.</strong> Parts of Upper Kharadi and outer Hadapsar (towards Fursungi and Handewadi) are newer areas; ask how the project is served today and after possession.</li>
  <li><strong>Compare on carpet area</strong> and add <a href="/blog/stamp-duty-registration-charges-pune">stamp duty</a>, <a href="/blog/gst-on-flats-under-construction-ready-to-move">GST</a> and parking to the price.</li>
  <li><strong>For a ready home</strong>, ask for the occupancy certificate. Our <a href="/blog/occupancy-certificate-oc-completion-certificate-pune">OC and CC guide</a> explains what to check.</li>
</ol>

<h2>FAQs: Hadapsar vs Kharadi</h2>
<h3>Is Hadapsar or Kharadi cheaper?</h3>
<p>Among projects on our map, the lowest starting price is ${lakh(hd.lo)} in Hadapsar and ${lakh(k.lo)} in Kharadi, and the median starting prices are ${lakh(hd.med)} and ${lakh(k.med)}. Compare cost sheets for the same home size before you decide.</p>
<h3>Which has more new projects?</h3>
<p>${k.homes.length >= hd.homes.length ? 'Kharadi' : 'Hadapsar'}: ${k.homes.length} home projects on our map in Kharadi against ${hd.homes.length} in Hadapsar.</p>
<h3>Are Hadapsar and Kharadi in PMC?</h3>
<p>Both are within the Pune Municipal Corporation, though some projects on their edges (towards Fursungi or Wagholi) fall in areas that joined PMC recently or are under PMRDA. Ask the developer which authority approved the plans and collects property tax for your project.</p>
<h3>Where can I see them on a map?</h3>
<p>Open the <a href="/map">live map</a> and zoom into East Pune, or browse the ${h.loc('Hadapsar', 'Hadapsar')} and ${h.loc('Kharadi', 'Kharadi')} pages. To compare more areas, see <a href="/blog/new-projects-in-east-pune-hadapsar-viman-nagar-lohegaon">new projects in East Pune</a> and <a href="/blog/flat-prices-in-pune-by-locality-and-bhk">flat prices in Pune by locality</a>.</p>

<blockquote>All figures are computed from the projects listed on Mappingg when this guide was updated (December 2026): developers’ listed starting prices, configurations and declared possession dates. They change often and are not an offer. Confirm the price, carpet area and dates with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function wakadVsTathawadeArticle(h) {
  const w = localityStats(h, 'Wakad');
  const t = localityStats(h, 'Tathawade');
  const lowerMedian = cheaper(w, t, (s) => s.med);
  const lowerRate = cheaper(w, t, (s) => s.rate);

  return {
    slug: 'wakad-vs-tathawade-pune',
    title: 'Wakad vs Tathawade (2026): Flat Prices, BHK Options & Which to Choose',
    seo_title: 'Wakad vs Tathawade: Flat Prices & Projects Compared',
    seo_description:
      `Wakad vs Tathawade compared from live data: ${w.homes.length} vs ${t.homes.length} home projects, starting prices from ${lakh(w.lo)} and ${lakh(t.lo)}, 1, 2, 3 & 4 BHK options, ₹/sq ft and possession years.`,
    excerpt:
      'Wakad and Tathawade are next-door neighbours on the Hinjewadi side of the Pune bypass. We compared every home project on our map in both, on price, home sizes, possession and developers, to help you choose.',
    tags: ['Wakad', 'Tathawade', 'Pune', 'Locality Comparison', 'PCMC'],
    cover: {
      theme: 'morning',
      kicker: 'Locality comparison',
      lines: ['Wakad', 'vs Tathawade', 'Which to Buy In?'],
      stats: [[`${w.homes.length} vs ${t.homes.length}`, 'home projects'], [`${lakh(w.med)} / ${lakh(t.med)}`, 'median start'], ['Near Hinjewadi', 'side by side']],
    },
    content: `
<p><strong>Wakad or Tathawade?</strong> Both are popular with people who work in the Hinjewadi IT parks, and both are in the Pimpri-Chinchwad Municipal Corporation (PCMC) area along the Mumbai–Bengaluru highway (the Pune bypass). Wakad is the more established of the two, with a busy main road, malls and schools already in place. Tathawade, just to the north-west next to Punawale and Ravet, is newer and still filling in, which shows in its lower entry prices.</p>
<p>To compare them, we took every home project we track in both on the <a href="/cities/pune">Mappingg Pune map</a>: ${w.homes.length} in ${h.loc('Wakad')} and ${t.homes.length} in ${h.loc('Tathawade')}. The figures below are worked out from those projects’ listed details.</p>

<h2>Wakad vs Tathawade at a glance</h2>
${versusTable(w, t, 'Wakad vs Tathawade: new home projects on Mappingg')}
<p>${lowerMedian ? `On median starting price, <strong>${lowerMedian}</strong> is the cheaper of the two today` : 'Median starting prices are close in the two localities'}${lowerRate ? `, and on the rough price per sq ft, <strong>${lowerRate}</strong> comes out lower` : ''}. Tathawade has the cheapest new homes on either list, with 1 BHK homes from about ₹31 Lacs. Most projects in both start with a 2 BHK at about ₹90 Lacs to ₹1.3 Cr, and Wakad has more choice at the top end.</p>

<h2>New projects in Wakad</h2>
<p>Kohinoor has two projects in Downtown Wakad: ${h.link(270)}, with 2 and 3 BHK homes and duplexes from ₹92 Lacs, and ${h.link(271)}, with 2 and 3 BHK homes from ₹1.2 Cr. ${h.link(280)} by Rohan Builders offers 2, 3 and 4 BHK homes from about ₹87 Lacs. For larger homes, ${h.link(246)} has 3 and 4 BHK homes from ₹1.3 Cr, and ${h.link(117)} goes from 3 BHK to penthouses, starting at ₹2.11 Cr.</p>
${h.gallery([117])}
${h.table([280, 270, 271, 246, 117], 'New home projects in Wakad')}
<p>${h.link(320)} by Krisala lists studio (1 RK) homes from ₹35 Lacs, with an August 2025 completion date, so ask the developer for the current status.</p>

<h2>New projects in Tathawade</h2>
<p>Rohan Builders has the cheapest options here: ${h.link(287)}, with 1 and 2 BHK homes from about ₹31 Lacs, and ${h.link(285)}, with everything from 1 to 4 BHK from about ₹71 Lacs. Krisala has ${h.link(202)} and ${h.link(329)}, both starting at about ₹93 Lacs. ${h.link(231)} (2 to 4 BHK from ₹96 Lacs) and ${h.link(232)} (2 and 3 BHK from ₹1.3 Cr) both declare completion in December 2026, so they are the closest to possession on either list.</p>
${h.gallery([202])}
${h.table([287, 285, 202, 329, 231, 232], 'New home projects in Tathawade')}

<h2>Which one suits you?</h2>
<div class="table-scroll"><table>
<caption>Wakad or Tathawade: a quick guide</caption>
<thead><tr><th>If you…</th><th>Look first in</th></tr></thead>
<tbody>
<tr><td>Want a new home under ₹75 Lacs</td><td>Tathawade</td></tr>
<tr><td>Want a home that should be ready soonest</td><td>Tathawade: Austin Yana and Harivishva Skyfinia declare December 2026</td></tr>
<tr><td>Want an established area with shops, schools and hospitals already around</td><td>Wakad</td></tr>
<tr><td>Want a large 4 BHK or a penthouse</td><td>Wakad, for Lodha Altero and Highness</td></tr>
<tr><td>Work in Hinjewadi Phase 1</td><td>Either: both are a short drive</td></tr>
<tr><td>Also travel often into Pune city or to Baner</td><td>Wakad</td></tr>
</tbody></table></div>
<p>The roads around the Wakad and Tathawade junctions with the bypass are busy at peak hours, so drive your daily route at your commute time before you decide. Pune Metro Line 3 (Hinjewadi–Shivajinagar) is being built by PMRDA with a stop planned at Wakad; check its current status on the PMRDA website rather than relying on a brochure’s promise. Comparing with Hinjewadi too? See <a href="/blog/hinjewadi-vs-wakad-pune">Hinjewadi vs Wakad</a>.</p>

<h2>Checks that apply in both</h2>
<ol>
  <li><strong>Verify the MahaRERA registration</strong> and the declared completion date for your tower. See <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
  <li><strong>Compare on carpet area.</strong> A 2 BHK in these projects ranges from about 700 to 800 sq ft or more. Our <a href="/blog/carpet-area-vs-built-up-vs-super-built-up-area">carpet vs built-up area guide</a> explains how to compare.</li>
  <li><strong>Ask about water supply</strong> and how the project is served by PCMC today and after possession.</li>
  <li><strong>Work out the full cost</strong>, including <a href="/blog/stamp-duty-registration-charges-pune">stamp duty</a>, <a href="/blog/gst-on-flats-under-construction-ready-to-move">GST</a> and parking, and check your <a href="/blog/home-loan-emi-eligibility-pune">home loan EMI and eligibility</a>.</li>
</ol>

<h2>FAQs: Wakad vs Tathawade</h2>
<h3>Is Wakad or Tathawade cheaper?</h3>
<p>Among projects on our map, the lowest starting price is ${lakh(w.lo)} in Wakad and ${lakh(t.lo)} in Tathawade, and the median starting prices are ${lakh(w.med)} and ${lakh(t.med)}. Compare cost sheets for the same carpet area before you decide.</p>
<h3>Which has more new projects?</h3>
<p>${w.homes.length === t.homes.length ? `They are level: ${w.homes.length} home projects on our map in each` : `${w.homes.length > t.homes.length ? 'Wakad' : 'Tathawade'}: ${w.homes.length} home projects on our map in Wakad against ${t.homes.length} in Tathawade`}.</p>
<h3>Are Wakad and Tathawade in PCMC?</h3>
<p>Yes, both are in the Pimpri-Chinchwad Municipal Corporation area, not in PMC. Ask the developer which authority approved the plans and collects property tax for your project.</p>
<h3>Where can I see them on a map?</h3>
<p>Open the <a href="/map">live map</a>, or browse the ${h.loc('Wakad', 'Wakad')} and ${h.loc('Tathawade', 'Tathawade')} pages. For the wider area, see <a href="/blog/new-projects-in-pimpri-chinchwad-pcmc">new projects in Pimpri-Chinchwad</a> and <a href="/blog/flat-prices-in-pune-by-locality-and-bhk">flat prices in Pune by locality</a>.</p>

<blockquote>All figures are computed from the projects listed on Mappingg when this guide was updated (December 2026): developers’ listed starting prices, configurations and declared possession dates. They change often and are not an offer. Confirm the price, carpet area and dates with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function palavaVsDombivliArticle(h) {
  // #923 Lodha Quality Homes is in Taloja, only tagged "Palava".
  const p = localityStats(h, 'Palava', [923]);
  const d = localityStats(h, 'Dombivli');
  const lowerMedian = cheaper(p, d, (s) => s.med);
  const lowerRate = cheaper(p, d, (s) => s.rate);

  return {
    slug: 'palava-vs-dombivli',
    title: 'Palava vs Dombivli (2026): Flat Prices, Ready Homes & Which to Choose',
    seo_title: 'Palava vs Dombivli: Flat Prices & Projects Compared',
    seo_description:
      `Palava vs Dombivli compared from live data: ${p.homes.length} vs ${d.homes.length} home projects, starting prices from ${lakh(p.lo)} and ${lakh(d.lo)}, 1, 2 & 3 BHK options, ready homes and possession years.`,
    excerpt:
      'Palava is one developer’s planned township; Dombivli is an old railway town next door. We compared every home project on our map in both, on price, home sizes, ready homes and developers, to help you choose.',
    tags: ['Palava', 'Dombivli', 'Mumbai', 'Thane', 'Locality Comparison'],
    cover: {
      theme: 'forest',
      kicker: 'Locality comparison',
      lines: ['Palava', 'vs Dombivli', 'Which to Buy In?'],
      stats: [[`${p.homes.length} vs ${d.homes.length}`, 'home projects'], [`${lakh(p.lo)} / ${lakh(d.lo)}`, 'lowest start'], [`${p.ready} ready`, 'in Palava']],
      tagline: 'Pune & Mumbai’s live real-estate map',
    },
    content: `
<p><strong>Palava or Dombivli?</strong> They sit side by side in Thane district, but they are very different places to live. Palava is a large planned township on the Kalyan–Shil Road built by one developer, Lodha, with its own parks, schools, clubhouses and shops. Dombivli is an established town on the Central Railway suburban line, with projects by several developers close to the station and its markets.</p>
<p>To compare them, we took every home project we track in both on the <a href="/cities/mumbai">Mappingg map of Mumbai</a>: ${p.homes.length} in ${h.loc('Palava')} and ${d.homes.length} in ${h.loc('Dombivli')}. The figures below are worked out from those projects’ listed details; villa and plot projects are listed separately below.</p>

<h2>Palava vs Dombivli at a glance</h2>
${versusTable(p, d, 'Palava vs Dombivli: new home projects on Mappingg')}
<p>${lowerMedian ? `On median starting price, <strong>${lowerMedian}</strong> is the cheaper of the two today` : 'Median starting prices are close in the two localities'}${lowerRate ? `, and on the rough price per sq ft, <strong>${lowerRate}</strong> comes out lower` : ''}. Dombivli has the lowest entry price, with 1 BHK homes from ₹35 Lacs. Palava’s big advantage is homes you can move into now: ${p.ready} of its ${p.homes.length} projects on our map are listed as ready to move.</p>

<h2>New projects in Palava</h2>
<p>The most affordable ready homes are in ${h.link(924)} and ${h.link(926)}, with 1, 2 and 3 BHK homes from about ₹52 Lacs, and ${h.link(928)}, with 2 and 2.5 BHK homes from about ₹79 Lacs. Under construction, ${h.link(927)} offers 2 to 4 BHK homes from ₹92 Lacs, and ${h.link(739)} has 3 BHK homes from ₹98 Lacs, with some towers already ready. At the top end are ${h.link(147)} (3 to 4.5 BHK from ₹2.4 Cr), ${h.link(925)} (ready 3 BHK homes and penthouses from ₹3.5 Cr) and ${h.link(149)} (4 and 5 BHK from ₹7 Cr).</p>
${h.gallery([149, 147, 148], 'Thane')}
${h.table([924, 926, 928, 927, 739, 147, 925, 149], 'New home projects in Palava')}
<p>For villas and plots, see ${h.link(148)} and ${h.link(929)}. For offices and shops, ${h.link(931)} and ${h.link(933)} are on our map.</p>

<h2>New projects in Dombivli</h2>
<p>${h.link(153)} has the lowest starting price on our map in either place, with 1 and 2 BHK homes from ₹35 Lacs, though its declared completion is December 2031. ${h.link(192)} lists 2 BHK homes as ready for possession from ₹47.5 Lacs. ${h.link(152)} by Rustomjee and ${h.link(155)} offer 1 to 3 BHK homes due in 2028, and Lodha has ${h.link(180)}, due in October 2026, and ${h.link(930)} for larger 2 and 3 BHK homes.</p>
${h.gallery([153, 192, 152, 155, 180], 'Thane')}
${h.table([153, 192, 152, 155, 180, 930], 'New home projects in Dombivli')}

<h2>Which one suits you?</h2>
<div class="table-scroll"><table>
<caption>Palava or Dombivli: a quick guide</caption>
<thead><tr><th>If you…</th><th>Look first in</th></tr></thead>
<tbody>
<tr><td>Want the lowest possible price for a new 1 or 2 BHK</td><td>Dombivli</td></tr>
<tr><td>Want to move in now, without waiting for construction</td><td>Palava, which has several ready projects</td></tr>
<tr><td>Want a gated township with parks, schools and a clubhouse inside</td><td>Palava</td></tr>
<tr><td>Want to walk to a suburban railway station</td><td>Dombivli</td></tr>
<tr><td>Want a choice of developers</td><td>Dombivli: every Palava project on our map is by Lodha</td></tr>
<tr><td>Want a villa, a plot or a 4–5 BHK</td><td>Palava</td></tr>
</tbody></table></div>
<p>Most of Palava is a drive or bus ride from the nearest station, while Dombivli projects can be close to it, so time your commute from the exact tower. Inside a township, maintenance charges cover a lot of shared facilities; ask for the current rate per sq ft. Kalyan, on Dombivli’s other side, is compared in <a href="/blog/kalyan-vs-dombivli">Kalyan vs Dombivli</a>.</p>

<h2>Checks that apply in both</h2>
<ol>
  <li><strong>Verify the MahaRERA registration</strong> for your exact tower and phase. Palava has many separate registrations with different completion dates. See <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
  <li><strong>For a ready home</strong>, ask for the occupancy certificate. Our <a href="/blog/occupancy-certificate-oc-completion-certificate-pune">OC and CC guide</a> explains what to check.</li>
  <li><strong>Compare on carpet area.</strong> At these budgets, a 1 BHK can be anywhere from about 420 to 520 sq ft. Our <a href="/blog/carpet-area-vs-built-up-vs-super-built-up-area">carpet vs built-up area guide</a> explains how to compare.</li>
  <li><strong>Work out the full cost</strong>, including stamp duty, registration, <a href="/blog/gst-on-flats-under-construction-ready-to-move">GST</a>, maintenance and parking, and see our <a href="/blog/maintenance-charges-sinking-fund-society-handover-pune">guide to maintenance charges</a>.</li>
</ol>

<h2>FAQs: Palava vs Dombivli</h2>
<h3>Is Palava or Dombivli cheaper?</h3>
<p>Among projects on our map, the lowest starting price is ${lakh(p.lo)} in Palava and ${lakh(d.lo)} in Dombivli, and the median starting prices are ${lakh(p.med)} and ${lakh(d.med)}. Compare cost sheets for the same carpet area before you decide.</p>
<h3>Which has more ready-to-move homes?</h3>
<p>Palava: ${p.ready} of its ${p.homes.length} home projects on our map are listed as ready to move, against ${d.ready} in Dombivli. Kohinoor Highland in Dombivli also lists ready possession.</p>
<h3>Who builds in Palava?</h3>
<p>Palava is a township developed by Lodha, and every Palava project on our map is a Lodha project. Dombivli has projects by ${d.devs} developers on our map.</p>
<h3>Where can I see them on a map?</h3>
<p>Open the <a href="/map">live map</a>, or browse the ${h.loc('Palava', 'Palava')} and ${h.loc('Dombivli', 'Dombivli')} pages. For the wider area, see <a href="/blog/new-projects-in-kalyan-dombivli-palava-thane">new projects in Kalyan, Dombivli, Palava and Thane</a> and <a href="/blog/flats-in-mumbai-thane-navi-mumbai-by-bhk-and-budget">flats in Mumbai, Thane and Navi Mumbai by BHK and budget</a>.</p>

<blockquote>All figures are computed from the projects listed on Mappingg when this guide was updated (December 2026): developers’ listed starting prices, configurations and declared possession dates. They change often and are not an offer. Confirm the price, carpet area and dates with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function hinjewadiVsBanerArticle(h) {
  // #293 Rohan Leher II declares a December 2019 possession date (see Baner vs Balewadi).
  const hj = localityStats(h, 'Hinjewadi');
  const b = localityStats(h, 'Baner', [293]);
  const lowerMedian = cheaper(hj, b, (s) => s.med);
  const lowerRate = cheaper(hj, b, (s) => s.rate);

  return {
    slug: 'hinjewadi-vs-baner-pune',
    title: 'Hinjewadi vs Baner (2026): Flat Prices, BHK Options & Which to Choose',
    seo_title: 'Hinjewadi vs Baner: Flat Prices & Projects Compared',
    seo_description:
      `Hinjewadi vs Baner compared from live data: ${hj.homes.length} vs ${b.homes.length} home projects, starting prices from ${lakh(hj.lo)} and ${lakh(b.lo)}, 2, 3 & 4 BHK options, ₹/sq ft and possession years.`,
    excerpt:
      'Hinjewadi is where West Pune’s IT jobs are; Baner is where many of those who work there would like to live. We compared every home project on our map in both, on price, home sizes, possession and developers.',
    tags: ['Hinjewadi', 'Baner', 'Pune', 'Locality Comparison', 'West Pune'],
    cover: {
      theme: 'mint',
      kicker: 'Locality comparison',
      lines: ['Hinjewadi', 'vs Baner', 'Which to Buy In?'],
      stats: [[`${hj.homes.length} vs ${b.homes.length}`, 'home projects'], [`${lakh(hj.med)} / ${lakh(b.med)}`, 'median start'], ['West Pune', 'side by side']],
    },
    content: `
<p><strong>Hinjewadi or Baner?</strong> Both are in West Pune and both draw people who work in the Rajiv Gandhi Infotech Park, but they are different buys. Hinjewadi is the IT park itself and the land around it, where large townships are still being built, so new homes come in big numbers and at lower entry prices. Baner, closer to the city on the other side of the Mumbai–Bengaluru highway, is an established residential area with a busy high street, and has fewer new projects at higher prices.</p>
<p>To compare them, we took every home project we track in both on the <a href="/cities/pune">Mappingg Pune map</a>: ${hj.homes.length} in ${h.loc('Hinjewadi')} and ${b.homes.length} in ${h.loc('Baner')}. The figures below are worked out from those projects’ listed details.</p>

<h2>Hinjewadi vs Baner at a glance</h2>
${versusTable(hj, b, 'Hinjewadi vs Baner: new home projects on Mappingg')}
<p>${lowerMedian ? `On median starting price, <strong>${lowerMedian}</strong> is the cheaper of the two today` : 'Median starting prices are close in the two localities'}${lowerRate ? `, and on the rough price per sq ft, <strong>${lowerRate}</strong> comes out lower` : ''}. Hinjewadi has several 2 BHK projects starting below ₹1 Cr; every Baner project on our map starts above ₹1 Cr. Hinjewadi also simply has more to choose from, with ${hj.homes.length} projects against ${b.homes.length}.</p>

<h2>New projects in Hinjewadi</h2>
<p>${h.link(261)} by Rohan Builders has the lowest listed starting price, at about ₹50 Lacs for 2 and 3 BHK homes. In the Life Republic township by Kolte Patil, ${h.link(920)}, ${h.link(936)} and ${h.link(939)} offer 2 BHK homes from about ₹77 to ₹87 Lacs, all due in 2030. In North Hinjewadi, the Krisala Hiranandani township has ${h.link(204)} and ${h.link(206)} with 2 and 3 BHK homes from about ₹82 Lacs, and ${h.link(205)} for 3 and 4 BHK homes from ₹1.5 Cr.</p>
${h.gallery([204, 203, 182, 166])}
<p>Closer to Phase 1, ${h.link(203)} starts at about ₹94 Lacs, and Kohinoor has ${h.link(268)}, ${h.link(269)} and ${h.link(263)} from about ₹1 Cr. Lodha has the most choice at the top: ${h.link(182)} in Phase 3 from ₹1.15 Cr, ${h.link(166)} and ${h.link(934)} from about ₹1.4 Cr, and ${h.link(935)}, which goes up to penthouses and 5 BHK homes from ₹2.35 Cr. Lodha Panache declares construction complete by March 2027, so it is the nearest to possession on our list.</p>
${h.table([261, 920, 204, 936, 206, 939, 203, 269, 268, 182, 263, 934, 166, 205, 921, 935], 'New home projects in Hinjewadi')}

<h2>New projects in Baner</h2>
<p>${h.link(201)} by Green Ornate has the lowest starting price in Baner on our map, with 2 and 3 BHK homes from ₹1.08 Cr, due in December 2027. ${h.link(464)} by Nyati Group offers 2 and 3 BHK homes from ₹1.25 Cr. For larger homes, ${h.link(941)} by Kolte Patil has 3 to 5 BHK homes and duplexes from ₹2.6 Cr, and ${h.link(215)} on Pan Card Club Road has 4 and 4.5 BHK homes from ₹3.85 Cr.</p>
${h.gallery([201, 215])}
${h.table([201, 464, 941, 215], 'New home projects in Baner')}

<h2>Which one suits you?</h2>
<div class="table-scroll"><table>
<caption>Hinjewadi or Baner: a quick guide</caption>
<thead><tr><th>If you…</th><th>Look first in</th></tr></thead>
<tbody>
<tr><td>Want a new 2 BHK under ₹1 Cr</td><td>Hinjewadi</td></tr>
<tr><td>Want to walk or take a short ride to work in the IT park</td><td>Hinjewadi</td></tr>
<tr><td>Want a township with its own schools, shops and open spaces</td><td>Hinjewadi: Life Republic or the Krisala Hiranandani township</td></tr>
<tr><td>Want an established area with restaurants, hospitals and schools already around</td><td>Baner</td></tr>
<tr><td>Also travel often into Pune city, to Aundh or to the university</td><td>Baner</td></tr>
<tr><td>Want a large 4 or 5 BHK</td><td>Both: Lodha Magnus in Hinjewadi, 24K Altura and Majestique Elements in Baner</td></tr>
</tbody></table></div>
<p>The roads between Baner and Hinjewadi, across the highway at Wakad and over the Mula river, are slow at peak hours, so time the drive from the exact tower at your commute time. Pune Metro Line 3 (Hinjewadi–Shivajinagar), being built by PMRDA, is planned to run through Hinjewadi and Baner; check its current status on the PMRDA website rather than relying on a brochure. Weighing up their neighbours too? See <a href="/blog/hinjewadi-vs-wakad-pune">Hinjewadi vs Wakad</a> and <a href="/blog/baner-vs-balewadi-pune">Baner vs Balewadi</a>.</p>

<h2>Checks that apply in both</h2>
<ol>
  <li><strong>Verify the MahaRERA registration</strong> and the declared completion date for your exact tower or phase; township projects have many registrations. See <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
  <li><strong>Compare on carpet area.</strong> A 2 BHK in these projects ranges from about 540 to 860 sq ft. Our <a href="/blog/carpet-area-vs-built-up-vs-super-built-up-area">carpet vs built-up area guide</a> explains how to compare.</li>
  <li><strong>Ask about water supply</strong>, especially in Hinjewadi, where many societies still depend on tankers in summer.</li>
  <li><strong>Work out the full cost</strong>, including <a href="/blog/stamp-duty-registration-charges-pune">stamp duty</a>, <a href="/blog/gst-on-flats-under-construction-ready-to-move">GST</a> and parking, and check your <a href="/blog/home-loan-emi-eligibility-pune">home loan EMI and eligibility</a>.</li>
</ol>

<h2>FAQs: Hinjewadi vs Baner</h2>
<h3>Is Hinjewadi or Baner cheaper?</h3>
<p>Among projects on our map, the lowest starting price is ${lakh(hj.lo)} in Hinjewadi and ${lakh(b.lo)} in Baner, and the median starting prices are ${lakh(hj.med)} and ${lakh(b.med)}. Compare cost sheets for the same carpet area before you decide.</p>
<h3>Which has more new projects?</h3>
<p>${hj.homes.length === b.homes.length ? `They are level: ${hj.homes.length} home projects on our map in each` : `${hj.homes.length > b.homes.length ? 'Hinjewadi' : 'Baner'}: ${hj.homes.length} home projects on our map in Hinjewadi against ${b.homes.length} in Baner`}.</p>
<h3>Which is closer to the IT park?</h3>
<p>Hinjewadi, since the IT park is in Hinjewadi itself. From Baner, the drive to Phase 1 is usually 20 to 45 minutes depending on traffic; Phases 2 and 3 are further.</p>
<h3>Where can I see them on a map?</h3>
<p>Open the <a href="/map">live map</a>, or browse the ${h.loc('Hinjewadi', 'Hinjewadi')} and ${h.loc('Baner', 'Baner')} pages. For the wider area, see <a href="/blog/new-projects-in-hinjewadi-baner-balewadi-pune">new projects in Hinjewadi, Baner and Balewadi</a> and <a href="/blog/flat-prices-in-pune-by-locality-and-bhk">flat prices in Pune by locality</a>.</p>

<blockquote>All figures are computed from the projects listed on Mappingg when this guide was updated (December 2026): developers’ listed starting prices, configurations and declared possession dates. They change often and are not an offer. Confirm the price, carpet area and dates with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

function mundhwaVsHadapsarArticle(h) {
  const m = localityStats(h, 'Mundhwa');
  const hd = localityStats(h, 'Hadapsar');
  const lowerMedian = cheaper(m, hd, (s) => s.med);
  const lowerRate = cheaper(m, hd, (s) => s.rate);

  return {
    slug: 'mundhwa-vs-hadapsar-pune',
    title: 'Mundhwa vs Hadapsar (2026): Flat Prices, BHK Options & Which to Choose',
    seo_title: 'Mundhwa vs Hadapsar: Flat Prices & Projects Compared',
    seo_description:
      `Mundhwa vs Hadapsar compared from live data: ${m.homes.length} vs ${hd.homes.length} home projects, starting prices from ${lakh(m.lo)} and ${lakh(hd.lo)}, 1 to 4 BHK options, ready homes and possession years.`,
    excerpt:
      'Mundhwa and Hadapsar meet at Magarpatta in East Pune. One is a premium high-rise market, the other a large, mid-priced suburb. We compared every home project on our map in both, on price, home sizes, possession and developers.',
    tags: ['Mundhwa', 'Hadapsar', 'Pune', 'Locality Comparison', 'East Pune'],
    cover: {
      theme: 'ember',
      kicker: 'Locality comparison',
      lines: ['Mundhwa', 'vs Hadapsar', 'Which to Buy In?'],
      stats: [[`${m.homes.length} vs ${hd.homes.length}`, 'home projects'], [`${lakh(m.med)} / ${lakh(hd.med)}`, 'median start'], ['East Pune', 'side by side']],
    },
    content: `
<p><strong>Mundhwa or Hadapsar?</strong> The two meet around Magarpatta City in East Pune, and both are within reach of the Magarpatta and Kharadi IT parks. Mundhwa has become one of Pune’s busiest premium markets, with large 3 and 4 BHK homes, villas and offices along the Mundhwa–Kharadi road and Koregaon Park Annexe. Hadapsar is a much larger, older suburb on the Solapur highway, where new projects are fewer on our map but start at lower prices.</p>
<p>To compare them, we took every home project we track in both on the <a href="/cities/pune">Mappingg Pune map</a>: ${m.homes.length} in ${h.loc('Mundhwa')} and ${hd.homes.length} in ${h.loc('Hadapsar')}. The figures below are worked out from those projects’ listed details; offices and shops are counted separately.</p>

<h2>Mundhwa vs Hadapsar at a glance</h2>
${versusTable(m, hd, 'Mundhwa vs Hadapsar: new home projects on Mappingg')}
<p>${lowerMedian ? `On median starting price, <strong>${lowerMedian}</strong> is the cheaper of the two today` : 'Median starting prices are close in the two localities'}${lowerRate ? `, and on the rough price per sq ft, <strong>${lowerRate}</strong> comes out lower` : ''}. Hadapsar has 1 and 2 BHK homes from about ₹45 Lacs and three of its projects start at under ₹1 Cr. Mundhwa has far more choice, and much more of it at the top end: ${m.offering(4)} of its projects offer 4 BHK or larger homes, and ${m.ready} are listed as ready to move.</p>

<h2>New projects in Mundhwa</h2>
<p>Below ₹1.2 Cr, ${h.link(311)} by Puravankara lists studios to 4 BHK homes from ₹36.5 Lacs, ${h.link(19)} has 2 to 4 BHK homes from ₹89 Lacs, ${h.link(13)} starts at ₹98 Lacs and ${h.link(25)} by the Magarpatta Group at ₹1.08 Cr. In the middle of the market, ${h.link(12)}, ${h.link(4)} by Godrej Properties and ${h.link(28)} start at about ₹1.7 to ₹2.2 Cr. If you want to move in soon, ${h.link(54)} and ${h.link(36)} are listed as ready to move.</p>
${h.gallery([19, 25, 4, 37, 15, 7])}
${h.table([311, 19, 13, 25, 207, 54, 12, 4, 18, 35, 28, 36], 'Mundhwa: homes from under ₹1 Cr to about ₹2.5 Cr')}
<p>At the top end, ${h.link(7)} starts at ₹3 Cr, ${h.link(37)} at ₹3.33 Cr, and ${h.link(6)} and ${h.link(15)} at about ₹4.3 Cr. ${h.link(52)} lists homes from ₹8 Cr, and villas are available at ${h.link(22)} and ${h.link(31)}.</p>
${h.table([7, 37, 6, 15, 52, 22, 31], 'Mundhwa: luxury homes and villas')}

<h2>New projects in Hadapsar</h2>
<p>${h.link(221)} on the Hadapsar–Fursungi side has the lowest starting price, with 1 and 2 BHK homes from ₹45 Lacs. ${h.link(210)} in Handewadi offers 2 and 3 BHK homes from ₹66 Lacs, and ${h.link(759)} starts at ₹99 Lacs. ${h.link(114)} lists 2 BHK homes from ₹1.2 Cr as nearing possession. For larger homes, ${h.link(518)} has 3 and 3.5 BHK homes from ₹1.75 Cr, and ${h.link(93)} lists ready 3.5 BHK homes from ₹2.75 Cr.</p>
${h.gallery([221, 210, 114, 93])}
${h.table([221, 210, 759, 114, 518, 93], 'New home projects in Hadapsar')}

<h2>Which one suits you?</h2>
<div class="table-scroll"><table>
<caption>Mundhwa or Hadapsar: a quick guide</caption>
<thead><tr><th>If you…</th><th>Look first in</th></tr></thead>
<tbody>
<tr><td>Want a new 1 or 2 BHK under ₹80 Lacs</td><td>Hadapsar</td></tr>
<tr><td>Want a large 3 or 4 BHK, a penthouse or a villa</td><td>Mundhwa</td></tr>
<tr><td>Want a home that is ready now</td><td>Mundhwa, which has several ready projects; Marvel Bounty 2 in Hadapsar</td></tr>
<tr><td>Want to be close to Koregaon Park, Kalyani Nagar or Kharadi</td><td>Mundhwa</td></tr>
<tr><td>Travel often towards Solapur Road, Saswad or the railway at Hadapsar</td><td>Hadapsar</td></tr>
<tr><td>Work in Magarpatta City or Amanora</td><td>Either: both are next door</td></tr>
</tbody></table></div>
<p>Traffic at the Mundhwa bridge, Magarpatta and on Solapur Road is heavy at peak hours, so drive your daily route from the exact tower at your commute time. Comparing with Kharadi too? See <a href="/blog/kharadi-vs-mundhwa-pune">Kharadi vs Mundhwa</a> and <a href="/blog/hadapsar-vs-kharadi-pune">Hadapsar vs Kharadi</a>.</p>

<h2>Checks that apply in both</h2>
<ol>
  <li><strong>Verify the MahaRERA registration</strong> and the declared completion date for your tower. Several Mundhwa projects are due in 2029 to 2032. See <a href="/blog/how-to-check-maharera-registration-number">how to check a MahaRERA number</a>.</li>
  <li><strong>For a ready home</strong>, ask for the occupancy certificate. Our <a href="/blog/occupancy-certificate-oc-completion-certificate-pune">OC and CC guide</a> explains what to check.</li>
  <li><strong>Compare on carpet area.</strong> A 3 BHK here can be anywhere from about 900 to 1,400 sq ft. Our <a href="/blog/carpet-area-vs-built-up-vs-super-built-up-area">carpet vs built-up area guide</a> explains how to compare.</li>
  <li><strong>Work out the full cost</strong>, including <a href="/blog/stamp-duty-registration-charges-pune">stamp duty</a>, <a href="/blog/gst-on-flats-under-construction-ready-to-move">GST</a>, maintenance and parking.</li>
</ol>

<h2>FAQs: Mundhwa vs Hadapsar</h2>
<h3>Is Mundhwa or Hadapsar cheaper?</h3>
<p>Among projects on our map, the lowest starting price is ${lakh(m.lo)} in Mundhwa and ${lakh(hd.lo)} in Hadapsar, and the median starting prices are ${lakh(m.med)} and ${lakh(hd.med)}. Compare cost sheets for the same carpet area before you decide.</p>
<h3>Which has more new projects?</h3>
<p>${m.homes.length === hd.homes.length ? `They are level: ${m.homes.length} home projects on our map in each` : `${m.homes.length > hd.homes.length ? 'Mundhwa' : 'Hadapsar'}: ${m.homes.length} home projects on our map in Mundhwa against ${hd.homes.length} in Hadapsar`}. Mundhwa also has ${m.offices} office and commercial projects on our map.</p>
<h3>Is Magarpatta in Mundhwa or Hadapsar?</h3>
<p>Magarpatta City lies between the two and is usually counted as part of Hadapsar. Projects near it may be marketed under either name, so check the village named in the MahaRERA registration.</p>
<h3>Where can I see them on a map?</h3>
<p>Open the <a href="/map">live map</a>, or browse the ${h.loc('Mundhwa', 'Mundhwa')} and ${h.loc('Hadapsar', 'Hadapsar')} pages. For more detail, see <a href="/blog/new-projects-in-mundhwa-pune">new projects in Mundhwa</a> and <a href="/blog/new-projects-in-east-pune-hadapsar-viman-nagar-lohegaon">new projects in East Pune</a>.</p>

<blockquote>All figures are computed from the projects listed on Mappingg when this guide was updated (December 2026): developers’ listed starting prices, configurations and declared possession dates. They change often and are not an offer. Confirm the price, carpet area and dates with the developer and on MahaRERA before you book.</blockquote>
`,
  };
}

const PHOTO_DIR = path.resolve('migration/blog-photos');
const CREDITS = JSON.parse(await readFile(path.join(PHOTO_DIR, 'credits.json'), 'utf8'));

// Crop position per cover photo (sharp gravity); default 'centre'.
const PHOTO_POSITION = {
  'new-projects-in-mundhwa-pune': 'top',
  'how-to-check-maharera-registration-number': 'bottom',
  'new-projects-in-navi-mumbai': 'bottom',
  'luxury-flats-villas-in-pune': 'right',
  'new-projects-in-bengaluru': 'bottom',
  'agreement-for-sale-clauses-to-check-maharera': 'right',
  'payment-plans-construction-linked-subvention-flats-pune': 'bottom',
  'flats-in-mumbai-thane-navi-mumbai-by-bhk-and-budget': 'bottom',
  'gst-on-flats-under-construction-ready-to-move': 'top',
  'hinjewadi-vs-wakad-pune': 'bottom',
  'baner-vs-balewadi-pune': 'bottom',
  'kalyan-vs-dombivli': 'centre',
  'thane-vs-kalyan': 'centre',
  'hadapsar-vs-kharadi-pune': 'centre',
  'wakad-vs-tathawade-pune': 'centre',
  'palava-vs-dombivli': 'centre',
  'hinjewadi-vs-baner-pune': 'centre',
  'mundhwa-vs-hadapsar-pune': 'centre',
};

/** CC licences require attribution and a note that the photo was changed. */
function photoCredit(c) {
  const title = `<a href="${esc(c.source)}" rel="nofollow noopener" target="_blank">${esc(c.title)}</a>`;
  const license = c.licenseUrl
    ? `<a href="${esc(c.licenseUrl)}" rel="license nofollow noopener" target="_blank">${esc(c.license)}</a>`
    : esc(c.license);
  return `<p class="photo-credit"><small>Cover photo: ${title} by ${esc(c.author)}, ${license}, via Wikimedia Commons. Cropped, with text added.</small></p>`;
}

// ---- main ---------------------------------------------------------------------

async function upsert(post) {
  const now = new Date().toISOString();
  const { rows } = await pool.query(`select id, doc from posts where doc @> $1::jsonb`, [JSON.stringify({ slug: post.slug })]);
  const existing = rows[0]?.doc;
  const id = existing?.id || randomUUID();
  const doc = {
    id,
    slug: post.slug,
    title: post.title,
    excerpt: post.excerpt,
    content: post.content.trim(),
    cover_image: post.cover_image,
    tags: post.tags,
    author: 'Mappingg Team',
    status: 'published',
    seo_title: post.seo_title,
    seo_description: post.seo_description,
    created_at: existing?.created_at || now,
    updated_at: now,
    published_at: existing?.published_at || now,
  };
  await pool.query(
    `insert into posts (id, doc) values ($1, $2::jsonb) on conflict (id) do update set doc = excluded.doc`,
    [id, JSON.stringify(doc)],
  );
  console.log(`${existing ? 'Updated' : 'Created'}: /blog/${post.slug}`);
}

async function main() {
  const pins = await loadPins();
  const h = makeHelpers(pins);
  // --only=slug-a,slug-b seeds just those posts and leaves the rest (and the old
  // placeholder) alone. Articles are built from live data and stop with an error
  // when a project or locality they cite is no longer public; with --only, such an
  // error in an article that is NOT being seeded is reported and skipped.
  const onlyArg = process.argv.find((a) => a.startsWith('--only='));
  const only = onlyArg ? onlyArg.slice(7).split(',').map((s) => s.trim()).filter(Boolean) : null;
  const builders = [
    () => mundhwaArticle(h),
    () => puneAreasArticle(h),
    () => kharadiArticle(h),
    () => reraArticle(h),
    () => westPuneArticle(h),
    () => pcmcArticle(h),
    () => eastPuneArticle(h),
    () => readyVsUcArticle(h),
    () => underOneCroreArticle(h),
    () => stampDutyArticle(h),
    () => threeBhkArticle(h),
    () => homeLoanArticle(h),
    () => twoBhkArticle(h),
    () => luxuryArticle(h),
    () => naviMumbaiArticle(h),
    () => kalyanDombivliArticle(h),
    () => commercialArticle(h),
    () => upcomingArticle(h),
    () => bengaluruArticle(h),
    () => mumbaiArticle(h),
    () => centralPuneArticle(h),
    () => documentsArticle(h),
    () => carpetAreaArticle(),
    () => possessionDelayArticle(),
    () => siteVisitArticle(),
    () => occupancyCertificateArticle(),
    () => agreementForSaleArticle(),
    () => paymentPlansArticle(),
    () => bengaluruEastArticle(h),
    () => anekalArticle(h),
    () => southBengaluruArticle(h),
    () => northBengaluruArticle(h),
    () => homeLoanTaxArticle(),
    () => resaleArticle(),
    () => punePricesArticle(h),
    () => mumbaiBhkBudgetArticle(h),
    () => nriArticle(),
    () => maintenanceArticle(),
    () => gstOnFlatsArticle(),
    () => capitalGainsArticle(),
    () => noidaArticle(h),
    () => gurugramArticle(h),
    () => kharadiVsMundhwaArticle(h),
    () => hinjewadiVsWakadArticle(h),
    () => banerVsBalewadiArticle(h),
    () => kalyanVsDombivliArticle(h),
    () => thaneVsKalyanArticle(h),
    () => hadapsarVsKharadiArticle(h),
    () => wakadVsTathawadeArticle(h),
    () => palavaVsDombivliArticle(h),
    () => hinjewadiVsBanerArticle(h),
    () => mundhwaVsHadapsarArticle(h),
  ];
  let articles = [];
  for (const build of builders) {
    try { articles.push(build()); }
    catch (e) {
      if (!only) throw e;
      console.warn(`Skipped (not in --only, needs fixing before a full run): ${e.message}`);
    }
  }

  if (only) {
    const unknown = only.filter((s) => !articles.some((a) => a.slug === s));
    if (unknown.length) throw new Error(`unknown slug(s): ${unknown.join(', ')}`);
    articles = articles.filter((a) => only.includes(a.slug));
  }

  // Sanity: every slug used by the articles' internal links must be stable.
  for (const a of articles) if (slugify(a.slug) !== a.slug) throw new Error(`bad slug ${a.slug}`);

  await mkdir(COVER_DIR, { recursive: true });
  for (const a of articles) {
    const credit = CREDITS[a.slug];
    if (!credit) throw new Error(`no cover photo for ${a.slug} (run migration/fetch-blog-photos.mjs)`);
    // Versioned name: /img is browser-cached for a week (next.config.mjs).
    const file = `${a.slug}-v4.jpg`;
    await makeCover(path.join(COVER_DIR, file), {
      ...a.cover,
      photo: { file: path.join(PHOTO_DIR, credit.file), position: PHOTO_POSITION[a.slug] },
    });
    a.cover_image = `/img/blog/${file}`;
    a.content = `${a.content.trim()}\n\n${photoCredit(credit)}`;
    console.log(`Cover: public/img/blog/${file}`);
  }

  if (process.argv.includes('--dry-run')) {
    console.log(`Dry run: ${articles.length} articles built, database untouched.`);
    return;
  }

  for (const slug of only ? [] : OLD_SLUGS) {
    const res = await pool.query(`delete from posts where doc @> $1::jsonb`, [JSON.stringify({ slug })]);
    if (res.rowCount) console.log(`Removed: /blog/${slug}`);
  }
  for (const a of articles) await upsert(a);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
