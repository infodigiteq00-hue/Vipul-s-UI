// Schema-driven forms, record editing sheet, attachments, signature pad, and the standard list page.
import { api } from './api.js';
import { html, raw, esc, on, icon, entities, sheet, btn, toast, fail, table, cols, header, empty, loading, errorBox, fmtDateTime } from './ui.js';
import { isStored } from '/shared/schema.js';
import { can } from '/shared/roles.js';

/** Filled by main.js after sign-in: { user, modules, company } */
export const session = {};
export const allowed = entityName => can(session.user, entities[entityName].module);
export const isAdmin = () => session.user?.role === 'admin';

/** Last table column: Edit (needs write access) and Delete (admin only). Wire with rowActions(). */
export const actionsCol = entityName => ({
  key: '_actions', label: '', align: 'right',
  fmt: () => html`<span class="row-actions">${allowed(entityName) ? btn('', { act: 'row-edit', icon: 'edit', kind: 'plain', title: 'Edit' }) : ''}${isAdmin() ? btn('', { act: 'row-delete', icon: 'trash', kind: 'plain', title: 'Delete (admin only)' }) : ''}</span>`,
});
/** True when a click came from a row's Edit/Delete buttons — row-level click handlers should ignore it. */
export const inRowAction = ev => !!ev.target.closest('[data-act^=row-]');
/** Makes actionsCol() buttons work on any table inside el; reload() refreshes the list after a change. */
export function rowActions(el, entityName, { fixed = {}, reload }) {
  const e = entities[entityName], idOf = b => +b.closest('tr').dataset.id;
  on(el, 'click', '[data-act=row-edit]', (ev, b) => editRecord(entityName, idOf(b), { fixed, onSaved: reload }));
  on(el, 'click', '[data-act=row-delete]', async (ev, b) => {
    if (!confirm(`Delete this ${e.label.toLowerCase()}? This can’t be undone.`)) return;
    try { await api.remove(entityName, idOf(b)); toast(`${e.label} deleted`); reload(); } catch (x) { fail(x); }
  });
}

// ---------- fields
function control(f, v, data, disabled) {
  const dis = raw(disabled ? 'disabled' : '');
  const req = raw(f.required ? 'required' : '');
  const name = f.key;
  switch (f.type) {
    case 'textarea': return html`<textarea name="${name}" rows="3" ${dis} ${req}>${v ?? ''}</textarea>`;
    case 'int': case 'number': case 'percent':
      return html`<input type="number" step="${f.type === 'int' ? 1 : 'any'}" name="${name}" value="${v ?? ''}" ${dis} ${req}>`;
    case 'money': return html`<div class="adorn"><span>₹</span><input type="number" step="any" name="${name}" value="${v ?? ''}" ${dis} ${req}></div>`;
    case 'date': return html`<input type="date" name="${name}" value="${v ?? ''}" ${dis} ${req}>`;
    case 'datetime': return html`<input type="datetime-local" name="${name}" value="${v ? String(v).replace(' ', 'T').slice(0, 16) : ''}" ${dis}>`;
    case 'bool': return html`<input type="checkbox" role="switch" name="${name}" ${raw(+v ? 'checked' : '')} ${dis}>`;
    case 'enum': return html`<select name="${name}" ${dis} ${req}>
      ${f.required && v != null ? '' : html`<option value="">—</option>`}
      ${f.options.map(o => html`<option value="${o}" ${raw(o === v ? 'selected' : '')}>${f.labels?.[o] ?? o}</option>`)}</select>`;
    case 'ref': return html`<select name="${name}" data-ref="${f.ref}" data-where="${JSON.stringify(f.where ?? {})}" data-filter-by="${f.filterBy ?? ''}" ${dis} ${req}>
      <option value="">—</option>
      ${v != null ? html`<option value="${v}" selected>${data._ref?.[name] ?? `#${v}`}</option>` : ''}</select>`;
    case 'files': return f.signature
      ? html`<div class="sig" data-sig="${name}"><canvas width="520" height="160"></canvas>${disabled ? '' : btn('Clear', { act: 'sig-clear', kind: 'plain' })}<div class="file-list" data-files="${name}"></div></div>`
      : html`<div class="file-field"><div class="file-list" data-files="${name}"></div>${disabled ? '' : html`<input type="file" multiple data-upload="${name}">`}</div>`;
    default: return html`<input type="text" name="${name}" value="${v ?? ''}" ${dis} ${req}>`;
  }
}

