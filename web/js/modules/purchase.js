// Modules 3, 4, 6 — purchase planning, vendor quote comparison + finalization, purchase orders and invoices.
import { api } from '../core/api.js';
import { html, on, header, card, table, cols, btn, badge, stat, stats, tabs, progress, empty, toast, fail, money, number, fmtDate, sheet } from '../core/ui.js';
import { crudPage, editRecord, fields, readForm, wire, allowed } from '../core/form.js';
import { round2, today } from '/shared/format.js';

const share = (a, b) => (b ? (100 * a) / b : 0);
const pendingCell = v => (v > 0 ? html`<span class="p-pending">${number(v)}</span>` : number(v));

// ---------- Module 3: Customer PO → Required → Purchased → Pending, every open PO
async function planning(el, _, query) {
  const only = query.pending === '1';
  const { orders, summary: s } = await api.get('/api/purchase/pending', { pending: only ? 1 : '' });
  const lineCols = cols('order_items', ['item', 'qty', 'unit', 'purchased_qty', { key: 'pending_qty', fmt: pendingCell }, 'vendor',
    { key: 'bar', label: '', fmt: (_, r) => progress(share(r.purchased_qty, r.qty)) }]);
  el.innerHTML = String(html`
    ${header({ title: 'Purchase Planning', subtitle: 'What needs to be purchased: Customer PO → Required → Purchased → Pending, live for every open PO.' })}
    ${stats([
      stat('Open POs to buy for', number(s.orders)),
      stat('Lines pending', number(s.pending_lines), { t: s.pending_lines ? 'orange' : 'green' }),
      stat('Lines fully purchased', number(s.done_lines), { sub: `of ${number(s.lines)}`, t: 'green' }),
    ])}
    ${tabs([{ id: 'all', label: 'All lines' }, { id: 'pending', label: 'Pending only', count: s.pending_lines }], only ? 'pending' : 'all')}
    ${orders.length ? orders.map(o => card(html`<a href="#/purchase/${o.id}">${o.code} · ${o.project_name}</a>`, html`
      <p class="p-meta muted">${o.customer ?? '—'} · PO ${o.po_number}${o.delivery_date ? ` · Delivery ${fmtDate(o.delivery_date)}` : ''}</p>
      ${table(o.lines, lineCols, { href: () => `#/purchase/${o.id}` })}`,
    { actions: html`<span class="muted">${number(o.purchased)} / ${number(o.required)}</span>${progress(share(o.purchased, o.required))}${badge(o.status)}` }))
    : empty(only ? 'Nothing pending — every open PO is fully purchased.' : 'No open PO has material to purchase yet.')}`);
  on(el, 'click', '[data-tab]', (_, t) => { location.hash = t.dataset.tab === 'pending' ? '/purchase?pending=1' : '/purchase'; });
}

