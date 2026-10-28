// Module 7 — Material Receiving / Stock: Purchased → Received → Stock (serials, batch, warehouse, warranty).
import { api } from '../core/api.js';
import { html, raw, on, icon, entities, header, card, table, cols, btn, badge, stat, stats, tabs, progress, toast, fail, sheet, number, fmtDate, loading, errorBox, go } from '../core/ui.js';
import { editRecord, fields, readForm, wire, allowed } from '../core/form.js';
import { today } from '/shared/format.js';

const daysLeft = d => (d == null ? '' : d < 0 ? badge('Expired', 'red') : d <= 90 ? badge(`${d}d left`, 'orange') : badge(`${Math.floor(d / 30)} mo left`, 'gray'));
const stockCols = extra => cols('stock', ['code', 'item', 'serial_number', 'qty', ...extra,
  { key: 'order_id', label: 'Allocated To', fmt: (v, r) => (v ? html`${r._ref.order_id}<div class="muted">${r.customer ?? ''}</div>` : '—') },
  { key: 'warranty_end', fmt: (v, r) => (v ? html`${fmtDate(v)} ${daysLeft(r.warranty_days_left)}` : '—') }, 'status']);
const qtyCols = ['purchased', 'received', 'pending'].map(k => ({ key: k, label: k[0].toUpperCase() + k.slice(1), type: 'number', align: 'right' }));
const material = { key: 'item', label: 'Material', fmt: (v, r) => html`${v}${r.serial_tracked ? html` ${badge('Serial', 'gray')}` : ''}` };