/**
 * Field grid for a form. opts.keys limits/orders fields; opts.fixed hides fields whose value is preset;
 * opts.disabled: true disables everything (view-only).
 */
export function fields(entityName, data = {}, { keys, fixed = {}, disabled } = {}) {
  const e = entities[entityName];
  return html`<div class="form-grid">${(keys ?? Object.keys(e.fields)).map(k => {
    const f = e.fields[k];
    if (!f || f.hidden || k in fixed) return '';
    const off = disabled || f.readonly;
    const wide = f.full || f.type === 'textarea' || f.type === 'files';
    const tag = raw(f.type === 'files' ? 'div' : 'label'); // a <label> would forward clicks to the file list's buttons
    return html`<${tag} class="field ${wide ? 'full' : ''} ${f.type === 'bool' ? 'switch-row' : ''}" data-key="${k}" ${raw(f.show && !f.show(data) ? 'hidden' : '')}>
      <span class="lbl">${f.label}${f.required ? html`<i>*</i>` : ''}</span>
      ${control(f, data[k], data, off)}
      ${f.help ? html`<small>${f.help}</small>` : ''}
    </${tag}>`;
  })}</div>`;
}

/** Values of every stored field present in the form ('' → null, switches → 1/0). */
export function readForm(form, entityName) {
  const e = entities[entityName], out = {};
  for (const f of Object.values(e.fields)) {
    const el = form.elements[f.key];
    if (!el || !isStored(f) || el.disabled) continue;
    out[f.key] = f.type === 'bool' ? (el.checked ? 1 : 0) : el.value === '' ? null : el.value;
  }
  return out;
}

/** Makes a rendered form live: ref options, show/calc rules, file lists, signature pads. Returns { pending() } for uploads. */
export function wire(form, entityName, record = {}, fixed = {}) {
  const e = entities[entityName];
  const value = k => (k in fixed ? fixed[k] : form.elements[k]?.value || record[k]);

  async function loadRef(sel) {
    const by = sel.dataset.filterBy;
    const params = { ...JSON.parse(sel.dataset.where || '{}') };
    if (by) { const v = value(by); if (!v) { sel.innerHTML = '<option value="">— choose ' + esc(e.fields[by]?.label ?? by) + ' first —</option>'; return; } params[by] = v; }
    if (sel.dataset.ref === 'users') params.active = 1;
    try {
      const opts = await api.options(sel.dataset.ref, params);
      const current = String(sel.dataset.want || sel.value); // read after the fetch: autofill may have set it meanwhile
      delete sel.dataset.want;
      sel.innerHTML = esc(html`<option value="">—</option>${opts.map(o => html`<option value="${o.id}" ${raw(String(o.id) === current ? 'selected' : '')}>${o.label}${o.code && o.label !== o.code ? ` · ${o.code}` : ''}</option>`)}`);
      if (current && !opts.some(o => String(o.id) === current)) sel.value = '';
    } catch (x) { fail(x); }
  }
  form.querySelectorAll('select[data-ref]').forEach(loadRef);

  const refresh = changed => {
    const data = { ...record, ...fixed, ...readForm(form, entityName) };
    for (const f of Object.values(e.fields)) {
      const box = form.querySelector(`[data-key="${f.key}"]`);
      if (f.show && box) box.hidden = !f.show(data);
      if (f.calc && form.elements[f.key]) {
        const v = f.calc(data);
        const el = form.elements[f.key];
        if (el.type === 'checkbox') el.checked = !!+v; else el.value = v ?? '';
      }
    }
    if (changed) form.querySelectorAll(`select[data-filter-by="${changed}"]`).forEach(loadRef);
  };
  form.addEventListener('input', ev => refresh(ev.target.name));

  if (record.id) for (const box of form.querySelectorAll('[data-files]')) renderFiles(box, entityName, record.id, box.dataset.files, !allowed(entityName));
  const pads = [...form.querySelectorAll('[data-sig]')].map(signaturePad);

  return {
    /** Upload chosen files / drawn signatures for record id. */
    async upload(id) {
      const jobs = [];
      for (const input of form.querySelectorAll('input[data-upload]')) for (const file of input.files) jobs.push(api.upload(file, { entity: entityName, record_id: id, category: input.dataset.upload }));
      for (const p of pads) { const blob = await p.blob(); if (blob) jobs.push(api.upload(blob, { entity: entityName, record_id: id, category: p.key, name: 'signature.png' })); }
      await Promise.all(jobs);
      return jobs.length;
    },
  };
}

