// Modules 1 / 10 / 11 — customers, customer PO list, and the PO workspace (the hub every other module links into).
import { api } from '../core/api.js';
import { html, on, header, card, table, cols, btn, badge, stat, stats, kv, empty, toast, fail, money, icon } from '../core/ui.js';
import { crudPage, editRecord, attachments, session, allowed } from '../core/form.js';
import { ORDER_STATUS, needsInstallation } from '/shared/entities/sales.js';
import { today } from '/shared/format.js';

const DONE = ['Order Completed', 'Cancelled'];
const OPEN = ORDER_STATUS.filter(s => !DONE.includes(s));
const install = o => o.project_type !== 'Supply Only' && needsInstallation(o);

function customers(el) {
  crudPage(el, 'customers', { rowButtons: true, subtitle: 'Customer master — every PO, project and service record links here.', href: r => `#/customer/${r.id}` });
}

async function orders(el, params, query) {
  let status = query.status ?? 'open', q = '';
  el.innerHTML = String(html`
    ${header({ title: 'Customer POs', subtitle: 'One customer PO = one project, tracked from receipt to payment.', actions: allowed('orders') ? btn('New PO', { act: 'new', icon: 'plus', kind: 'primary' }) : '' })}
    <div data-stats></div>
    <div class="toolbar">
      <label class="search">${icon('search', 15)}<input type="search" placeholder="Search POs, projects" data-search></label>
      <select data-status class="sales-filter">
        <option value="open">Open</option><option value="all">All</option>
        ${ORDER_STATUS.map(s => html`<option value="${s}">${s}</option>`)}
      </select>
      <span class="grow"></span><span class="muted" data-count></span>
    </div>
    <div data-list></div>`);
  el.querySelector('[data-status]').value = status;
  const list = el.querySelector('[data-list]');
  async function reload() {
    try {
      const { rows, total } = await api.list('orders', { q, status: status === 'open' ? OPEN.join(',') : status === 'all' ? '' : status, limit: 500 });
      const sum = k => rows.reduce((s, r) => s + (+r[k] || 0), 0);
      el.querySelector('[data-stats]').innerHTML = String(stats([
        stat('POs', rows.length), stat('PO value', money(sum('po_value'))),
        stat('Pending billing', money(sum('pending_billing')), { t: sum('pending_billing') > 0 ? 'orange' : '' }),
        stat('Outstanding', money(sum('outstanding')), { t: sum('outstanding') > 0 ? 'red' : '' }),
      ]));
      list.innerHTML = String(table(rows, cols('orders', ['code', 'customer_id', 'po_number', 'project_name', 'project_type', 'po_date', 'po_value', 'pending_billing', 'status']),
        { href: r => `#/orders/${r.id}`, empty: q || status !== 'all' ? 'No matching POs' : 'No customer POs yet' }));
      el.querySelector('[data-count]').textContent = `${total} PO${total === 1 ? '' : 's'}`;
    } catch (x) { fail(x); }
  }
  let t;
  el.querySelector('[data-search]').addEventListener('input', ev => { clearTimeout(t); t = setTimeout(() => { q = ev.target.value.trim(); reload(); }, 160); });
  el.querySelector('[data-status]').addEventListener('change', ev => { status = ev.target.value; reload(); });
  on(el, 'click', '[data-act=new]', () => editRecord('orders', null, { onSaved: r => r && (location.hash = `/orders/${r.id}`) }));
  reload();
}

// Lifecycle steps relevant to this project type (Module 11).
function steps(o, items) {
  const buys = items.some(i => +(i.requires_purchase ?? 1));
  return ORDER_STATUS.filter(s => s !== 'Cancelled'
    && (buys || !/^Purchase/.test(s))
    && (install(o) || !/^(Installation|Handover)/.test(s)));
}

const LINKS = [
  ['purchase', 'Purchase', 'cart', id => `#/purchase/${id}`],
  ['billing', 'Billing & dispatch', 'truck', id => `#/billing/${id}`],
  ['projects', 'Project plan', 'calendar', id => `#/projects/${id}`],
  ['completion', 'Completion & handover', 'seal', id => `#/completion/${id}`],
  ['margins', 'Margins', 'percent', id => `#/margins?order=${id}`],
];
const GRN_NEXT = { 'GRN Pending': 'GRN Received', 'GRN Received': 'GRN Completed' };

