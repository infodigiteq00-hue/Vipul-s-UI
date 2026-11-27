// Modules 27 / 28 / 29 — one project, one history: 360° lifecycle, linked IDs, documents by stage, customer 360, global search.
import { api } from '../core/api.js';
import { html, esc, on, icon, header, card, table, badge, stat, stats, tabs, empty, money, fmtDate, percent } from '../core/ui.js';
import { session } from '../core/form.js';

const LI = { done: 'done', active: 'active', warn: 'warn', skipped: 'skipped', pending: '' };
const isImg = d => /^image\//.test(d.mime);

const chain = ids => {
  const steps = [['Customer', ids.customer && [ids.customer]], ['PO', [ids.po]], ['Purchase', ids.purchase], ['Invoice', ids.invoice],
    ['Dispatch', ids.dispatch], ['Service Contract', ids.contract], ['Ticket', ids.ticket], ['Renewal', ids.renewal]];
  return html`<nav class="p360-chain">${steps.map(([label, list = []], i) => html`
    ${i ? html`<span class="p360-arrow">→</span>` : ''}
    <span class="p360-link"><small>${label}</small>${list?.length
      ? list.slice(0, 3).map(x => html`<a class="p360-chip" href="${x.href}" title="${x.label ?? ''}">${x.code}</a>`)
      : html`<span class="p360-chip none">—</span>`}${list?.length > 3 ? html`<span class="muted">+${list.length - 3}</span>` : ''}</span>`)}</nav>`;
};

const docList = docs => html`<div class="p360-docs">${docs.map(d => html`
  <a class="p360-doc" href="${api.fileUrl(d.id)}" target="_blank" rel="noopener" title="${d.name}">
    ${isImg(d) ? html`<img src="${api.fileUrl(d.id)}" alt="" loading="lazy">` : html`<span class="p360-ico">${icon('doc', 22)}</span>`}
    <b>${d.name}</b><small>${d.category_label} · ${d.stage}</small></a>`)}</div>`;

const serviceCard = (s, title = 'Service history') => card(title, html`
  <div class="p360-mini">${[['Visits', s.totals.visits], ['PM', s.totals.pm], ['Troubleshooting', s.totals.troubleshooting], ['Engineers', s.totals.engineers]]
    .map(([l, v]) => html`<div><b>${v ?? 0}</b><small>${l}</small></div>`)}</div>
  ${s.rows?.length ? html`<ul class="p360-list">${s.rows.slice(0, 8).map(r => html`<li><span>${r.type ?? ''} ${r.code ?? r.ref ? html`<span class="muted">${r.code ?? r.ref}</span>` : ''}</span>
    <span class="muted">${fmtDate(r.date)}</span>${badge(r.status)}</li>`)}</ul>` : ''}`);

