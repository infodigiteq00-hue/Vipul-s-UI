// UI kit: every view is built from these. Import from '../core/ui.js'.
import { html, raw, esc, on } from './html.js';
import { icon } from './icons.js';
import { entities } from '/shared/entities/index.js';
import { fieldOf } from '/shared/schema.js';
import { money, moneyShort, number, percent, fmtDate, fmtDateTime, daysUntil } from '/shared/format.js';

export { html, raw, esc, on, icon, entities, money, moneyShort, number, percent, fmtDate, fmtDateTime, daysUntil };

// ---------- motion: critically damped spring (Apple default: damping 1.0) sampled into CSS linear()
const springCache = {};
/** { easing, duration } for WAAPI. response = seconds to (nearly) settle the perceptual part. */
export function spring(response = 0.35) {
  if (springCache[response]) return springCache[response];
  const w = (2 * Math.PI) / response, x = t => 1 - (1 + w * t) * Math.exp(-w * t);
  let T = 0; while (1 - x(T) > 0.001) T += 0.01;
  const pts = Array.from({ length: 33 }, (_, i) => +x((T * i) / 32).toFixed(4));
  pts[32] = 1;
  const ok = CSS.supports('transition-timing-function', 'linear(0, 1)');
  return (springCache[response] = { easing: ok ? `linear(${pts.join(',')})` : 'cubic-bezier(.2,.9,.25,1)', duration: Math.round(T * 1000) });
}
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- formatting
const TONES = [
  [/overdue|delay|blocked|lost|cancel|critical|missed|expired|not received|failed/i, 'red'],
  [/complete|paid|delivered|done|signed|won|closed|resolved|received$|finali|active|fully|renewed|submitted to|^yes$/i, 'green'],
  [/progress|partial|transit|dispatched|follow|quoted|raised|entered|submitted|issued|assigned|scheduled|allocated/i, 'blue'],
  [/pending|due soon|planning|ready|draft|high|sent|to be|^open$|in stock|not started|not due/i, 'orange'],
];
export const tone = text => TONES.find(([re]) => re.test(String(text ?? '')))?.[1] ?? 'gray';
export const badge = (text, t = tone(text)) => (text == null || text === '' ? '' : html`<span class="badge ${t}">${text}</span>`);

/** Display a value according to its field definition. */
export function fmt(f, v, row = {}) {
  if (f.fmt) return f.fmt(v, row);
  switch (f.type) {
    case 'money': return money(v);
    case 'number': case 'int': return number(v);
    case 'percent': return percent(v);
    case 'date': return fmtDate(v);
    case 'datetime': return fmtDateTime(v);
    case 'bool': return v ? 'Yes' : v === 0 ? 'No' : '—';
    case 'ref': return row._ref?.[f.key] ?? (v == null ? '—' : `#${v}`);
    case 'enum': return /status|priority|stage/.test(f.key) ? badge(v) : (f.labels?.[v] ?? v ?? '—');
    default: return v == null || v === '' ? '—' : v;
  }
}
const ALIGN_RIGHT = new Set(['money', 'number', 'int', 'percent']);

/** Column defs from schema keys; pass objects to override: cols('orders', ['code', { key: 'x', label: 'X', fmt: r => … }]) */
export function cols(entityName, keys) {
  const e = entities[entityName];
  return (keys ?? e.list).map(k => {
    const base = typeof k === 'string' ? fieldOf(e, k) : { ...fieldOf(e, k.key), ...k };
    return { ...base, align: base.align ?? (ALIGN_RIGHT.has(base.type) ? 'right' : '') };
  });
}

/**
 * table(rows, columns, { href: row => '#/x/1', onRow: 'edit', empty, foot })
 * columns: from cols() or [{ key, label, type?, fmt?(value,row), align? }]
 * Rows get data-id; with `onRow` set, clicks on rows bubble as data-act=<onRow>.
 */
