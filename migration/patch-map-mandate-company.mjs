// node migration/patch-map-mandate-company.mjs [--check]
//
// Mandate company on the live map, shown like the green certification (IGBC…) (1 Dec 2026):
// the team sets it per project in the project form (Project basics → Mandate company); it is
// synced onto the map pin (pins.mandate_company). On the public map
// (public/legacy/public-map.json):
//   - the pin card shows a "Mandate: <company>" row under the green-certification row;
//   - the project details panel shows it as a chip beside the status / type / green chips.
// The pin list now loads `mandate_company` with the other light columns.
//
// Idempotent: running it again on a patched file changes nothing.

import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'public/legacy/public-map.json';
const MARK = 'mgMandateCompany';
const check = process.argv.includes('--check');

const j = JSON.parse(readFileSync(FILE, 'utf8'));
const idx = j.scripts.findIndex((s) => s.code && s.code.includes('function cardGreenRow(text){'));
if (idx < 0) throw new Error('cardGreenRow() not found in the map script');
let code = j.scripts[idx].code;

if (code.includes(MARK)) {
  console.log('[patch-map-mandate-company] already applied — nothing to do');
  process.exit(0);
}

function swap(from, to) {
  const n = code.split(from).length - 1;
  if (n !== 1) throw new Error(`expected 1 match, found ${n}: ${from.slice(0, 80)}`);
  code = code.replace(from, () => to);
}

// 1. Load it with the pins.
swap(`rera_number,image,brochure_image,brochure_url';`, `rera_number,image,brochure_image,brochure_url,mandate_company';`);

// 2. Pin card: a row like the green certification's.
swap(
  `  function cardGreenRow(text){`,
  `  // ${MARK}: the project's mandate (sales) company — a row on the card, a chip in the details.
  const MANDATE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12l4-4 4 2 3-2 7 5-4 4-3-2-3 3-4-3z"/><path d="M7 8l3 3"/></svg>';
  const pinMandate = (pin)=> String((pin && pin.mandate_company) || '').trim();
  function cardMandateRow(pin){
    const m = pinMandate(pin);
    return m ? '<div class="tc-field tc-green-row"><span class="tc-green tc-mandate" style="background:#eef3fb;color:#1f4f8a" title="Mandate company: ' + escapeHtml(m) + '">' + MANDATE_ICON + '<span>Mandate: ' + escapeHtml(m) + '</span></span></div>' : '';
  }
  function cardGreenRow(text){`,
);
swap(
  '<div class="tc-head">${titleHtml}${headFieldsHtml}${cardGreenRow(cardGreen(pin))}</div>',
  '<div class="tc-head">${titleHtml}${headFieldsHtml}${cardGreenRow(cardGreen(pin))}${cardMandateRow(pin)}</div>',
);

// 3. Details panel: a chip after the green one.
swap(
  `logo: pin.image || '', green: pinGreen(pin) || textGreen(pin.description, pin.key_usp, pin.whats_available),`,
  `logo: pin.image || '', green: pinGreen(pin) || textGreen(pin.description, pin.key_usp, pin.whats_available), mandate: pinMandate(pin),`,
);
swap(
  `(d.green ? '<span class="dp3-green" title="' + esc(d.green) + '">' + DP_ICON.leaf + '<span>' + esc(d.green) + '</span></span>' : '') + '</div>'`,
  `(d.green ? '<span class="dp3-green" title="' + esc(d.green) + '">' + DP_ICON.leaf + '<span>' + esc(d.green) + '</span></span>' : '')
      +     (d.mandate ? '<span class="dp3-green dp3-mandate" style="background:#eef3fb;color:#1f4f8a" title="Mandate company: ' + esc(d.mandate) + '">' + MANDATE_ICON + '<span>Mandate: ' + esc(d.mandate) + '</span></span>' : '') + '</div>'`,
);

j.scripts[idx].code = code;
if (check) { console.log('[patch-map-mandate-company] would apply cleanly'); process.exit(0); }
writeFileSync(FILE, JSON.stringify(j));
console.log('[patch-map-mandate-company] applied');
