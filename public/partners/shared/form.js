// Renders project fields as a form. Used by the builder page and the admin review screen.
import { FIELDS, GROUPS, optionsFor } from './fields.js';
import { esc, h, $, $$, parseLatLng, isShortMapsLink, resolveMapsLink, fileNameFromPath, getConfig, toast } from './lib.js';
import { phoneFieldHtml, wirePhoneField, isValidPhone } from './phone.js';

/** A number field's value as a number: commas dropped, a trailing unit word allowed ("2.5 acres" → 2.5). NaN if not a number. */
function numOf(v) {
  const t = String(v ?? '').replace(/,/g, '').trim();
  if (t === '') return NaN;
  if (!isNaN(Number(t))) return Number(t);
  const m = t.match(/^(\d+(?:\.\d+)?)\s*[^\d]*$/);
  return m ? Number(m[1]) : NaN;
}

/**
 * @param {HTMLElement} root
 * @param {object} opts
 *   values        submission object
 *   audience      'builder' | 'admin'   (admin shows builder + admin fields)
 *   readOnly      boolean
 *   flags         {key: {note}}  shown to the builder as "needs a fix"
 *   flaggable     boolean (admin) — show Flag buttons
 *   previousFlags {key: {note}}  (admin) fields flagged in the last round
 *   upload        async (file, key) => storage path
 *   preview       async (path) => url | null
 *   client        supabase client (for short maps links)
 *   onChange      () => void
 */
