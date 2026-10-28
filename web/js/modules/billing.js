// Modules 2 / 8 / 9 — many customer invoices per PO, billing & dispatch, proof of delivery.
import { api } from '../core/api.js';
import { html, on, header, card, table, cols, btn, badge, stat, stats, tabs, toast, fail, money, moneyShort, number } from '../core/ui.js';
import { crudPage, editRecord, allowed } from '../core/form.js';

// ---------- shared bits
const podCol = { key: 'pod_status', label: 'POD', fmt: v => badge(v, v === 'POD Uploaded' ? 'blue' : undefined) };
const podAction = d => (d.pod_status === 'POD Uploaded' && allowed('dispatches')
  ? btn('Complete', { act: 'pod-complete', icon: 'check', kind: 'secondary sm', attrs: `data-id="${+d.id}"`, title: 'Confirm delivery completed' }) : '');
const dispatchCols = keys => [...cols('dispatches', keys), podCol, { key: 'act', label: '', fmt: (_, r) => podAction(r) }];

/** Row → edit sheet (ignoring clicks on in-row buttons) + the POD complete button. */
function wireRows(el, reload) {
  on(el, 'click', 'tr[data-act^=edit-]', (ev, tr) => {
    if (ev.target.closest('button')) return;
    editRecord(tr.dataset.act.slice(5), +tr.dataset.id, { onSaved: reload });
  });
  on(el, 'click', '[data-act=pod-complete]', async (_, b) => {
    try { await api.post(`/api/billing/dispatches/${b.dataset.id}/pod-complete`); toast('Delivery completed'); reload(); } catch (x) { fail(x); }
  });
}

