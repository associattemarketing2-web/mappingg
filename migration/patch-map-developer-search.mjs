// node migration/patch-map-developer-search.mjs [--check]
//
// Map search by developer (29 Nov 2026): the search box on the public map (public/legacy/public-map.json,
// also the home page's embedded map) matched only project name, location, configuration and areas.
//   - typing a developer ("kolte", "Kolte Patil", "lodha") now filters the map to that developer's projects;
//   - the suggestions list offers each developer once (type "Developer"), so "KOLTE-PATIL DEVELOPERS LIMITED"
//     and "Kolte Patil Developers" show as one "Kolte Patil Developers" entry that selects all of them;
//   - matching ignores case, hyphens and punctuation ("kolte patil" finds "KOLTE-PATIL …");
//   - the placeholder mentions developers.
//
// Idempotent: running it again on a patched file changes nothing.

import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'public/legacy/public-map.json';
const MARK = 'mgDeveloperSearch';
const check = process.argv.includes('--check');

const j = JSON.parse(readFileSync(FILE, 'utf8'));
const idx = j.scripts.findIndex((s) => s.code && s.code.includes('function buildSearchSuggestions()'));
if (idx < 0) throw new Error('buildSearchSuggestions() not found in the map script');
let code = j.scripts[idx].code;

if (code.includes(MARK)) {
  console.log('[patch-map-developer-search] already applied — nothing to do');
  process.exit(0);
}

function swap(from, to) {
  const n = code.split(from).length - 1;
  if (n !== 1) throw new Error(`expected 1 match, found ${n}: ${from.slice(0, 80)}`);
  code = code.replace(from, () => to);
}

// 1. Helpers: punctuation-blind text and a developer's brand ("KOLTE-PATIL DEVELOPERS LIMITED" → "kolte patil").
swap(
  `  function buildSearchSuggestions(){`,
  `  // ${MARK}: developer search helpers.
  const searchNorm = (s)=> String(s || '').toLowerCase().replace(/[^a-z0-9.]+/g, ' ').trim();
  const DEV_SUFFIX = /\\b(private|pvt|limited|ltd|llp|inc|co|company|developers?|developments?|builders?|constructions?|infrastructures?|infra|projects?|properties|realty|realtors|estates?|real estate|group|corp|corporation|homes|spaces|lifespaces|ventures?|promoters?|m s)\\b/g;
  const devBrand = (s)=> searchNorm(s).replace(DEV_SUFFIX, ' ').replace(/\\s+/g, ' ').trim();
  const prettyName = (s)=> s === s.toUpperCase() ? s.toLowerCase().replace(/\\b[a-z]/g, c=> c.toUpperCase()) : s;

  function buildSearchSuggestions(){`,
);

// 2. One "Developer" suggestion per brand; its label is the spelling most projects use.
swap(
  `    knownAreas.forEach(area=>{
      const key = area.label.toLowerCase();`,
  `    const devs = new Map(); // brand -> { names: Map(name -> count), count }
    pins.forEach(pin=>{
      const name = String(pin.developer || '').trim();
      const brand = devBrand(name);
      if(!name || brand.length < 2) return;
      const d = devs.get(brand) || { names: new Map(), count: 0 };
      d.names.set(name, (d.names.get(name) || 0) + 1);
      d.count++;
      devs.set(brand, d);
    });
    devs.forEach((d, brand)=>{
      // Prefer the most used spelling, and a mixed-case one over ALL CAPS.
      const best = [...d.names.entries()].sort((a, b)=> (b[1] + (b[0] !== b[0].toUpperCase() ? 1000 : 0)) - (a[1] + (a[0] !== a[0].toUpperCase() ? 1000 : 0)))[0][0];
      const label = prettyName(best);
      const key = label.toLowerCase();
      if(!seen.has(key) || seen.get(key).type !== 'Project'){
        seen.set(key, { label, type: 'Developer', brand, count: d.count, match: searchNorm([...d.names.keys()].join(' ')) });
      }
    });
    knownAreas.forEach(area=>{
      const key = area.label.toLowerCase();`,
);

// 3. Picking a developer shows all of that developer's projects.
swap(
  `    if(s.type === 'Area' && s.area){ focusArea(s.area); return; }
    applySearchFilter(s.label);`,
  `    if(s.type === 'Area' && s.area){ focusArea(s.area); return; }
    if(s.type === 'Developer'){ applySearchFilter(s.brand, true); return; }
    applySearchFilter(s.label);`,
);

// 4. Free-text filter also matches the developer, ignoring punctuation.
swap(
  `  function applySearchFilter(rawQ){
    const q = rawQ.trim().toLowerCase();

    if(q.length >= 3){`,
  `  function applySearchFilter(rawQ, byDeveloper){
    const q = rawQ.trim().toLowerCase();
    const nq = searchNorm(q);

    if(q.length >= 3 && !byDeveloper){`,
);
swap(
  `      const haystack = [pin.title, pin.location, pin.configuration, pin.sqft, pin.whats_available]
        .filter(Boolean).join(' ').toLowerCase();
      const isMatch = !q || haystack.includes(q);`,
  `      const haystack = [pin.title, pin.location, pin.configuration, pin.sqft, pin.whats_available, pin.developer]
        .filter(Boolean).join(' ').toLowerCase();
      const isMatch = !q || (byDeveloper ? devBrand(pin.developer) === q
        : haystack.includes(q) || (nq && searchNorm(haystack).includes(nq)));`,
);

// 5. Suggestions: developers match on any spelling; show how many projects each has.
swap(
  `    const matches = searchSuggestionsData
      .filter(s => s.label.toLowerCase().includes(q))
      .slice(0, 8);`,
  `    const nq = searchNorm(q);
    const all = searchSuggestionsData
      .filter(s => s.label.toLowerCase().includes(q) || (nq && searchNorm(s.label).includes(nq)) || (s.match && nq && s.match.includes(nq)));
    // Developers first (a few), so a builder's name is never pushed out by its own project names.
    const devHits = all.filter(s => s.type === 'Developer').sort((a, b)=> b.count - a.count).slice(0, 3);
    const matches = [...devHits, ...all.filter(s => s.type !== 'Developer')].slice(0, 8);`,
);
swap(
  '`<div class="suggestion-item" data-i="${i}"><span>${escapeHtml(s.label)}</span><span class="sg-type">${escapeHtml(s.type)}</span></div>`',
  '`<div class="suggestion-item" data-i="${i}"><span>${escapeHtml(s.label)}</span><span class="sg-type">${escapeHtml(s.type === \'Developer\' ? `Developer · ${s.count} project${s.count === 1 ? \'\' : \'s\'}` : s.type)}</span></div>`',
);

// 6. Placeholders.
swap(`searchInputEl.placeholder = '🔍 Search projects';`, `searchInputEl.placeholder = '🔍 Search projects, developers';`);
const OLD_PH = 'placeholder="📍 Where do you want to buy? Try Mundhwa, Kharadi…"';
if (!j.bodyHtml.includes(OLD_PH)) throw new Error('search placeholder not found in bodyHtml');
j.bodyHtml = j.bodyHtml.replace(OLD_PH, 'placeholder="📍 Search area, project or developer — try Kharadi, Kolte Patil…"');

j.scripts[idx].code = code;
if (check) { console.log('[patch-map-developer-search] would apply cleanly'); process.exit(0); }
writeFileSync(FILE, JSON.stringify(j));
console.log('[patch-map-developer-search] applied');