export function createForm(root, opts) {
  const state = {
    values: structuredClone(opts.values || {}),
    flags: structuredClone(opts.flags || {}),
    notPublic: structuredClone((opts.values && opts.values.not_public) || {}),
    localPreviews: {},
    // Choices loaded from the server for a column's dropdown (setOptions), and redraws.
    extraOptions: {},
    redraw: {},
    map: null,
    marker: null
  };
  const fields = FIELDS.filter(f => opts.audience === 'admin' || f.audience === 'builder');
  const groupKeys = [...new Set(fields.map(f => f.group))];

  root.innerHTML = '';
  root.classList.add('pform');
  if (opts.readOnly) root.classList.add('readonly');

  for (const g of groupKeys) {
    const meta = GROUPS[g];
    const sec = h(`<section class="card form-section" data-group="${g}">
      <header class="section-head">
        <h2>${esc(meta.title)}</h2>
        ${opts.audience === 'admin' && meta.audience === 'admin' ? '<span class="pill">Mappingg team only</span>' : ''}
      </header>
      <div class="grid"></div></section>`);
    const grid = $('.grid', sec);
    for (const f of fields.filter(x => x.group === g)) grid.appendChild(renderField(f));
    root.appendChild(sec);
  }

  function changed() { opts.onChange && opts.onChange(); }

  function wrap(f, inner, wide = false) {
    const flag = state.flags[f.key];
    const prev = opts.previousFlags && opts.previousFlags[f.key];
    const req = f.required ? '<span class="req" title="Required">*</span>' : '';
    const el = h(`<div class="field ${wide ? 'wide' : ''} ${flag ? 'flagged' : ''}" data-key="${f.key}">
      <div class="field-top">
        <label class="field-label" for="f_${f.key}">${esc(f.label)} ${req}</label>
        <span class="field-btns">${opts.audience === 'admin' && !opts.readOnly && f.notPublic ? `<button type="button" class="flag-btn np-btn" title="Mark as not publicly available (counts as done in the score)" aria-pressed="${state.notPublic[f.key] ? 'true' : 'false'}">${state.notPublic[f.key] ? '✓ Not public' : 'Not public'}</button>` : ''}
        ${opts.flaggable && f.audience === 'builder' ? `<button type="button" class="flag-btn" title="Flag this field for the builder" aria-pressed="${flag ? 'true' : 'false'}">⚑ ${flag ? 'Flagged' : 'Flag'}</button>` : ''}</span>
      </div>
      <div class="field-body"></div>
      ${f.help && !opts.readOnly ? `<p class="help">${esc(f.help)}</p>` : ''}
      <div class="flag-note-wrap"></div>
      <p class="np-msg"${state.notPublic[f.key] ? '' : ' hidden'}>${esc(npText(state.notPublic[f.key]))}</p>
      ${prev && !flag ? `<p class="prev-flag">Flagged last round: “${esc(prev.note)}” — check the fix</p>` : ''}
    </div>`);
    $('.field-body', el).appendChild(inner);
    renderFlagNote(el, f);
    const npBtn = $('.np-btn', el);
    if (npBtn) npBtn.addEventListener('click', () => {
      if (state.notPublic[f.key]) delete state.notPublic[f.key];
      else state.notPublic[f.key] = { at: new Date().toISOString().slice(0, 10), note: 'Checked by the Mappingg team' };
      const on = !!state.notPublic[f.key];
      npBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      npBtn.textContent = on ? '✓ Not public' : 'Not public';
      const msg = $('.np-msg', el); msg.hidden = !on; msg.textContent = npText(state.notPublic[f.key]);
      changed();
    });
    const btn = $('.flag-btn:not(.np-btn)', el);
    if (btn) btn.addEventListener('click', () => {
      if (state.flags[f.key]) delete state.flags[f.key];
      else state.flags[f.key] = { note: '', at: new Date().toISOString() };
      el.classList.toggle('flagged', !!state.flags[f.key]);
      btn.setAttribute('aria-pressed', state.flags[f.key] ? 'true' : 'false');
      btn.textContent = state.flags[f.key] ? '⚑ Flagged' : '⚑ Flag';
      renderFlagNote(el, f);
      if (state.flags[f.key]) $('.flag-note', el)?.focus();
      changed();
    });
    return el;
  }

  function npText(np) { return np ? `Not publicly available — ${np.note || 'checked'}${np.at ? ` (${np.at})` : ''}` : ''; }

  function renderFlagNote(el, f) {
    const box = $('.flag-note-wrap', el);
    box.innerHTML = '';
    const flag = state.flags[f.key];
    if (!flag) return;
    if (opts.flaggable) {
      const inp = h(`<input class="input flag-note" placeholder="What should the builder fix?" value="${esc(flag.note)}">`);
      inp.addEventListener('input', () => { flag.note = inp.value; changed(); });
      box.appendChild(inp);
    } else {
      box.appendChild(h(`<p class="flag-msg"><strong>Please fix:</strong> ${esc(flag.note || 'The Mappingg team flagged this field.')}</p>`));
    }
  }

  function renderField(f) {
    const v = state.values[f.key];
    const dis = opts.readOnly ? 'disabled' : '';
    switch (f.type) {
      case 'text': case 'url': case 'date': case 'month': {
        const type = f.type === 'text' ? 'text' : f.type;
        const inp = h(`<input class="input" id="f_${f.key}" type="${type}" ${dis} value="${esc(v ?? '')}" ${f.suggest ? `list="dl_${f.key}" autocomplete="off"` : ''} ${f.type === 'month' ? 'placeholder="YYYY-MM"' : ''} ${f.type === 'url' ? 'placeholder="https://"' : ''}>`);
        inp.addEventListener('input', () => { state.values[f.key] = inp.value; changed(); });
        if (f.key === 'google_maps_link') inp.addEventListener('change', () => fillPinFromLink(inp.value, true));
        const el = wrap(f, inp, f.type === 'url');
        // Suggestions (filled by the page, e.g. known mandate companies) so the same name is reused.
        if (f.suggest) $('.field-body', el).appendChild(h(`<datalist id="dl_${f.key}"></datalist>`));
        return el;
      }
      case 'phone': {
        // Country code (default +91) + exactly 10 digits.
        const box = h(phoneFieldHtml('', v, { id: `f_${f.key}`, disabled: !!opts.readOnly }));
        wirePhoneField(box, (val) => { state.values[f.key] = val; changed(); });
        return wrap(f, box);
      }
      case 'number': {
        const inp = h(`<input class="input" id="f_${f.key}" type="text" inputmode="decimal" ${dis} value="${esc(v ?? '')}">`);
        inp.addEventListener('input', () => {
          state.values[f.key] = inp.value;
          inp.classList.toggle('invalid', inp.value.trim() !== '' && isNaN(numOf(inp.value)));
          changed();
        });
        // "2.5 acres" → "2.5" when leaving the box.
        inp.addEventListener('blur', () => {
          const n = numOf(inp.value);
          if (!isNaN(n) && String(n) !== inp.value.trim()) { inp.value = String(n); state.values[f.key] = inp.value; inp.classList.remove('invalid'); changed(); }
        });
        return wrap(f, inp);
      }
      case 'textarea': {
        const inp = h(`<textarea class="input" id="f_${f.key}" rows="${f.maxLines || 3}" ${dis}>${esc(v ?? '')}</textarea>`);
        inp.addEventListener('input', () => { state.values[f.key] = inp.value; changed(); });
        return wrap(f, inp, true);
      }
      case 'select': {
        const opts2 = optionsFor(f);
        const cur = v ?? '';
        const extra = cur && !opts2.includes(cur) ? `<option selected>${esc(cur)}</option>` : '';
        const sel = h(`<select class="input" id="f_${f.key}" ${dis}><option value="">Select…</option>${extra}${opts2.map(o => `<option ${o === cur ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`);
        sel.addEventListener('change', () => { state.values[f.key] = sel.value; changed(); });
        return wrap(f, sel);
      }
      case 'checkbox': {
        const lab = h(`<label class="check"><input type="checkbox" id="f_${f.key}" ${v ? 'checked' : ''} ${dis}><span>Yes</span></label>`);
        $('input', lab).addEventListener('change', e => { state.values[f.key] = e.target.checked; changed(); });
        return wrap(f, lab);
      }
      case 'multiselect': {
        const cur = new Set(v || []);
        const all = [...new Set([...optionsFor(f), ...cur])];
        const box = h(`<div class="chips" id="f_${f.key}" role="group"></div>`);
        for (const o of all) {
          const c = h(`<button type="button" class="chip ${cur.has(o) ? 'on' : ''}" aria-pressed="${cur.has(o)}" ${dis}>${esc(o)}</button>`);
          c.addEventListener('click', () => {
            const set = new Set(state.values[f.key] || []);
            set.has(o) ? set.delete(o) : set.add(o);
            state.values[f.key] = all.filter(x => set.has(x));
            c.classList.toggle('on'); c.setAttribute('aria-pressed', set.has(o));
            changed();
          });
          box.appendChild(c);
        }
        return wrap(f, box, true);
      }
      case 'planrows': {
        // One row per payment plan: its type (a dropdown of the given types plus ones added
        // on other projects; "Other (new plan)…" names a new one, which then joins the
        // dropdown), its image (uploaded and saved at once) and optional details.
        const OTHER = '__other';
        const box = h(`<div class="kv rows"><div class="kv-rows"></div>${opts.readOnly ? '' : '<button type="button" class="btn ghost sm">+ Add a payment plan</button>'}</div>`);
        const rowsEl = $('.kv-rows', box);
        // Saved before these rows existed: start from the plan types picked then (f.legacyKey).
        if (!Array.isArray(state.values[f.key])) {
          const old = f.legacyKey && Array.isArray(state.values[f.legacyKey]) ? state.values[f.legacyKey] : [];
          state.values[f.key] = old.filter(Boolean).map(t => ({ type: String(t), details: '', image: null }));
        }
        const types = () => [...new Set([...(f.options || []), ...(state.extraOptions[f.key] || [])])];
        const learn = (t) => { // a new plan joins the dropdown right away
          const v = String(t || '').trim();
          if (v && !types().some(x => x.toLowerCase() === v.toLowerCase())) state.extraOptions[f.key] = [...(state.extraOptions[f.key] || []), v];
        };
        const draw = () => {
          rowsEl.innerHTML = '';
          if (!state.values[f.key].length && opts.readOnly) { rowsEl.innerHTML = '<span class="muted">—</span>'; return; }
          state.values[f.key].forEach((r, i) => {
            const known = types();
            const custom = r.type && !known.includes(r.type) ? `<option value="${esc(r.type)}" selected>${esc(r.type)}</option>` : '';
            const isPdf = /\.pdf$/i.test(r.image || '');
            const row = h(`<div class="kv-row rows-row pp-row">
              <div><select class="input" aria-label="Payment plan type" ${dis}><option value="">Choose a plan…</option>${known.map(o => `<option value="${esc(o)}" ${o === r.type ? 'selected' : ''}>${esc(o)}</option>`).join('')}${custom}${opts.readOnly ? '' : `<option value="${OTHER}">Other (new plan)…</option>`}</select>
                <input class="input pp-new" maxlength="60" placeholder="New plan name, e.g. 30:70" aria-label="New plan name" style="margin-top:6px" hidden></div>
              <input class="input pp-details" maxlength="300" aria-label="Details" placeholder="Details (optional), e.g. 10% booking, 90% possession" value="${esc(r.details || '')}" ${dis}>
              <div class="pp-img">${r.image
                ? `<span class="file-item" title="${esc(fileNameFromPath(r.image))}"><span class="thumb">${isPdf ? '<span class="pdf">PDF</span>' : '<span class="muted">…</span>'}</span>${opts.readOnly ? '' : '<button type="button" class="icon-btn pp-img-x" aria-label="Remove image">×</button>'}</span>`
                : (opts.readOnly ? '<span class="muted">No image</span>' : '<label class="btn ghost sm file-pick"><input type="file" accept="image/*,application/pdf" hidden>Upload image</label>')}
                <span class="file-progress muted"></span></div>
              ${opts.readOnly ? '' : '<button type="button" class="icon-btn pp-x" aria-label="Remove plan">×</button>'}
            </div>`);
            const sel = $('select', row), nameIn = $('.pp-new', row);
            sel.addEventListener('change', () => {
              if (sel.value === OTHER) { r.type = ''; nameIn.hidden = false; nameIn.focus(); }
              else { r.type = sel.value; nameIn.hidden = true; }
              changed();
            });
            const takeName = () => { const v = nameIn.value.replace(/\s+/g, ' ').trim(); if (!v) return; r.type = v; learn(v); draw(); changed(); };
            nameIn.addEventListener('input', () => { r.type = nameIn.value.replace(/\s+/g, ' ').trim(); changed(); });
            nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); takeName(); } });
            nameIn.addEventListener('blur', takeName);
            $('.pp-details', row).addEventListener('input', (e) => { r.details = e.target.value; changed(); });
            $('.pp-x', row)?.addEventListener('click', () => { state.values[f.key].splice(i, 1); draw(); changed(); opts.onFiles && opts.onFiles(f.key); });
            $('.pp-img-x', row)?.addEventListener('click', () => { r.image = null; draw(); changed(); opts.onFiles && opts.onFiles(f.key); });
            const fileIn = $('input[type=file]', row);
            fileIn?.addEventListener('change', async () => {
              const file = fileIn.files && fileIn.files[0];
              fileIn.value = '';
              if (!file) return;
              if (file.size > 25 * 1024 * 1024) { toast(`${file.name} is larger than 25 MB.`, 'bad'); return; }
              $('.file-progress', row).textContent = 'Uploading…';
              try {
                const path = await opts.upload(file, f.key);
                state.localPreviews[path] = URL.createObjectURL(file);
                r.image = path; draw(); changed();
                opts.onFiles && opts.onFiles(f.key); // saved straight away, like other uploads
              } catch (e) {
                $('.file-progress', row).textContent = '';
                toast(`Upload failed: ${e.message || e}`, 'bad');
              }
            });
            const item = $('.file-item', row);
            if (item && r.image) showPreview(item, r.image, isPdf);
            rowsEl.appendChild(row);
          });
        };
        $(':scope > button', box)?.addEventListener('click', () => { state.values[f.key].push({ type: '', details: '', image: null }); draw(); changed(); });
        state.redraw[f.key] = draw;
        draw();
        return wrap(f, box, true);
      }
      case 'tags': {
        const box = h(`<div class="tags"><div class="tag-list"></div>${opts.readOnly ? '' : `<div class="tag-add"><input class="input" id="f_${f.key}" placeholder="e.g. P52100012345"><button type="button" class="btn ghost sm">Add</button></div>`}</div>`);
        const list = $('.tag-list', box);
        const draw = () => {
          list.innerHTML = '';
          (state.values[f.key] || []).forEach((t, i) => {
            const chip = h(`<span class="tag">${esc(t)}${opts.readOnly ? '' : '<button type="button" aria-label="Remove">×</button>'}</span>`);
            $('button', chip)?.addEventListener('click', () => { state.values[f.key].splice(i, 1); draw(); changed(); });
            list.appendChild(chip);
          });
          if (!(state.values[f.key] || []).length && opts.readOnly) list.innerHTML = '<span class="muted">—</span>';
        };
        const inp = $('input', box);
        const add = () => {
          const parts = inp.value.split(/[,;\n]/).map(x => x.trim().toUpperCase()).filter(Boolean);
          if (!parts.length) return;
          state.values[f.key] = [...new Set([...(state.values[f.key] || []), ...parts])];
          inp.value = ''; draw(); changed();
        };
        if (inp) {
          $('button', box.querySelector('.tag-add')).addEventListener('click', add);
          inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
          inp.addEventListener('blur', add);
        }
        draw();
        return wrap(f, box, true);
      }
      case 'pin': return wrap(f, renderPin(), true);
      case 'file': case 'files': return wrap(f, renderFiles(f), true);
      case 'kv': {
        const box = h(`<div class="kv"><div class="kv-rows"></div>${opts.readOnly ? '' : '<button type="button" class="btn ghost sm">+ Add a detail</button>'}</div>`);
        const rows = $('.kv-rows', box);
        if (!Array.isArray(state.values[f.key])) state.values[f.key] = [];
        const draw = () => {
          rows.innerHTML = '';
          state.values[f.key].forEach((r, i) => {
            const row = h(`<div class="kv-row">
              <input class="input" placeholder="Label, e.g. Clubhouse size" value="${esc(r.label)}" ${dis}>
              <input class="input" placeholder="Value, e.g. 30,000 sq ft" value="${esc(r.value)}" ${dis}>
              ${opts.readOnly ? '' : '<button type="button" class="icon-btn" aria-label="Remove">×</button>'}</div>`);
            const [a, b] = $$('input', row);
            a.addEventListener('input', () => { r.label = a.value; changed(); });
            b.addEventListener('input', () => { r.value = b.value; changed(); });
            $('button', row)?.addEventListener('click', () => { state.values[f.key].splice(i, 1); draw(); changed(); });
            rows.appendChild(row);
          });
          if (!state.values[f.key].length && opts.readOnly) rows.innerHTML = '<span class="muted">—</span>';
        };
        $(':scope > button', box)?.addEventListener('click', () => { state.values[f.key].push({ label: '', value: '' }); draw(); changed(); });
        draw();
        return wrap(f, box, true);
      }
      case 'rows': {
        // A small table: one row per item, one input per column (f.columns).
        const cols = f.columns || [];
        // A column with options is a dropdown you can also type in (an <input> with a <datalist>).
        const listId = (c) => `dl_${f.key}_${c.key}`;
        const box = h(`<div class="kv rows"><div class="kv-rows"></div>${opts.readOnly ? '' : '<button type="button" class="btn ghost sm">+ Add a row</button>'}
          ${cols.filter(c => c.options).map(c => `<datalist id="${listId(c)}"></datalist>`).join('')}</div>`);
        const rows = $('.kv-rows', box);
        if (!Array.isArray(state.values[f.key])) state.values[f.key] = [];
        const fillLists = () => cols.filter(c => c.options).forEach(c => {
          const dl = $(`#${listId(c)}`, box);
          if (dl) dl.innerHTML = [...new Set([...c.options, ...(state.extraOptions[`${f.key}.${c.key}`] || [])])].map(o => `<option value="${esc(o)}"></option>`).join('');
        });
        state.redraw[f.key] = fillLists;
        fillLists();
        const draw = () => {
          rows.innerHTML = '';
          state.values[f.key].forEach((r, i) => {
            const row = h(`<div class="kv-row rows-row" style="grid-template-columns:repeat(${cols.length}, minmax(0, 1fr)) auto">
              ${cols.map(c => `<input class="input" aria-label="${esc(c.label)}" placeholder="${esc(c.placeholder || c.label)}" value="${esc(r[c.key])}" ${c.options ? `list="${listId(c)}" autocomplete="off"` : ''} ${dis}>`).join('')}
              ${opts.readOnly ? '' : '<button type="button" class="icon-btn" aria-label="Remove row">×</button>'}</div>`);
            $$('input', row).forEach((inp, k) => inp.addEventListener('input', () => { r[cols[k].key] = inp.value; changed(); }));
            $('button', row)?.addEventListener('click', () => { state.values[f.key].splice(i, 1); draw(); changed(); });
            rows.appendChild(row);
          });
          if (!state.values[f.key].length && opts.readOnly) rows.innerHTML = '<span class="muted">—</span>';
        };
        $(':scope > button', box)?.addEventListener('click', () => {
          state.values[f.key].push(Object.fromEntries(cols.map(c => [c.key, ''])));
          draw(); changed();
        });
        draw();
        return wrap(f, box, true);
      }
      default:
        return wrap(f, h('<span class="muted">Unsupported field</span>'));
    }
  }

  // ---------- Map pin ----------
  function renderPin() {
    const v = state.values;
    const box = h(`<div class="pin">
      <div class="pin-row">
        <label>Latitude <input class="input" data-pin="lat" inputmode="decimal" value="${esc(v.lat ?? '')}" ${opts.readOnly ? 'disabled' : ''}></label>
        <label>Longitude <input class="input" data-pin="lng" inputmode="decimal" value="${esc(v.lng ?? '')}" ${opts.readOnly ? 'disabled' : ''}></label>
        ${opts.readOnly ? '' : '<button type="button" class="btn ghost sm" data-pin="read">Read pin from Maps link</button>'}
        ${v.lat != null && v.lng != null ? `<a class="btn ghost sm" target="_blank" rel="noopener" href="https://www.google.com/maps?q=${v.lat},${v.lng}">Open in Google Maps ↗</a>` : ''}
      </div>
      <p class="pin-status muted"></p>
      <div class="pin-map" aria-label="Map. Tap to place the project pin."></div>
    </div>`);
    const lat = $('[data-pin=lat]', box), lng = $('[data-pin=lng]', box);
    const upd = () => {
      const a = parseFloat(lat.value), b = parseFloat(lng.value);
      state.values.lat = isNaN(a) ? null : a;
      state.values.lng = isNaN(b) ? null : b;
      placeMarker(); changed();
    };
    lat.addEventListener('change', upd); lng.addEventListener('change', upd);
    $('[data-pin=read]', box)?.addEventListener('click', () => fillPinFromLink(state.values.google_maps_link, false));
    // Map is created once visible (Leaflet needs a sized container)
    requestAnimationFrame(() => initMap($('.pin-map', box)));
    return box;
  }

  function initMap(el) {
    if (!window.L || !el) { if (el) el.innerHTML = '<p class="muted pad">Map could not load. Type the latitude and longitude instead.</p>'; return; }
    const c = getConfig();
    const has = state.values.lat != null && state.values.lng != null;
    const map = window.L.map(el, { scrollWheelZoom: false }).setView(
      has ? [state.values.lat, state.values.lng] : (c.defaultMapCenter || [20.59, 78.96]),
      has ? 15 : (c.defaultMapZoom || 5)
    );
    window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '&copy; OpenStreetMap contributors'
    }).addTo(map);
    state.map = map;
    if (!opts.readOnly) {
      map.on('click', e => setPin(e.latlng.lat, e.latlng.lng, 'Pin placed on the map.'));
    }
    placeMarker();
    setTimeout(() => map.invalidateSize(), 200);
  }

  function placeMarker() {
    if (!state.map || !window.L) return;
    const { lat, lng } = state.values;
    if (lat == null || lng == null) { if (state.marker) { state.marker.remove(); state.marker = null; } return; }
    if (!state.marker) {
      state.marker = window.L.marker([lat, lng], { draggable: !opts.readOnly }).addTo(state.map);
      state.marker.on('dragend', () => { const p = state.marker.getLatLng(); setPin(p.lat, p.lng, 'Pin moved.'); });
    } else state.marker.setLatLng([lat, lng]);
    state.map.setView([lat, lng], Math.max(state.map.getZoom(), 15));
  }

  function setPin(lat, lng, msg) {
    state.values.lat = +(+lat).toFixed(6);
    state.values.lng = +(+lng).toFixed(6);
    const box = $('.pin', root);
    if (box) {
      $('[data-pin=lat]', box).value = state.values.lat;
      $('[data-pin=lng]', box).value = state.values.lng;
      $('.pin-status', box).textContent = msg || '';
    }
    placeMarker(); changed();
  }

  async function fillPinFromLink(url, quiet) {
    const status = $('.pin-status', root);
    if (!url) { if (!quiet && status) status.textContent = 'Paste a Google Maps link first.'; return; }
    const direct = parseLatLng(url);
    if (direct) return setPin(direct.lat, direct.lng, 'Pin read from the Google Maps link. Check it on the map.');
    if (status) status.textContent = 'Reading the link…';
    const r = isShortMapsLink(url) ? await resolveMapsLink(opts.client, url) : null;
    if (r) return setPin(r.lat, r.lng, 'Pin read from the Google Maps link. Check it on the map.');
    if (status) status.textContent = 'We could not read a pin from this link. Please tap the map to place it — or leave it, our team will set it.';
  }

  // ---------- Files ----------
  function renderFiles(f) {
    const multi = f.type === 'files';
    const box = h(`<div class="files">
      <div class="file-list"></div>
      ${opts.readOnly ? '' : `<label class="btn ghost sm file-pick">
        <input type="file" accept="${f.accept}" ${multi ? 'multiple' : ''} hidden>
        ${multi ? (f.accept === 'image/*' ? '+ Add images' : '+ Add files') : 'Choose file'}</label>`}
      <span class="file-progress muted"></span>
    </div>`);
    const list = $('.file-list', box);
    const paths = () => multi ? (state.values[f.key] || []) : (state.values[f.key] ? [state.values[f.key]] : []);
    const draw = () => {
      list.innerHTML = '';
      const ps = paths();
      if (!ps.length) list.appendChild(h(`<span class="muted">${opts.readOnly ? '—' : 'No file yet'}</span>`));
      ps.forEach(p => {
        const isPdf = /\.pdf$/i.test(p);
        // Excel / CSV sheets: a label instead of a picture.
        const sheet = /\.(xlsx?|csv)$/i.exec(p);
        const item = h(`<div class="file-item" title="${esc(fileNameFromPath(p))}">
          <div class="thumb">${isPdf ? '<span class="pdf">PDF</span>' : sheet ? `<span class="pdf">${sheet[1].toUpperCase().slice(0, 3)}</span>` : '<span class="muted">…</span>'}</div>
          <span class="fname">${esc(fileNameFromPath(p))}</span>
          ${opts.readOnly ? '' : '<button type="button" class="icon-btn" aria-label="Remove file">×</button>'}
        </div>`);
        $('button', item)?.addEventListener('click', () => {
          if (multi) state.values[f.key] = paths().filter(x => x !== p); else state.values[f.key] = null;
          draw(); changed();
          opts.onFiles && opts.onFiles(f.key);
        });
        list.appendChild(item);
        if (!sheet) showPreview(item, p, isPdf);
      });
    };
    const input = $('input[type=file]', box);
    input?.addEventListener('change', async () => {
      const files = Array.from(input.files || []);
      input.value = '';
      if (!files.length) return;
      if (multi && paths().length + files.length > (f.max || 10)) { toast(`You can add up to ${f.max || 10} ${f.accept === 'image/*' ? 'images' : 'files'}.`, 'bad'); return; }
      const prog = $('.file-progress', box);
      let added = 0;
      for (const [i, file] of files.entries()) {
        if (file.size > 25 * 1024 * 1024) { toast(`${file.name} is larger than 25 MB.`, 'bad'); continue; }
        prog.textContent = `Uploading ${i + 1} of ${files.length}…`;
        try {
          const path = await opts.upload(file, f.key);
          state.localPreviews[path] = URL.createObjectURL(file);
          if (multi) state.values[f.key] = [...paths(), path]; else state.values[f.key] = path;
          draw(); changed();
          added++;
        } catch (e) {
          toast(`Upload failed: ${e.message || e}`, 'bad');
        }
      }
      prog.textContent = '';
      // e.g. the admin screen saves the form straight away, so an uploaded file is never lost.
      if (added && opts.onFiles) opts.onFiles(f.key);
    });
    draw();
    return box;
  }

  async function showPreview(item, path, isPdf) {
    let url = state.localPreviews[path];
    if (!url && opts.preview) url = await opts.preview(path);
    const thumb = $('.thumb', item);
    if (!url) { if (!isPdf) thumb.innerHTML = '<span class="ok-tick">✓</span>'; return; }
    if (isPdf) thumb.innerHTML = `<a href="${esc(url)}" target="_blank" rel="noopener" class="pdf">PDF</a>`;
    else thumb.innerHTML = `<a href="${esc(url)}" target="_blank" rel="noopener"><img src="${esc(url)}" alt="" loading="lazy"></a>`;
  }

  // ---------- Output ----------
  function getValues() {
    const out = {};
    for (const f of fields) {
      if (f.type === 'pin') { out.lat = state.values.lat ?? null; out.lng = state.values.lng ?? null; continue; }
      let v = state.values[f.key];
      if (f.type === 'number') {
        const t = String(v ?? '').replace(/,/g, '').trim();
        v = t === '' ? null : (isNaN(numOf(t)) ? t : numOf(t));
      } else if (['multiselect', 'tags', 'files'].includes(f.type)) v = Array.isArray(v) ? v : [];
      else if (f.type === 'kv') v = (Array.isArray(v) ? v : []).filter(r => (r.label || '').trim() || (r.value || '').trim());
      else if (f.type === 'rows') v = (Array.isArray(v) ? v : [])
        .map(r => Object.fromEntries((f.columns || []).map(c => [c.key, String(r[c.key] ?? '').trim()])))
        .filter(r => Object.values(r).some(Boolean));
      else if (f.type === 'planrows') v = (Array.isArray(v) ? v : [])
        .map(r => ({ type: String(r.type ?? '').replace(/\s+/g, ' ').trim(), details: String(r.details ?? '').trim(), image: r.image || null }))
        .filter(r => r.type || r.details || r.image);
      else if (f.type === 'checkbox') v = !!v;
      else if (typeof v === 'string') v = v.trim() === '' ? null : v.trim();
      else if (v === undefined) v = null;
      out[f.key] = v;
    }
    return out;
  }

  function getFlags() {
    const out = {};
    for (const [k, v] of Object.entries(state.flags)) out[k] = { note: (v.note || '').trim(), at: v.at || new Date().toISOString() };
    return out;
  }

  // Fields that would save a wrong value: non-numbers in number fields, and
  // phone numbers that aren't exactly 10 digits.
  function invalidFields() {
    const nums = fields.filter(f => f.type === 'number').filter(f => {
      const t = String(state.values[f.key] ?? '').trim();
      return t !== '' && isNaN(numOf(t));
    }).map(f => ({ key: f.key, label: f.label }));
    const phones = fields.filter(f => f.type === 'phone' && !isValidPhone(state.values[f.key])).map(f => ({ key: f.key, label: `${f.label} (10 digits)` }));
    return [...nums, ...phones];
  }
  function invalidNumbers() { return invalidFields().map(x => x.label); }

  function focusField(key) {
    const el = $(`.field[data-key="${key}"]`, root);
    if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); $('input,select,textarea', el)?.focus({ preventScroll: true }); }
  }

  // Set a simple (text/date/select/checkbox) field from outside the form
  function setValue(key, v) {
    state.values[key] = v;
    const el = $(`#f_${key}`, root);
    if (el) { if (el.type === 'checkbox') el.checked = !!v; else el.value = v ?? ''; }
    changed();
  }

  function getNotPublic() { return structuredClone(state.notPublic); }

  /** More choices for a rows field's dropdown column (e.g. payment plan types used on other projects). */
  function setOptions(key, list) { // key: "<field>.<column>", e.g. "payment_plans.type"
    state.extraOptions[key] = (Array.isArray(list) ? list : []).map(x => String(x || '').trim()).filter(Boolean);
    const redraw = state.redraw[key.split('.')[0]];
    if (redraw) redraw();
  }

  return { getValues, getFlags, getNotPublic, invalidNumbers, invalidFields, focusField, setValue, setOptions, state };
}