async function stockList(el, _, query) {
  const sum = await api.get('/api/inventory/summary');
  const f = { status: query.status ?? '', warehouse: query.warehouse ?? '', q: '' };
  const all = Object.values(sum.status).reduce((a, b) => a + b, 0);
  el.innerHTML = String(html`
    ${header({
      title: 'Stock',
      subtitle: 'Every receipt with its serial, batch, warehouse, project and warranty.',
      actions: html`${btn('Pending to Receive', { href: '#/stock/pending', icon: 'clock' })}
        ${allowed('stock') ? html`${btn('', { act: 'new', icon: 'plus', title: 'Add stock manually' })}${btn('Receive Material', { href: '#/stock/receive', icon: 'truck', kind: 'primary' })}` : ''}`,
    })}
    ${tabs([{ id: '', label: 'All', count: all }, ...entities.stock.fields.status.options.map(s => ({ id: s, label: s, count: sum.status[s] ?? 0 }))], f.status)}
    <div class="toolbar">
      <label class="search">${icon('search', 15)}<input type="search" placeholder="Search material, serial, batch…" data-search></label>
      <select class="inv-select" data-wh><option value="">All warehouses</option>${sum.warehouses.map(w => html`<option ${raw(w === f.warehouse ? 'selected' : '')}>${w}</option>`)}</select>
      <span class="grow"></span><span class="muted" data-count></span>
    </div>
    <div data-list>${loading()}</div>`);
  const list = el.querySelector('[data-list]');
  async function reload() {
    try {
      const { rows, total } = await api.list('stock', { status: f.status, warehouse: f.warehouse, q: f.q, limit: 500 });
      list.innerHTML = String(table(rows, stockCols(['warehouse']), { onRow: 'edit', empty: f.q ? 'No matches' : 'No stock here yet' }));
      el.querySelector('[data-count]').textContent = `${total} ${total === 1 ? 'receipt' : 'receipts'}`;
    } catch (x) { list.innerHTML = String(errorBox(x)); }
  }
  let t;
  el.querySelector('[data-search]').addEventListener('input', ev => { clearTimeout(t); t = setTimeout(() => { f.q = ev.target.value.trim(); reload(); }, 160); });
  el.querySelector('[data-wh]').addEventListener('change', ev => { f.warehouse = ev.target.value; reload(); });
  on(el, 'click', '[data-tab]', (_, b) => {
    f.status = b.dataset.tab;
    el.querySelectorAll('[data-tab]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b); });
    reload();
  });
  on(el, 'click', '[data-act=new]', () => editRecord('stock', null, { onSaved: reload }));
  on(el, 'click', 'tr[data-act=edit]', (_, tr) => editRecord('stock', +tr.dataset.id, { onSaved: reload }));
  reload();
}

/** Sheet: receive one PO line — quantity or serial list, invoice, batch, warehouse, dates. */
async function receiveLine(line, warehouses, onDone) {
  const [pinv] = await api.options('purchase_invoices', { order_item_id: line.id });
  const rec = { qty: line.pending || null, received_date: today(), purchase_invoice_id: pinv?.id, _ref: { purchase_invoice_id: pinv?.label } };
  const s = sheet({
    title: `Receive ${line.item}`,
    body: html`<p class="muted">${line.order_code} · ${line.project_name} — purchased ${number(line.purchased)}, received ${number(line.received)}, <b>${number(line.pending)} pending</b></p>
      <form class="form" novalidate>
        <label class="field full inv-serials"><span class="lbl">Serial Numbers</span>
          <textarea name="serials" rows="5" placeholder="One per line — scan or paste"></textarea>
          <small data-n>${line.serial_tracked ? 'Serial-tracked: one stock row per unit' : 'Optional — one stock row per serial'}</small></label>
        ${fields('stock', rec, { keys: ['qty', 'purchase_invoice_id', 'batch_number', 'warehouse', 'received_date', 'warranty_start'] })}
        <datalist id="inv-wh">${warehouses.map(w => html`<option value="${w}">`)}</datalist>
      </form>`,
    footer: html`<span class="grow"></span>${btn('Cancel', { act: 'close-sheet' })}${btn('Receive', { act: 'save', kind: 'primary', icon: 'check' })}`,
  });
  const form = s.el.querySelector('form');
  wire(form, 'stock', rec, { order_id: line.order_id });
  form.elements.warehouse.setAttribute('list', 'inv-wh');
  form.querySelector('[data-key=warranty_start]').insertAdjacentHTML('beforeend', '<small>End date follows the PO warranty period</small>');
  const serials = () => form.elements.serials.value.split(/[\n,]+/).map(x => x.trim()).filter(Boolean);
  form.elements.serials.addEventListener('input', () => {
    const n = serials().length;
    if (n) form.elements.qty.value = n;
    form.elements.qty.readOnly = n > 0;
    if (n) s.el.querySelector('[data-n]').textContent = `${n} serial${n === 1 ? '' : 's'} — one stock row each`;
  });
  let busy = false;
  const save = async force => {
    if (busy || !form.reportValidity()) return;
    busy = true; s.el.classList.add('busy');
    try {
      const { rows } = await api.post('/api/inventory/receive', { ...readForm(form, 'stock'), serials: serials(), order_item_id: line.id, force });
      toast(`Received ${number(rows.reduce((a, r) => a + r.qty, 0))} × ${line.item}`);
      s.close(); onDone();
    } catch (x) {
      busy = false; s.el.classList.remove('busy');
      if (!force && (x.status === 409 || /pending to receive/.test(x.message)) && confirm(`${x.message}.\n\nReceive anyway?`)) return save(true);
      fail(x);
    }
  };
  form.addEventListener('submit', ev => { ev.preventDefault(); save(); });
  on(s.el, 'click', '[data-act=save]', () => save());
}

async function receive(el, _, query) {
  const orderId = +query.order || null;
  const write = allowed('stock');
  let lines = [], warehouses = [];
  async function render() {
    const [pend, orders, sum, mine, recent] = await Promise.all([
      api.get('/api/inventory/pending'), api.options('orders'), api.get('/api/inventory/summary'),
      orderId ? api.get('/api/inventory/pending', { order_id: orderId }) : { rows: [] },
      api.list('stock', { order_id: orderId, limit: 20 }),
    ]);
    lines = mine.rows; warehouses = sum.warehouses;
    const open = new Map();
    for (const r of pend.rows) open.set(r.order_id, (open.get(r.order_id) ?? 0) + 1);
    const opt = o => html`<option value="${o.id}" ${raw(o.id === orderId ? 'selected' : '')}>${o.label} · ${o.code}${open.has(o.id) ? ` — ${open.get(o.id)} line${open.get(o.id) > 1 ? 's' : ''} pending` : ''}</option>`;
    const [pendingOrders, rest] = [orders.filter(o => open.has(o.id)), orders.filter(o => !open.has(o.id))];
    el.innerHTML = String(html`
      ${header({ title: 'Receive Material', subtitle: 'Purchased → Received → Stock. Pick a Customer PO, then receive each line.', actions: btn('Pending to Receive', { href: '#/stock/pending', icon: 'clock' }) })}
      <div class="toolbar"><select class="inv-order" data-order>
        <option value="">Choose a Customer PO…</option>
        ${pendingOrders.length ? html`<optgroup label="Pending to receive">${pendingOrders.map(opt)}</optgroup>` : ''}
        ${rest.length ? html`<optgroup label="All Customer POs">${rest.map(opt)}</optgroup>` : ''}
      </select>${orderId ? btn('Open PO', { href: `#/orders/${orderId}`, kind: 'plain' }) : ''}</div>
      ${orderId ? card('PO Lines', table(lines, [material, { key: 'vendor', label: 'Vendor' }, ...qtyCols,
        { key: 'bar', label: '', fmt: (_, r) => progress(r.purchased ? (r.received / r.purchased) * 100 : 0) },
        { key: 'act', label: '', align: 'right', fmt: (_, r) => (write ? btn('Receive', { act: 'receive', attrs: `data-line="${r.id}"`, icon: 'truck' }) : '') },
      ], { empty: 'No material lines on this PO' })) : ''}
      ${card(orderId ? 'Receipts for this PO' : 'Recent Receipts', table(recent.rows, stockCols(['received_date']), { onRow: 'edit', empty: 'Nothing received yet' }))}`);
  }
  const reload = () => render().catch(fail);
  on(el, 'change', '[data-order]', ev => go(ev.target.value ? `/stock/receive?order=${ev.target.value}` : '/stock/receive'));
  on(el, 'click', '[data-act=receive]', (_, b) => receiveLine(lines.find(r => r.id === +b.dataset.line), warehouses, reload).catch(fail));
  on(el, 'click', 'tr[data-act=edit]', (_, tr) => editRecord('stock', +tr.dataset.id, { onSaved: reload }));
  await render();
}

async function pending(el) {
  const { rows } = await api.get('/api/inventory/pending');
  el.innerHTML = String(html`
    ${header({ title: 'Pending to Receive', subtitle: 'Purchased material not yet received into stock.', back: '#/stock', actions: btn('Receive Material', { href: '#/stock/receive', icon: 'truck', kind: 'primary' }) })}
    ${stats([
      stat('PO lines', number(rows.length)),
      stat('Customer POs', number(new Set(rows.map(r => r.order_id)).size)),
      stat('Units pending', number(rows.reduce((a, r) => a + r.pending, 0)), { t: rows.length ? 'orange' : '' }),
    ])}
    ${table(rows, [
      { key: 'order_code', label: 'Customer PO', fmt: (v, r) => html`${v}<div class="muted">${r.project_name}</div>` },
      { key: 'customer', label: 'Customer' }, material, { key: 'vendor', label: 'Vendor' }, ...qtyCols,
    ], { href: r => `#/stock/receive?order=${r.order_id}`, empty: 'Everything purchased has been received' })}`);
}

export default {
  id: 'inventory',
  nav: [
    { path: '/stock', label: 'Stock', icon: 'box', group: 'Purchase', order: 60 },
    { path: '/stock/receive', label: 'Receive Material', icon: 'truck', group: 'Purchase', order: 61 },
  ],
  routes: {
    '/stock': stockList,
    '/stock/receive': receive,
    '/stock/pending': pending,
  },
};