async function project(el, { id }) {
  const p = await api.get(`/api/project/${id}`);
  const { order: o, customer: c, totals: t } = p;
  el.innerHTML = esc(html`
    ${header({ title: o.project_name, back: c ? `#/customer/${c.id}` : undefined,
      subtitle: html`${c ? html`<a href="#/customer/${c.id}">${c.name}</a> · ` : ''}PO ${o.po_number} · ${o.project_type} · ${o.code}`,
      actions: html`${badge(o.status)}<a class="btn secondary" href="#/orders/${o.id}">${icon('doc', 16)}<span>Open PO</span></a>` })}
    ${stats(html`${stat('PO Value', money(t.po_value), { sub: `${money(o.po_value_gst)} with GST` })}
      ${stat('Billed', money(t.billed), { sub: `ex-GST · ${money(t.pending_billing)} pending`, t: t.pending_billing > 0 ? 'orange' : 'green', href: `#/billing/${o.id}` })}
      ${stat('Received', money(t.received), { sub: 'incl. GST', t: 'green' })}
      ${stat('Outstanding', money(t.outstanding), { t: t.outstanding > 0 ? 'red' : '' })}`)}
    ${card('Linked IDs', chain(p.ids))}
    <div class="p360-grid">
      ${card('Lifecycle', html`<ol class="timeline p360-timeline">${p.stages.map(s => html`
        <li class="${LI[s.state]}"><div class="p360-stage"><b>${s.label}</b>${s.date ? html`<span class="muted">${fmtDate(s.date)}</span>` : ''}</div>
          <div class="muted">${s.summary}</div>
          ${s.records.length ? html`<div class="p360-recs">${s.records.map(r => html`<a href="${r.href}">${r.code ? html`<b>${r.code}</b>` : ''} ${r.label ?? ''}</a>${badge(r.status)}`)}</div>` : ''}
        </li>`)}</ol>`)}
      <div class="stack">
        <div data-margin></div>
        ${card('Documents', Object.entries(p.documents).map(([g, docs]) => html`<div class="p360-group"><h3>${g} <span class="muted">${docs.length}</span></h3>
          ${docs.length ? docList(docs) : html`<p class="muted">None</p>`}</div>`), { actions: html`<a href="#/documents">All documents</a>` })}
        ${serviceCard(p.service)}
      </div>
    </div>`);
  if (session.modules?.includes('margins')) {
    api.get(`/api/margins/order/${id}`).then(m => {
      el.querySelector('[data-margin]').innerHTML = esc(card('Margin', html`<div class="p360-mini">
        <div><b>${money(m.selling)}</b><small>Selling</small></div><div><b>${money(m.cost ?? m.estimated_cost)}</b><small>Cost</small></div>
        <div><b>${money(m.gross_profit)}</b><small>Gross profit</small></div><div><b>${percent(m.gross_margin_pct)}</b><small>Margin</small></div></div>`));
    }).catch(() => {});
  }
}

