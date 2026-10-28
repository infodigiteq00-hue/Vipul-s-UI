import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helper.js';
import { orderMargins, marginTotals } from '../server/modules/margins.js';

const app = await startApp();
after(() => app.close());
const admin = await app.as('admin');
const vendor = await admin.create('vendors', { name: 'Vendor A' });
const vendorB = await admin.create('vendors', { name: 'Vendor B' });

/** Order with one line per entry: [item, qty, sell_price, requires_purchase?] */
async function order(lines, extra = {}) {
  const cust = extra.customer_id ? null : await admin.create('customers', { name: `Customer ${Math.random()}` });
  const o = await admin.create('orders', { customer_id: cust?.id, po_number: 'PO-1', project_name: 'Project', project_type: 'Supply Only', po_value: lines.reduce((s, l) => s + l[1] * l[2], 0), ...extra });
  const items = [];
  for (const [item, qty, sell_price, requires_purchase = 1] of lines) items.push(await admin.create('order_items', { order_id: o.id, item, qty, sell_price, requires_purchase }));
  return { o, items };
}
const quote = (it, price, data = {}) => admin.create('quotations', { order_id: it.order_id, order_item_id: it.id, vendor_id: vendor.id, qty: it.qty, price, selected: 1, ...data });
const vpo = (it, price, data = {}) => admin.create('purchase_orders', { order_id: it.order_id, order_item_id: it.id, vendor_id: vendor.id, vpo_number: 'VPO-1', qty: it.qty, price, ...data });

test('spec example: ₹5,00,000 − ₹4,25,000 = ₹75,000 = 15%', async () => {
  const { o, items: [line] } = await order([['Firewall', 1, 500000]], { other_costs: 25000 });
  await quote(line, 425000);
  const m = await admin.get(`/api/margins/order/${o.id}`);
  assert.equal(m.po_value, 500000);
  assert.equal(m.estimated_cost, 425000);
  assert.equal(m.gross_profit, 75000);
  assert.equal(m.gross_margin_pct, 15);
  assert.equal(m.final_estimated, 50000);
  assert.equal(m.final_actual, 475000); // nothing billed or purchased yet: PO value − other costs
  assert.equal(m.costed, true);
  assert.equal(m.lines[0].source, 'Quote');
  assert.equal(m.lines[0].vendor, 'Vendor A');
  const t = marginTotals(app.db);
  assert.equal(t.gross_profit, 75000);
  assert.equal(t.gross_margin_pct, 15);

  await admin.create('invoices', { order_id: o.id, invoice_number: 'INV-1', invoice_date: '2026-10-01', amount: 300000 });
  await admin.create('purchase_invoices', { order_id: o.id, order_item_id: line.id, vendor_id: vendor.id, invoice_number: 'P-1', value: 200000 });
  const [billed] = orderMargins(app.db, [o.id]);
  assert.equal(billed.actual_cost, 200000);
  assert.equal(billed.final_actual, 300000 - 200000 - 25000);
});

test('VPO overrides quote; cancelled VPO ignored; quote charges count', async () => {
  const { o, items: [a, b] } = await order([['Switch', 2, 50000], ['Cable', 10, 1000]]);
  await quote(a, 45000);
  await vpo(a, 40000);
  await vpo(a, 1, { status: 'Cancelled' });
  await quote(b, 800, { discount: 500, freight: 300, other_charges: 200 });
  const m = await admin.get(`/api/margins/order/${o.id}`);
  const [la, lb] = m.lines;
  assert.equal(la.source, 'PO');
  assert.equal(la.cost, 80000);
  assert.equal(lb.source, 'Quote');
  assert.equal(lb.cost, 8000);
  assert.equal(m.estimated_cost, 88000);
  assert.equal(m.gross_profit, 110000 - 88000);
});