// ---------- attachments
async function renderFiles(box, entity, record_id, category, readOnly) {
  try {
    const { rows } = await api.files({ entity, record_id, category });
    box.innerHTML = esc(rows.map(d => html`<div class="file" data-doc="${d.id}">
      ${/^image\//.test(d.mime) ? html`<img src="${api.fileUrl(d.id)}" alt="" loading="lazy">` : icon('paperclip', 15)}
      <a href="${api.fileUrl(d.id)}" target="_blank" rel="noopener">${d.name}</a>
      <span class="muted">${fmtDateTime(d.created_at)}</span>
      ${readOnly ? '' : btn('', { act: 'del-doc', icon: 'trash', kind: 'plain', title: 'Remove file' })}</div>`));
  } catch (x) { box.textContent = x.message; }
}
document.addEventListener('click', async e => {
  const b = e.target.closest?.('[data-act=del-doc]');
  if (!b) return;
  e.preventDefault();
  const row = b.closest('[data-doc]');
  if (!confirm('Remove this file?')) return;
  try { await api.del(`/api/files/${row.dataset.doc}`); row.remove(); toast('File removed'); } catch (x) { fail(x); }
});

/**
 * Standalone uploader for detail pages: attachments(el, { entity, id, category, label }).
 * Without category it lists every file of the record (category shown) and uploads as 'other'.
 */
export function attachments(el, { entity, id, category, label = 'Attachments' }) {
  const ro = !allowed(entity);
  el.innerHTML = esc(html`<div class="attach">
    <div class="attach-head"><span class="lbl">${label}</span>${ro ? '' : html`<label class="btn secondary">${icon('paperclip', 15)}<span>Add files</span><input type="file" multiple hidden></label>`}</div>
    <div class="file-list" data-files="${category ?? ''}"></div></div>`);
  const list = el.querySelector('.file-list');
  const refresh = () => renderFiles(list, entity, id, category, ro);
  el.querySelector('input[type=file]')?.addEventListener('change', async ev => {
    try {
      await Promise.all([...ev.target.files].map(f => api.upload(f, { entity, record_id: id, category: category ?? 'other' })));
      toast('Uploaded'); ev.target.value = ''; refresh();
    } catch (x) { fail(x); }
  });
  refresh();
  return { refresh };
}

// ---------- signature pad (pointer-captured, 1:1 ink)
function signaturePad(box) {
  const c = box.querySelector('canvas'), g = c.getContext('2d');
  let drawn = false, last = null;
  const pos = ev => { const r = c.getBoundingClientRect(); return [(ev.clientX - r.left) * (c.width / r.width), (ev.clientY - r.top) * (c.height / r.height)]; };
  g.lineWidth = 2.2; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#1d1d1f';
  c.addEventListener('pointerdown', ev => { c.setPointerCapture(ev.pointerId); last = pos(ev); drawn = true; });
  c.addEventListener('pointermove', ev => {
    if (!last) return;
    const p = pos(ev); g.beginPath(); g.moveTo(...last); g.lineTo(...p); g.stroke(); last = p;
  });
  c.addEventListener('pointerup', () => { last = null; });
  box.querySelector('[data-act=sig-clear]')?.addEventListener('click', () => { g.clearRect(0, 0, c.width, c.height); drawn = false; });
  return { key: box.dataset.sig, blob: () => (drawn ? new Promise(r => c.toBlob(r, 'image/png')) : Promise.resolve(null)) };
}

// ---------- autofill from a document (image / PDF / Word): fills the form, never saves
const autofillZone = () => html`<label class="autofill" data-autofill>
  <span class="autofill-icon">${icon('doc', 20)}</span>
  <span class="autofill-text"><b>Autofill from document</b><small>Drop or choose a PO, invoice, quotation, challan or photo — fields fill in for you to review</small></span>
  <input type="file" accept="image/*,.pdf,.docx,.txt,.csv" hidden></label>`;

