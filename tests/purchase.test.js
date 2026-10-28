import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helper.js';

const app = await startApp();
after(() => app.close());
const admin = await app.as('admin');
const buyer = await app.as('purchase');

async function order(items) {
  const cust = await admin.create('customers', { name: `Cust ${Math.random()}` });
  const o = await admin.create('orders', { customer_id: cust.id, po_number: 'PO-1', project_name: 'Office Fitout', po_value: 1000000, project_type: 'Supply Only' });
  const lines = [];
  for (const it of items) lines.push(await admin.create('order_items', { order_id: o.id, ...it }));
  return { o, lines };
}
const vendor = name => buyer.create('vendors', { name });

test('pending math: HP Laptop 20 required, 15 purchased → 5 pending (cancelled VPOs ignored)', async () => {
  const { o, lines: [laptop, labour] } = await order([{ item: 'HP Laptop', qty: 20 }, { item: 'Installation', qty: 1, requires_purchase: 0 }]);
  const abc = await vendor('ABC Distributors');
  await buyer.create('purchase_orders', { order_id: o.id, order_item_id: laptop.id, vendor_id: abc.id, vpo_number: 'VPO-1', qty: 15, price: 50000 });
  await buyer.create('purchase_orders', { order_id: o.id, order_item_id: laptop.id, vendor_id: abc.id, vpo_number: 'VPO-2', qty: 5, price: 50000, status: 'Cancelled' });
  const l = await buyer.one('order_items', laptop.id);
  assert.deepEqual([l.purchased_qty, l.pending_qty, l.vendor], [15, 5, 'ABC Distributors']);
  assert.equal((await buyer.one('order_items', labour.id)).pending_qty, 0);

  const rep = await buyer.get(`/api/purchase/pending?order_id=${o.id}`);
  assert.equal(rep.orders.length, 1);
  assert.deepEqual(rep.orders[0].lines.map(x => [x.item, x.qty, x.purchased_qty, x.pending_qty]), [['HP Laptop', 20, 15, 5]]);
  assert.deepEqual([rep.orders[0].required, rep.orders[0].purchased, rep.orders[0].pending], [20, 15, 5]);
  await buyer.create('purchase_orders', { order_id: o.id, order_item_id: laptop.id, vendor_id: abc.id, vpo_number: 'VPO-3', qty: 5, price: 50000 });
  assert.equal((await buyer.get(`/api/purchase/pending?order_id=${o.id}&pending=1`)).orders.length, 0);
});

test('vendor comparison: landed cost, lowest flag, finalize keeps every quote, create PO + invoice', async () => {
  const { o, lines: [fw] } = await order([{ item: 'Firewall', qty: 2 }]);
  const [a, b, c] = await Promise.all(['Vendor A', 'Vendor B', 'Vendor C'].map(vendor));
  const quote = (v, price) => buyer.create('quotations', { order_id: o.id, order_item_id: fw.id, vendor_id: v.id, qty: 2, price, gst_pct: 18 });
  const qa = await quote(a, 200000), qb = await quote(b, 192500), qc = await quote(c, 197500);
  assert.deepEqual([qa.final_cost, qb.final_cost, qc.final_cost], [472000, 454300, 466100]); // spec: Vendor B ₹4,54,300

  assert.equal((await buyer.raw('POST', `/api/purchase/quotations/${qb.id}/create-po`, { vpo_number: 'VPO-9' })).status, 409);
  await buyer.post(`/api/purchase/quotations/${qa.id}/finalize`);
  await buyer.post(`/api/purchase/quotations/${qb.id}/finalize`);
  const { rows } = await buyer.list('quotations', { order_item_id: fw.id, sort: 'id' });
  assert.deepEqual(rows.map(q => q.selected), [0, 1, 0]);

  const po = await buyer.post(`/api/purchase/quotations/${qb.id}/create-po`, { vpo_number: 'VPO-9' });
  assert.deepEqual([po.vendor_id, po.order_item_id, po.order_id, po.qty, po.price, po.gst_pct, po.total], [b.id, fw.id, o.id, 2, 192500, 18, 454300]);
  assert.ok(po.po_date);

  const ws = await buyer.get(`/api/purchase/order/${o.id}`);
  const line = ws.lines.find(l => l.id === fw.id);
  assert.deepEqual(line.quotations.map(q => [q.vendor_id, q.lowest, q.selected]), [[b.id, 1, 1], [c.id, 0, 0], [a.id, 0, 0]]);
  assert.deepEqual([line.purchased_qty, line.pending_qty, line.vendor], [2, 0, 'Vendor B']);
  assert.equal(ws.totals.po_total, 454300);

  const inv = await buyer.create('purchase_invoices', { order_id: o.id, purchase_order_id: po.id, invoice_number: 'B-77' });
  assert.deepEqual([inv.vendor_id, inv.order_item_id, inv.qty, inv.value, inv.gst_amount, inv.total], [b.id, fw.id, 2, 385000, 69300, 454300]);
});

test('roles: engineer cannot write quotations or open purchase routes; accounts can', async () => {
  const { o, lines: [fw] } = await order([{ item: 'Switch', qty: 5 }]);
  const v = await vendor('XYZ Networks');
  const eng = await app.as('engineer');
  assert.equal((await eng.raw('POST', '/api/e/quotations', { order_id: o.id, order_item_id: fw.id, vendor_id: v.id, qty: 5, price: 1 })).status, 403);
  assert.equal((await eng.raw('GET', '/api/purchase/pending')).status, 403);
  const acc = await app.as('accounts');
  assert.equal((await acc.raw('GET', `/api/purchase/order/${o.id}`)).status, 200);
});

test('alert: pending purchase with delivery due within 7 days', async () => {
  const { o } = await order([{ item: 'Router', qty: 3 }]);
  await admin.update('orders', o.id, { delivery_date: new Date().toISOString().slice(0, 10) });
  const alerts = await buyer.get('/api/alerts');
  assert.ok(alerts.some(a => a.module === 'purchase' && a.href === `#/purchase/${o.id}` && a.level === 'warn'));
});