test('un-costed line flagged; no-purchase line costs 0', async () => {
  const { o, items: [a, b, c] } = await order([['Server', 1, 200000], ['UPS', 1, 50000], ['Installation', 1, 30000, 0]]);
  await quote(a, 150000);
  let m = await admin.get(`/api/margins/order/${o.id}`);
  assert.equal(m.costed, false);
  assert.equal(m.lines.find(l => l.id === b.id).cost, null);
  assert.equal(m.lines.find(l => l.id === c.id).cost, 0);
  // Uncosted PO is kept out of rows/totals and listed separately (dashboard too).
  let res = await admin.get('/api/margins?level=po');
  assert.equal(res.rows.find(r => r.key === o.id), undefined);
  assert.deepEqual(res.uncosted.orders.find(u => u.order_id === o.id) && { missing: res.uncosted.orders.find(u => u.order_id === o.id).missing_lines }, { missing: 1 });
  assert.equal((await admin.get('/api/margins?level=product')).rows.some(r => r.label === 'Server'), false);
  const { marginTotals } = await import('../server/modules/margins.js');
  assert.ok(marginTotals(app.db).uncosted.orders.some(u => u.order_id === o.id));
  await quote(b, 40000);
  m = await admin.get(`/api/margins/order/${o.id}`);
  assert.equal(m.costed, true);
  assert.equal(m.gross_profit, 280000 - 190000);
  res = await admin.get('/api/margins?level=po');
  assert.ok(res.rows.find(r => r.key === o.id));
  assert.equal(res.uncosted.orders.some(u => u.order_id === o.id), false);
});

test('levels group correctly; cancelled orders excluded', async () => {
  const cust = await admin.create('customers', { name: 'Grouped Ltd' });
  const sp = await app.as('sales', 'Riya Sales');
  const x = await order([['Widget-G', 1, 100000]], { customer_id: cust.id, salesperson_id: sp.id, project_name: 'Grouped Project' });
  const y = await order([['Widget-G', 2, 50000], ['Gadget-G', 1, 20000]], { customer_id: cust.id, salesperson_id: sp.id, project_name: 'Grouped Project' });
  await quote(x.items[0], 90000);
  await quote(y.items[0], 40000, { vendor_id: vendorB.id });
  await vpo(y.items[1], 15000, { vendor_id: vendorB.id });
  const z = await order([['Widget-G', 1, 999999]], { customer_id: cust.id, cancelled: 1 });
  await quote(z.items[0], 1);

  const level = async l => (await admin.get(`/api/margins?level=${l}`)).rows;
  const product = (await level('product')).find(r => r.label === 'Widget-G');
  assert.deepEqual([product.count, product.selling, product.cost, product.gross_profit], [2, 200000, 170000, 30000]);
  assert.equal(product.gross_margin_pct, 15);
  const customer = (await level('customer')).find(r => r.key === cust.id);
  assert.deepEqual([customer.count, customer.selling, customer.cost, customer.gross_profit], [2, 220000, 185000, 35000]);
  assert.equal((await level('salesperson')).find(r => r.key === sp.id).label, 'Riya Sales');
  assert.equal((await level('project')).find(r => r.key === 'Grouped Project').count, 2);
  const vb = (await level('vendor')).find(r => r.key === vendorB.id);
  assert.deepEqual([vb.count, vb.selling, vb.cost], [2, 120000, 95000]);
  const po = await admin.get('/api/margins?level=po');
  assert.ok(!po.rows.some(r => r.key === z.o.id));
  assert.ok(po.rows.every((r, i) => i === 0 || po.rows[i - 1].gross_profit >= r.gross_profit));
  assert.equal(po.totals.count, po.rows.length);
  assert.equal((await admin.raw('GET', `/api/margins/order/${z.o.id}`)).status, 404);
  assert.equal((await admin.raw('GET', '/api/margins?level=nope')).status, 400);
});

test('role guard: engineer blocked; admin, sales, purchase allowed', async () => {
  for (const [role, status] of [['engineer', 403], ['pm', 403], ['admin', 200], ['sales', 200], ['purchase', 200]]) {
    const c = await app.as(role);
    assert.equal((await c.raw('GET', '/api/margins?level=customer')).status, status, role);
  }
});