async function workspace(el, { id }) {
  id = +id;
  async function render() {
    const [o, { rows: items }] = await Promise.all([api.one('orders', id), api.list('order_items', { order_id: id, limit: 2000 })]);
    const write = allowed('orders');
    const cur = ORDER_STATUS.indexOf(o.status);
    const itemKeys = ['item', 'description', 'qty', 'unit', 'sell_price', 'gst_pct', 'amount',
      ...['purchased_qty', 'pending_qty', 'received_qty', 'vendor'].filter(k => items.some(i => i[k] != null))];
    const links = LINKS.filter(([m]) => session.modules?.includes(m) && (install(o) || !['projects', 'completion'].includes(m)));
    el.innerHTML = String(html`
      ${header({
        back: '#/orders', title: o.project_name,
        subtitle: html`${o._ref?.customer_id ?? ''} · PO ${o.po_number} · ${o.code} &nbsp;${badge(o.status)}`,
        actions: html`${session.modules?.includes('project360') ? btn('360° view', { href: `#/project/${id}`, icon: 'layers' }) : ''}
          ${write ? btn('Edit PO', { act: 'edit', icon: 'edit', kind: 'primary' }) : ''}`,
      })}
      ${stats([
        stat('PO value', money(o.po_value), { sub: 'Without GST' }), stat('GST', money(o.gst_amount)), stat('PO value with GST', money(o.po_value_gst)),
        stat('Billed', money(o.billed), { t: 'blue' }), stat('Pending billing', money(o.pending_billing), { t: o.pending_billing > 0 ? 'orange' : 'green' }),
        stat('Received', money(o.received), { t: 'green' }), stat('Outstanding', money(o.outstanding), { t: o.outstanding > 0 ? 'red' : '' }),
      ])}
      ${links.length ? html`<div class="toolbar no-print">${links.map(([, label, ic, href]) => btn(label, { href: href(id), icon: ic }))}</div>` : ''}
      <div class="grid-2 sales-top">
        ${card('PO details', kv('orders', o, [
          { key: 'customer_id', fmt: v => (v ? html`<a href="#/customer/${v}">${o._ref?.customer_id}</a>` : '—') },
          'po_number', 'po_date', 'po_received_date', 'project_type', 'project_location', 'salesperson_id', 'pm_id',
          'payment_terms', 'credit_days', 'delivery_date', 'installation_required', 'grn_required', 'warranty_months', 'amc_months',
          'description', 'remarks',
        ]))}
        ${card('Lifecycle', o.status === 'Cancelled' ? html`<ul class="timeline"><li class="bad">Cancelled</li></ul>`
          : html`<ul class="timeline sales-steps">${steps(o, items).map(s => {
            const i = ORDER_STATUS.indexOf(s);
            return html`<li class="${i < cur ? 'done' : i === cur ? 'active' : ''}">${i === cur ? html`<b>${s}</b>` : s}</li>`;
          })}</ul>`)}
      </div>
      ${card('Line items', table(items, cols('order_items', itemKeys), {
        onRow: allowed('order_items') ? 'item' : undefined, empty: 'No material / service lines yet',
        foot: items.length ? { item: 'Total', amount: money(items.reduce((s, i) => s + (+i.amount || 0), 0)) } : undefined,
      }), { actions: allowed('order_items') ? btn('Add line', { act: 'add-item', icon: 'plus' }) : '' })}
      <div class="grid-2">
        ${+o.grn_required ? card('Customer GRN', html`
          ${kv('orders', o, ['grn_status', 'grn_number', 'grn_date'])}
          <div class="sales-attach" data-grn></div>`, {
          actions: write ? html`${GRN_NEXT[o.grn_status] ? btn(`Mark ${GRN_NEXT[o.grn_status].replace('GRN ', '')}`, { act: 'grn-next', icon: 'check', kind: 'primary' }) : ''}
            ${btn('', { act: 'grn-edit', icon: 'edit', kind: 'plain', title: 'Edit GRN' })}` : '',
        }) : ''}
        ${card('PO document', html`<div data-po-doc></div>`)}
      </div>`);
    if (+o.grn_required) attachments(el.querySelector('[data-grn]'), { entity: 'orders', id, category: 'grn_document', label: 'GRN document' });
    attachments(el.querySelector('[data-po-doc]'), { entity: 'orders', id, category: 'po_attachment', label: 'Original customer PO' });
    return o;
  }

  let o;
  const refresh = async () => { try { o = await render(); } catch (x) { el.innerHTML = String(empty(x.message)); } };
  const done = () => refresh();
  on(el, 'click', '[data-act=edit]', () => editRecord('orders', id, { onSaved: r => (r ? refresh() : (location.hash = '/orders')) }));
  on(el, 'click', '[data-act=add-item]', () => editRecord('order_items', null, { fixed: { order_id: id }, onSaved: done }));
  on(el, 'click', 'tr[data-act=item]', (ev, tr) => editRecord('order_items', +tr.dataset.id, { fixed: { order_id: id }, onSaved: done }));
  on(el, 'click', '[data-act=grn-edit]', () => editRecord('orders', id, { title: 'Customer GRN', keys: ['grn_status', 'grn_number', 'grn_date'], onSaved: done }));
  on(el, 'click', '[data-act=grn-next]', async () => {
    const next = GRN_NEXT[o.grn_status];
    try {
      await api.save('orders', { id, grn_status: next, ...(o.grn_date ? {} : { grn_date: today() }) });
      toast(next); refresh();
    } catch (x) { fail(x); }
  });
  await refresh();
}

export default {
  id: 'sales',
  nav: [
    { path: '/customers', label: 'Customers', icon: 'users', group: 'Sales', order: 10 },
    { path: '/orders', label: 'Customer POs', icon: 'doc', group: 'Sales', order: 20 },
  ],
  routes: {
    '/customers': customers,
    '/orders': orders,
    '/orders/:id': workspace,
  },
};