// ---------- Modules 4 + 6: one PO's purchase workspace
async function workspace(el, { orderId }) {
  let d;
  const render = async () => {
    d = await api.get(`/api/purchase/order/${orderId}`);
    const { order: o, lines, purchase_orders: pos, purchase_invoices: invs, totals: t } = d;
    const canQ = allowed('quotations'), canPO = allowed('purchase_orders'), canPI = allowed('purchase_invoices');
    const poOf = new Map(pos.filter(p => p.quotation_id && p.status !== 'Cancelled').map(p => [p.quotation_id, p]));
    const quoteCols = cols('quotations', ['vendor_id', 'quotation_number', 'qty', 'price', 'discount', 'gst_pct', 'freight', 'other_charges',
      { key: 'final_cost', fmt: (v, q) => (q.lowest ? html`<b data-lowest>${money(v)}</b> ${badge('Lowest', 'green')}` : money(v)) },
      { key: 'selected', label: 'Status', fmt: (v, q) => html`${+v ? badge('Finalized') : ''} ${poOf.has(q.id) ? badge(poOf.get(q.id).vpo_number, 'blue') : ''}` },
      { key: 'act', label: '', align: 'right', fmt: (_, q) => (!+q.selected ? (canQ ? btn('Finalize', { act: 'finalize', kind: 'secondary sm' }) : '')
        : !poOf.has(q.id) && canPO ? btn('Create PO', { act: 'create-po', kind: 'primary sm' }) : '') }]);
    const lineCard = l => card(html`${l.item}${l.description ? html` <span class="muted p-desc">${l.description}</span>` : ''}`, html`
      ${+l.requires_purchase ? html`<div class="bar-row"><span>Purchased</span>${progress(share(l.purchased_qty, l.qty))}<span>${number(l.purchased_qty)} / ${number(l.qty)} ${l.unit ?? ''}</span></div>` : ''}
      ${table(l.quotations, quoteCols, { onRow: 'edit-q', empty: 'No vendor quotations yet' })}`, {
      cls: 'p-line',
      actions: html`${!+l.requires_purchase ? badge('No purchase needed', 'gray') : l.pending_qty > 0 ? badge(`${number(l.pending_qty)} pending`, 'orange') : badge('Purchased', 'green')}
        ${canQ ? btn('Add quotation', { act: 'new-q', icon: 'plus', kind: 'secondary sm', attrs: `data-line="${+l.id}" data-qty="${+l.qty || ''}"` }) : ''}`,
    });
    el.innerHTML = String(html`
      ${header({ title: o.project_name, subtitle: `${o.code} · ${o._ref?.customer_id ?? ''} · PO ${o.po_number}`, back: `#/orders/${o.id}`, actions: badge(o.status) })}
      ${stats([
        stat('Required', number(t.required)),
        stat('Purchased', number(t.purchased), { t: 'blue' }),
        stat('Pending', number(t.pending), { t: t.pending ? 'orange' : 'green' }),
        stat('Purchase orders', money(t.po_value), { sub: `${money(t.po_total)} with GST` }),
        stat('Purchase invoices', money(t.invoice_value), { sub: `${money(t.invoice_total)} with GST` }),
      ])}
      ${lines.length ? lines.map(lineCard) : empty('No line items on this PO yet — add them on the Customer PO.')}
      ${card('Purchase Orders', table(pos, cols('purchase_orders', ['vpo_number', 'po_date', 'vendor_id', 'order_item_id', 'qty', 'price', 'total', 'delivery_date', 'status',
        { key: 'act', label: '', align: 'right', fmt: (_, p) => (canPI && p.status !== 'Cancelled' ? btn('Invoice', { act: 'new-pi', icon: 'plus', kind: 'secondary sm' }) : '') }]),
      { onRow: 'edit-po', empty: 'No purchase orders yet', foot: { vpo_number: 'Total', total: money(t.po_total) } }),
      { actions: canPO ? btn('Add PO', { act: 'new-po', icon: 'plus', kind: 'secondary sm' }) : '' })}
      ${card('Purchase Invoices', table(invs, cols('purchase_invoices', ['invoice_number', 'invoice_date', 'vendor_id', 'purchase_order_id', 'order_item_id', 'qty', 'value', 'gst_amount', 'total', 'received_status']),
      { onRow: 'edit-pi', empty: 'No purchase invoices yet', foot: { invoice_number: 'Total', value: money(t.invoice_value), total: money(t.invoice_total) } }),
      { actions: canPI ? btn('Add invoice', { act: 'add-pi', icon: 'plus', kind: 'secondary sm' }) : '' })}`);
    el.querySelectorAll('[data-lowest]').forEach(b => b.closest('tr').classList.add('hl'));
  };
  await render();
  const reload = () => render().catch(fail);
  const fixed = () => ({ order_id: d.order.id });
  const rowId = t => +t.closest('tr').dataset.id;
  const rowAct = (act, fn) => on(el, 'click', `tr[data-act=${act}]`, (e, tr) => { if (!e.target.closest('button,a')) fn(+tr.dataset.id); });

  rowAct('edit-q', id => editRecord('quotations', id, { fixed: fixed(), onSaved: reload }));
  rowAct('edit-po', id => editRecord('purchase_orders', id, { fixed: fixed(), onSaved: reload }));
  rowAct('edit-pi', id => editRecord('purchase_invoices', id, { fixed: fixed(), onSaved: reload }));
  on(el, 'click', '[data-act=new-q]', (_, b) => editRecord('quotations', null, { fixed: { ...fixed(), order_item_id: +b.dataset.line }, defaults: { qty: b.dataset.qty }, onSaved: reload }));
  on(el, 'click', '[data-act=new-po]', () => editRecord('purchase_orders', null, { fixed: fixed(), onSaved: reload }));
  on(el, 'click', '[data-act=add-pi]', () => editRecord('purchase_invoices', null, { fixed: fixed(), onSaved: reload }));
  on(el, 'click', '[data-act=new-pi]', (_, b) => {
    const p = d.purchase_orders.find(x => x.id === rowId(b)), value = round2(p.qty * p.price);
    editRecord('purchase_invoices', null, {
      fixed: { ...fixed(), purchase_order_id: p.id, vendor_id: p.vendor_id, order_item_id: p.order_item_id },
      defaults: { qty: p.qty, value, gst_amount: round2((value * (+p.gst_pct || 0)) / 100) },
      title: `Purchase Invoice · ${p.vpo_number}`, onSaved: reload,
    });
  });
  on(el, 'click', '[data-act=finalize]', async (_, b) => {
    try { await api.post(`/api/purchase/quotations/${rowId(b)}/finalize`); toast('Vendor finalized'); reload(); } catch (x) { fail(x); }
  });
  on(el, 'click', '[data-act=create-po]', (_, b) => {
    const qid = rowId(b);
    const s = sheet({
      title: 'Create Purchase Order',
      body: html`<p class="muted">Vendor, product, quantity, price and GST come from the finalized quotation.</p>
        <form class="form" novalidate>${fields('purchase_orders', { po_date: today() }, { keys: ['vpo_number', 'po_date', 'delivery_date', 'payment_terms', 'po_attachment'] })}</form>`,
      footer: html`<span class="grow"></span>${btn('Cancel', { act: 'close-sheet' })}${btn('Create PO', { act: 'save', kind: 'primary', icon: 'check' })}`,
    });
    const form = s.el.querySelector('form'), live = wire(form, 'purchase_orders');
    on(s.el, 'click', '[data-act=save]', async () => {
      if (!form.reportValidity()) return;
      try {
        const po = await api.post(`/api/purchase/quotations/${qid}/create-po`, readForm(form, 'purchase_orders'));
        await live.upload(po.id);
        toast(`Purchase order ${po.vpo_number} created`); s.close(); reload();
      } catch (x) { fail(x); }
    });
  });
}

export default {
  id: 'purchase',
  nav: [
    { path: '/purchase', label: 'Purchase Planning', icon: 'cart', group: 'Purchase', order: 10 },
    { path: '/quotations', label: 'Vendor Quotes', icon: 'scale', group: 'Purchase', order: 20 },
    { path: '/purchase-orders', label: 'Purchase Orders', icon: 'receipt', group: 'Purchase', order: 30 },
    { path: '/purchase-invoices', label: 'Purchase Invoices', icon: 'receipt', group: 'Purchase', order: 40 },
    { path: '/vendors', label: 'Vendors', icon: 'users', group: 'Purchase', order: 50 },
  ],
  routes: {
    '/purchase': planning,
    '/purchase/:orderId': workspace,
    '/quotations': el => crudPage(el, 'quotations', { rowButtons: true,
      title: 'Vendor Quotes', subtitle: 'Every vendor price received is kept for reference. Compare and finalize inside each PO’s purchase workspace.',
      keys: ['code', 'order_id', 'order_item_id', 'vendor_id', 'quotation_date', 'qty', 'price', 'gst_pct', 'final_cost', { key: 'selected', label: 'Status', fmt: v => (+v ? badge('Finalized') : '') }],
    }),
    '/purchase-orders': el => crudPage(el, 'purchase_orders', { rowButtons: true,
      subtitle: 'Orders placed on vendors against customer POs.',
      keys: ['vpo_number', 'po_date', 'order_id', 'vendor_id', 'order_item_id', 'qty', 'price', 'total', 'delivery_date', 'status'],
    }),
    '/purchase-invoices': el => crudPage(el, 'purchase_invoices', { rowButtons: true, subtitle: 'Vendor invoices for purchased material, with serial numbers and receiving status.' }),
    '/vendors': el => crudPage(el, 'vendors', { rowButtons: true }),
  },
};