async function customer(el, { id }) {
  const d = await api.get(`/api/customer/${id}`);
  const { customer: c, totals: t } = d;
  el.innerHTML = esc(html`
    ${header({ title: c.name, back: '#/customers', subtitle: [c.code, c.contact_person, c.phone, c.city].filter(Boolean).join(' · ') })}
    ${stats(html`${stat('Projects', t.orders)}${stat('PO Value', money(t.po_value))}
      ${stat('Pending Billing', money(t.pending_billing), { t: t.pending_billing > 0 ? 'orange' : '' })}
      ${stat('Outstanding', money(t.outstanding), { t: t.outstanding > 0 ? 'red' : '' })}
      ${stat('Open Tickets', t.open_tickets, { sub: `${t.tickets} total`, t: t.open_tickets ? 'orange' : '' })}
      ${stat('Renewals Due', money(t.renewal_value), { sub: `${d.renewals.length} renewals` })}`)}
    ${card('Projects', table(d.orders, [
      { key: 'code', label: 'No.' }, { key: 'po_number', label: 'PO Number' }, { key: 'project_name', label: 'Project' },
      { key: 'po_value', label: 'PO Value', type: 'money', align: 'right' }, { key: 'pending_billing', label: 'Pending Billing', type: 'money', align: 'right' },
      { key: 'outstanding', label: 'Outstanding', type: 'money', align: 'right' }, { key: 'status', label: 'Status', fmt: v => badge(v) },
    ], { href: r => `#/project/${r.id}`, empty: 'No POs yet' }))}
    <div class="grid-2">
      ${serviceCard(d.service)}
      ${card('Open tickets', table(d.tickets, [{ key: 'code', label: 'No.' }, { key: 'issue', label: 'Issue' }, { key: 'complaint_date', label: 'Date', type: 'date' }, { key: 'status', label: 'Status', fmt: v => badge(v) }],
        { href: r => (r.order_id ? `#/project/${r.order_id}` : '#/tickets'), empty: 'No open tickets' }))}
      ${card('Renewals', table(d.renewals, [{ key: 'code', label: 'No.' }, { key: 'product_service', label: 'Product / Service' }, { key: 'expiry_date', label: 'Expiry', type: 'date' },
        { key: 'value', label: 'Value', type: 'money', align: 'right' }, { key: 'status', label: 'Status', fmt: v => badge(v) }], { href: r => `#/renewals/${r.id}`, empty: 'No renewals' }))}
      ${card('Service contracts', table(d.contracts, [{ key: 'code', label: 'No.' }, { key: 'order_id', label: 'Project', fmt: (v, r) => r._ref?.order_id ?? '—' },
        { key: 'warranty_end', label: 'Warranty End', type: 'date' }, { key: 'amc_end', label: 'AMC End', type: 'date' }, { key: 'status', label: 'Status', fmt: v => badge(v) }],
        { href: r => `#/service/${r.id}`, empty: 'No contracts' }))}
    </div>`);
}

async function search(el, _, { q = '' }) {
  const r = await api.get('/api/search', { q });
  if (r.exact) { location.replace(r.exact); return; }
  const groups = Object.values(r.results);
  el.innerHTML = esc(html`
    ${header({ title: 'Search', subtitle: q ? `Results for “${q}”` : 'Type a PO number, project, customer, invoice, serial or ticket in the search bar.' })}
    ${q.trim().length < 2 ? empty('Type at least 2 characters') : !groups.length ? empty(`Nothing matches “${q}”`)
      : groups.map(rows => card(rows[0].type + (rows.length > 1 ? 's' : ''), html`<ul class="p360-list">${rows.map(x => html`
        <li><a href="${x.href}"><b>${x.label}</b></a><span class="muted">${x.code ?? ''}${x.sub ? ` · ${x.sub}` : ''}</span>${badge(x.status)}</li>`)}</ul>`))}`);
}

async function documents(el, _, query) {
  const group = query.group ?? '', q = query.q ?? '';
  const d = await api.get('/api/documents', { group, q });
  const total = Object.values(d.counts).reduce((a, b) => a + b, 0);
  el.innerHTML = esc(html`
    ${header({ title: 'Documents', subtitle: 'Every upload across every stage — PO, purchase, logistics, project, service and accounts.' })}
    ${tabs([{ id: '', label: 'All', count: total }, ...d.groups.map(g => ({ id: g, label: g, count: d.counts[g] }))], group)}
    <form class="toolbar" data-search><label class="search">${icon('search', 15)}<input type="search" name="q" value="${q}" placeholder="Search file, project, PO, customer"></label>
      <span class="grow"></span><span class="muted">${d.rows.length} files</span></form>
    ${table(d.rows, [
      { key: 'name', label: 'Name', fmt: (v, r) => html`<span class="p360-file">${isImg(r) ? html`<img src="${api.fileUrl(r.id)}" alt="" loading="lazy">` : icon('paperclip', 15)}${v}</span>` },
      { key: 'category_label', label: 'Category' }, { key: 'stage', label: 'Stage', fmt: (v, r) => html`${v} ${badge(r.group, 'gray')}` },
      { key: 'project_name', label: 'Project', fmt: (v, r) => (r.order_id ? html`<a href="#/project/${r.order_id}">${v}</a> <span class="muted">${r.po_number}</span>` : '—') },
      { key: 'uploaded_by', label: 'Uploaded by' }, { key: 'created_at', label: 'Date', type: 'datetime' },
      { key: 'id', label: '', fmt: v => html`<a href="${api.fileUrl(v)}" target="_blank" rel="noopener">Open</a> · <a href="${api.fileUrl(v, true)}">Download</a>` },
    ], { empty: q ? 'No matching documents' : 'No documents uploaded yet' })}`);
  const nav = (g, s) => { location.hash = `/documents?${new URLSearchParams(Object.entries({ group: g, q: s }).filter(([, v]) => v))}`; };
  on(el, 'click', '[data-tab]', (_, t) => nav(t.dataset.tab, q));
  el.querySelector('[data-search]').addEventListener('submit', e => { e.preventDefault(); nav(group, e.target.q.value.trim()); });
}

export default {
  id: 'project360',
  nav: [{ path: '/documents', label: 'Documents', icon: 'folder', group: 'Insights' }],
  routes: {
    '/project/:id': project,
    '/customer/:id': customer,
    '/search': search,
    '/documents': documents,
  },
};