// ---------- /billing — every open PO
async function overview(el) {
  const { rows } = await api.get('/api/billing/summary');
  const sum = (k, f = v => v) => rows.reduce((s, r) => s + f(+r[k] || 0), 0);
  el.innerHTML = String(html`
    ${header({ title: 'Billing', subtitle: 'PO value − total customer billing = pending billing', actions: btn('All invoices', { href: '#/invoices', icon: 'doc' }) })}
    ${stats([
      stat('Total billed', moneyShort(sum('billed')), { sub: 'Open POs · without GST' }),
      stat('Pending billing', moneyShort(sum('pending_billing', v => Math.max(0, v))), { t: 'orange', sub: `${rows.filter(r => r.billing_status !== 'Fully Billed').length} POs to bill` }),
      stat('Invoices', number(sum('invoices')), { href: '#/invoices' }),
      stat('Awaiting dispatch', number(sum('dispatch_pending')), { href: '#/invoices?dispatch_status=Dispatch%20Pending', t: sum('dispatch_pending') ? 'blue' : '' }),
    ])}
    ${table(rows, cols('orders', [
      'code', { key: 'customer', label: 'Customer' }, 'project_name', { key: 'po_value', label: 'PO Value' }, 'billed', 'pending_billing',
      { key: 'billing_status', label: 'Billing Status', type: 'enum' }, { key: 'invoices', label: 'Invoices', type: 'int' }, { key: 'dispatch_pending', label: 'To Dispatch', type: 'int' },
    ]), { href: r => `#/billing/${r.id}`, empty: 'No open POs' })}`);
}

// ---------- /billing/:orderId — one PO → any number of invoices (Module 2 table)
async function orderBilling(el, { orderId }) {
  let order;
  const load = async () => {
    const b = await api.get(`/api/billing/order/${orderId}`);
    order = b.order;
    const n = b.invoices.length;
    el.innerHTML = String(html`
      ${header({
        title: order.project_name, back: `#/orders/${order.id}`,
        subtitle: html`Billing · ${order.code} · PO ${order.po_number} · ${order._ref?.customer_id ?? ''}`,
        actions: allowed('invoices') ? btn('New invoice', { act: 'new-inv', icon: 'plus', kind: 'primary' }) : '',
      })}
      ${stats([
        stat('PO value', money(b.po_value), { sub: 'Without GST' }),
        stat('Total billing', money(b.billed), { sub: `${n} invoice${n === 1 ? '' : 's'}` }),
        stat('Pending billing', money(b.pending_billing), { sub: badge(b.billing_status), t: b.pending_billing < 0 ? 'red' : '' }),
      ])}
      ${card('Invoices', table(b.invoices, [
        ...cols('invoices', [{ key: 'invoice_number', label: 'Invoice' }, 'invoice_date', 'invoice_type', { key: 'amount', label: 'Billing w/o GST' }, { key: 'total', label: 'With GST' }, 'dispatch_status', 'payment_status']),
        { key: 'act', label: '', fmt: (_, r) => (allowed('dispatches') && r.dispatch_status !== 'Not Applicable'
          ? btn('Dispatch', { act: 'dispatch', icon: 'truck', kind: 'secondary sm', attrs: `data-inv="${+r.id}"` }) : '') },
      ], { onRow: 'edit-invoices', foot: { invoice_number: 'Pending Billing', amount: money(b.pending_billing) }, empty: 'No invoices yet. One PO can have any number of invoices.' }))}
      ${b.dispatches.length ? card('Dispatch & POD', table(b.dispatches, dispatchCols(['code', 'invoice_id', 'dispatch_date', 'courier', 'lr_awb_number', 'expected_delivery', 'status']), { onRow: 'edit-dispatches' })) : ''}`);
  };
  on(el, 'click', '[data-act=new-inv]', () => editRecord('invoices', null, { fixed: { order_id: order.id }, onSaved: load }));
  on(el, 'click', '[data-act=dispatch]', (_, b) => editRecord('dispatches', null, { fixed: { order_id: order.id, invoice_id: +b.dataset.inv }, onSaved: load }));
  wireRows(el, load);
  await load();
}

// ---------- /dispatch — board segmented by where the material is
const SEGMENTS = [
  ['ready', 'Ready for Dispatch', d => d.status === 'Ready for Dispatch' || d.status === 'Dispatch Pending'],
  ['dispatched', 'Dispatched', d => d.status === 'Dispatched'],
  ['transit', 'In Transit', d => d.status === 'In Transit'],
  ['pod', 'Delivered · POD Pending', d => d.status === 'Delivered' && d.pod_status !== 'Delivery Completed'],
  ['done', 'Completed', d => d.pod_status === 'Delivery Completed'],
];
async function board(el, _, query) {
  let tab = query.tab ?? 'ready', rows = [];
  const render = () => {
    const seg = SEGMENTS.find(s => s[0] === tab) ?? SEGMENTS[0];
    el.innerHTML = String(html`
      ${header({ title: 'Dispatch & POD', subtitle: 'Ready for Dispatch → Dispatched → In Transit → Delivered → POD Uploaded → Delivery Completed',
        actions: allowed('dispatches') ? btn('New dispatch', { act: 'new', icon: 'plus', kind: 'primary' }) : '' })}
      ${tabs(SEGMENTS.map(([id, label, f]) => ({ id, label, count: rows.filter(f).length })), seg[0])}
      ${table(rows.filter(seg[2]), dispatchCols(['code', 'invoice_id', 'order_id', 'dispatch_date', 'courier', 'lr_awb_number', 'expected_delivery', 'status']), { onRow: 'edit-dispatches', empty: `Nothing in ${seg[1]}` })}`);
  };
  const load = async () => { rows = (await api.list('dispatches', { limit: 2000 })).rows; render(); };
  on(el, 'click', '[data-tab]', (_, b) => { tab = b.dataset.tab; render(); });
  on(el, 'click', '[data-act=new]', () => editRecord('dispatches', null, { onSaved: load }));
  wireRows(el, load);
  await load();
}

export default {
  id: 'billing',
  nav: [
    { path: '/billing', label: 'Billing', icon: 'receipt', group: 'Logistics', order: 10 },
    { path: '/invoices', label: 'Invoices', icon: 'doc', group: 'Logistics', order: 20 },
    { path: '/dispatch', label: 'Dispatch & POD', icon: 'truck', group: 'Logistics', order: 30 },
  ],
  routes: {
    '/billing': overview,
    '/billing/:orderId': orderBilling,
    // ?payment_status=Overdue · ?dispatch_status=Dispatch%20Pending · ?order_id=5
    '/invoices': (el, _, query) => crudPage(el, 'invoices', {
      title: 'Customer Invoices',
      subtitle: Object.values(query).join(' · ') || 'Every customer invoice, across all POs',
      filters: query,
      actions: Object.keys(query).length ? btn('Show all', { href: '#/invoices' }) : '',
    }),
    '/dispatch': board,
  },
};