export function table(rows, columns, { href, onRow, empty: emptyMsg = 'Nothing here yet', foot } = {}) {
  if (!rows.length) return empty(emptyMsg);
  return html`<div class="table-wrap"><table class="table">
    <thead><tr>${columns.map(c => html`<th class="${c.align}">${c.label}</th>`)}</tr></thead>
    <tbody>${rows.map(r => {
      const link = href?.(r);
      return html`<tr data-id="${r.id}" ${raw(onRow ? `data-act="${esc(onRow)}"` : '')} class="${link || onRow ? 'link' : ''}" ${raw(link ? `data-href="${esc(link)}"` : '')}>
        ${columns.map(c => html`<td class="${c.align}">${c.fmt ? c.fmt(r[c.key], r) : fmt(c, r[c.key], r)}</td>`)}</tr>`;
    })}</tbody>
    ${foot ? html`<tfoot><tr>${columns.map(c => html`<td class="${c.align}">${foot[c.key] ?? ''}</td>`)}</tr></tfoot>` : ''}
  </table></div>`;
}
// Row links work everywhere without per-view wiring.
document.addEventListener('click', e => {
  const tr = e.target.closest?.('tr[data-href]');
  if (tr && !e.target.closest('a,button,input,select,label')) location.hash = tr.dataset.href.replace(/^#/, '');
});

// ---------- layout
/** Large-title page header. actions: html (buttons). back: '#/path' */
export const header = ({ title, subtitle, actions, back }) => html`
  <header class="page-head">
    <div>
      ${back ? html`<a class="back" href="${back}">${icon('back', 16)} Back</a>` : ''}
      <h1>${title}</h1>
      ${subtitle ? html`<p class="sub">${subtitle}</p>` : ''}
    </div>
    <div class="actions">${actions ?? ''}</div>
  </header>`;

export const card = (title, body, { actions, cls = '' } = {}) => html`
  <section class="card ${cls}">
    ${title ? html`<div class="card-head"><h2>${title}</h2><div class="actions">${actions ?? ''}</div></div>` : ''}
    ${body}
  </section>`;

/** btn('New PO', { act: 'new', icon: 'plus', kind: 'primary' | 'secondary' | 'plain' | 'danger', href }) */
export function btn(label, { act, icon: ic, kind = 'secondary', href, attrs = '', title } = {}) {
  const inner = html`${ic ? icon(ic, 16) : ''}${label ? html`<span>${label}</span>` : ''}`;
  return href
    ? html`<a class="btn ${kind}" href="${href}" ${raw(attrs)} title="${title ?? ''}">${inner}</a>`
    : html`<button type="button" class="btn ${kind}" ${raw(act ? `data-act="${esc(act)}"` : '')} ${raw(attrs)} title="${title ?? ''}">${inner}</button>`;
}

export const stat = (label, value, { sub, t, href } = {}) => html`
  <${raw(href ? 'a' : 'div')} class="stat ${t ?? ''}" ${raw(href ? `href="${esc(href)}"` : '')}>
    <span class="stat-label">${label}</span>
    <span class="stat-value">${value}</span>
    ${sub ? html`<span class="stat-sub">${sub}</span>` : ''}
  </${raw(href ? 'a' : 'div')}>`;
export const stats = items => html`<div class="stats">${items}</div>`;

/** Segmented tabs. Emits nothing itself: wire with on(el, 'click', '[data-tab]', …) */
export const tabs = (items, active) => html`<nav class="segmented" role="tablist">${items.map(t => html`
  <button type="button" role="tab" data-tab="${t.id}" class="${t.id === active ? 'on' : ''}" aria-selected="${t.id === active}">
    ${t.label}${t.count != null ? html` <span class="count">${t.count}</span>` : ''}</button>`)}</nav>`;

/** Detail grid: kv('orders', row, ['po_number', 'po_date', …]) */
export const kv = (entityName, row, keys) => html`<dl class="kv">${cols(entityName, keys).map(c => html`
  <div class="${c.full || c.type === 'textarea' ? 'full' : ''}"><dt>${c.label}</dt><dd>${c.fmt ? c.fmt(row[c.key], row) : fmt(c, row[c.key], row)}</dd></div>`)}</dl>`;

export const progress = (pct, t) => html`<div class="progress ${t ?? (pct >= 100 ? 'green' : '')}" title="${Math.round(pct)}%"><span style="width:${Math.max(0, Math.min(100, +pct || 0))}%"></span></div>`;
export const empty = (msg, action) => html`<div class="empty">${icon('layers', 28)}<p>${msg}</p>${action ?? ''}</div>`;
export const loading = () => html`<div class="loading"><span></span><span></span><span></span></div>`;
export const errorBox = e => html`<div class="error-box">${icon('alert')} <span>${e?.message ?? e}</span></div>`;

// ---------- toast
export function toast(message, t = 'green') {
  const el = document.createElement('div');
  el.className = `toast ${t}`;
  el.innerHTML = esc(html`${icon(t === 'red' ? 'alert' : 'check', 16)}<span>${message}</span>`);
  document.body.append(el);
  const { easing, duration } = spring(0.4);
  if (!reducedMotion()) el.animate([{ transform: 'translate(-50%, 24px) scale(.96)', opacity: 0 }, { transform: 'translate(-50%, 0) scale(1)', opacity: 1 }], { duration, easing });
  setTimeout(() => el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200 }).finished.then(() => el.remove()), t === 'red' ? 5000 : 2600);
}
export const fail = e => toast(e?.message ?? String(e), 'red');

// ---------- sheet (native <dialog>, slides in from the right and leaves the same way)
/** sheet({ title, body, footer?, wide? }) → { el (the dialog), body (content el), close() }. onClose fires once. */
export function sheet({ title, body, footer, wide, onClose }) {
  const d = document.createElement('dialog');
  d.className = `sheet${wide ? ' wide' : ''}`;
  d.innerHTML = esc(html`
    <div class="sheet-head"><h2>${title}</h2>${btn('', { act: 'close-sheet', icon: 'x', kind: 'plain', title: 'Close' })}</div>
    <div class="sheet-body">${body ?? ''}</div>
    ${footer ? html`<div class="sheet-foot">${footer}</div>` : ''}`);
  document.body.append(d);
  d.showModal();
  const { easing, duration } = spring(0.38);
  const motion = !reducedMotion();
  if (motion) d.animate([{ transform: 'translateX(40px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration, easing });
  let closed = false;
  const close = async () => {
    if (closed) return; closed = true;
    if (motion) await d.animate([{ transform: 'none', opacity: 1 }, { transform: 'translateX(40px)', opacity: 0 }], { duration: 220, easing: 'cubic-bezier(.4,0,1,1)' }).finished;
    d.close(); d.remove(); onClose?.();
  };
  d.addEventListener('cancel', e => { e.preventDefault(); close(); });
  d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-act=close-sheet]')) close(); });
  return { el: d, body: d.querySelector('.sheet-body'), close };
}

/** Hash helpers */
export const go = path => { location.hash = path; };
export const query = () => Object.fromEntries(new URLSearchParams(location.hash.split('?')[1] ?? ''));