function autofill(sheetEl, form, entityName, fixed) {
  const zone = sheetEl.querySelector('[data-autofill]');
  const text = zone.querySelector('small'), idle = text.textContent;
  async function readDoc(file) {
    if (!file || zone.classList.contains('busy')) return;
    zone.classList.add('busy'); text.textContent = `Reading ${file.name}…`;
    try {
      const { values, filled } = await api.extract(file, entityName);
      let n = 0;
      for (const [k, v] of Object.entries(values)) {
        const el = form.elements[k];
        if (!el || el.disabled || k in fixed) continue;
        if (el.type === 'checkbox') el.checked = !!v;
        else if (el.tagName === 'SELECT' && v && typeof v === 'object') {
          if (![...el.options].some(o => o.value === String(v.id))) el.append(new Option(v.label, v.id));
          el.dataset.want = v.id; el.value = String(v.id); // kept if the option list is still loading
        } else el.value = v;
        el.dispatchEvent(new Event('input', { bubbles: true })); // runs calc / show / dependent pickers
        const box = el.closest('.field');
        box?.classList.remove('filled'); void box?.offsetWidth; box?.classList.add('filled');
        n++;
      }
      // Keep the source document: it is attached to the record's first upload slot when saved.
      const slot = form.querySelector('input[data-upload]');
      if (slot) { const dt = new DataTransfer(); [...slot.files].forEach(f => dt.items.add(f)); dt.items.add(file); slot.files = dt.files; }
      toast(n ? `Filled ${n} field${n > 1 ? 's' : ''} from ${file.name} — review, then save` : `No form details found in ${file.name}`, n ? 'green' : 'red');
      text.textContent = n ? `${n} field${n > 1 ? 's' : ''} filled from ${file.name} · drop another to refill` : idle;
      form.querySelector('.filled input, .filled select, .filled textarea')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      if (!filled) text.textContent = idle;
    } catch (x) { fail(x); text.textContent = idle; } finally { zone.classList.remove('busy'); }
  }
  zone.querySelector('input').addEventListener('change', ev => { readDoc(ev.target.files[0]); ev.target.value = ''; });
  sheetEl.addEventListener('dragover', ev => { if (ev.dataTransfer?.types.includes('Files')) { ev.preventDefault(); zone.classList.add('over'); } });
  sheetEl.addEventListener('dragleave', ev => { if (!sheetEl.contains(ev.relatedTarget)) zone.classList.remove('over'); });
  sheetEl.addEventListener('drop', ev => {
    if (ev.target.closest?.('input[type=file]')) return; // a drop onto an upload slot stays an upload
    ev.preventDefault(); zone.classList.remove('over'); readDoc(ev.dataTransfer.files[0]);
  });
}

// ---------- edit sheet
/**
 * Opens a sheet to create/edit a record.
 * editRecord('orders', id|null, { fixed: { order_id: 5 }, defaults, keys, title, onSaved(row|null) })
 *  - fixed: preset values, field hidden from the form (e.g. creating an invoice from inside a PO)
 *  - defaults: prefilled but editable values for new records
 */
export async function editRecord(entityName, id, { fixed = {}, defaults = {}, keys, title, onSaved, wide } = {}) {
  const e = entities[entityName];
  let rec;
  try {
    rec = id ? await api.one(entityName, id)
      : { ...Object.fromEntries(Object.values(e.fields).filter(f => f.default !== undefined && typeof f.default !== 'function').map(f => [f.key, f.default])), ...defaults, ...fixed };
  } catch (x) { return fail(x); }
  const write = allowed(entityName);
  const s = sheet({
    title: title ?? (id ? `${rec.code ?? e.label}` : `New ${e.label}`),
    wide: wide ?? Object.keys(e.fields).length > 12,
    body: html`${write ? autofillZone() : ''}<form class="form" novalidate>${fields(entityName, rec, { keys, fixed, disabled: !write })}<button hidden></button></form>`,
    footer: write ? html`${id && isAdmin() ? btn('Delete', { act: 'delete', kind: 'danger', icon: 'trash' }) : ''}<span class="grow"></span>
      ${btn('Cancel', { act: 'close-sheet' })}${btn(id ? 'Save' : 'Create', { act: 'save', kind: 'primary', icon: 'check' })}` : '',
  });
  const form = s.el.querySelector('form');
  const live = wire(form, entityName, rec, fixed);
  if (write) autofill(s.el, form, entityName, fixed);
  let busy = false;
  const save = async () => {
    if (busy) return;
    if (!form.reportValidity()) return;
    busy = true; s.el.classList.add('busy');
    try {
      const saved = await api.save(entityName, { ...readForm(form, entityName), ...fixed, ...(id ? { id } : {}) });
      const n = await live.upload(saved.id);
      toast(`${e.label} ${id ? 'saved' : 'created'}${n ? ` · ${n} file${n > 1 ? 's' : ''} uploaded` : ''}`);
      s.close(); onSaved?.(saved);
    } catch (x) { fail(x); } finally { busy = false; s.el.classList.remove('busy'); }
  };
  form.addEventListener('submit', ev => { ev.preventDefault(); save(); });
  on(s.el, 'click', '[data-act=save]', save);
  on(s.el, 'click', '[data-act=delete]', async () => {
    if (!confirm(`Delete ${rec.code ?? e.label}? This can’t be undone.`)) return;
    try { await api.remove(entityName, id); toast(`${e.label} deleted`); s.close(); onSaved?.(null); } catch (x) { fail(x); }
  });
  return s;
}

// ---------- standard list page
/**
 * crudPage(el, 'vendors', { title, subtitle, filters: { order_id }, keys, href: r => '#/x/' + r.id, rowButtons (Edit/Delete at row end),
 *   fixed (passed to editRecord for new + edit), defaults (object or fn → prefill for new), actions (extra header html), newLabel, search: true })
 * Row click: href → navigate, else opens the edit sheet. Returns { reload }.
 */
export function crudPage(el, entityName, opts = {}) {
  const e = entities[entityName];
  const { title = e.plural, subtitle, filters = {}, keys, href, fixed = {}, defaults = {}, actions, noun, newLabel = `New ${noun ?? e.label}`, search = true, embed, rowButtons = false } = opts;
  let q = '';
  el.innerHTML = esc(html`
    ${embed ? '' : header({ title, subtitle, actions: html`${actions ?? ''}${allowed(entityName) ? btn(newLabel, { act: 'new', icon: 'plus', kind: 'primary' }) : ''}` })}
    ${search || embed ? html`<div class="toolbar">${search ? html`<label class="search">${icon('search', 15)}<input type="search" placeholder="Search ${noun ? `${noun.toLowerCase()}s` : e.plural.toLowerCase()}" data-search></label>` : ''}
      <span class="grow"></span><span class="muted" data-count></span>
      ${embed && allowed(entityName) ? btn(newLabel, { act: 'new', icon: 'plus', kind: 'secondary' }) : ''}</div>` : ''}
    <div data-list>${loading()}</div>`);
  const listEl = el.querySelector('[data-list]');
  async function reload() {
    try {
      const { rows, total } = await api.list(entityName, { ...filters, q, limit: 500 });
      listEl.innerHTML = esc(table(rows, [...cols(entityName, keys), ...(rowButtons ? [actionsCol(entityName)] : [])], { href, onRow: href ? undefined : 'edit', empty: q ? 'No matches' : `No ${e.plural.toLowerCase()} yet` }));
      const c = el.querySelector('[data-count]'); if (c) c.textContent = `${total} ${total === 1 ? (noun ?? e.label).toLowerCase() : noun ? `${noun.toLowerCase()}s` : e.plural.toLowerCase()}`;
    } catch (x) { listEl.innerHTML = esc(errorBox(x)); }
  }
  let t;
  el.querySelector('[data-search]')?.addEventListener('input', ev => { clearTimeout(t); t = setTimeout(() => { q = ev.target.value.trim(); reload(); }, 160); });
  // Single-value link filters (order_id=5) become fixed form values; other filters (status=…) only prefill new records.
  const single = Object.entries(filters).filter(([, v]) => v != null && v !== '' && !String(v).includes(','));
  const linkFix = { ...Object.fromEntries(single.filter(([k]) => k.endsWith('_id'))), ...fixed };
  const prefill = Object.fromEntries(single.filter(([k]) => !k.endsWith('_id')));
  on(el, 'click', '[data-act=new]', () => editRecord(entityName, null, { title: noun && `New ${noun.toLowerCase()}`, fixed: linkFix, defaults: { ...prefill, ...(typeof defaults === 'function' ? defaults() : defaults) }, onSaved: reload }));
  on(el, 'click', 'tr[data-act=edit]', (ev, tr) => !inRowAction(ev) && editRecord(entityName, +tr.dataset.id, { fixed: linkFix, onSaved: reload }));
  if (rowButtons) rowActions(el, entityName, { fixed: linkFix, reload });
  reload();
  return { reload };
}
