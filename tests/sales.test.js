import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helper.js';
import { computeStatus } from '../server/modules/sales.js';

const app = await startApp();
after(() => app.close());
const admin = await app.as('admin');
const sales = await app.as('sales');
const cust = await sales.create('customers', { name: 'Acme Corp' });
const vendor = await admin.create('vendors', { name: 'Ingram' });
const status = async id => (await sales.one('orders', id)).status;
const touch = id => sales.update('orders', id, { remarks: `touched ${Date.now()}` }); // re-runs the status engine
const newOrder = (o = {}) => sales.create('orders', { customer_id: cust.id, po_number: 'PO-1', project_name: 'Project ABC', po_value: 200000, gst_amount: 36000, ...o });
const invoice = (order_id, amount, o = {}) => admin.create('invoices', { order_id, invoice_number: `INV-${Math.random()}`, invoice_date: '2026-10-01', amount, gst_amount: amount * 0.18, ...o });
const pay = (inv) => admin.create('payments', { invoice_id: inv.id, payment_date: '2026-10-20', amount: inv.total });

test('Module 2: pending billing = PO value − Σ invoices; received / outstanding', async () => {
  const o = await newOrder({ po_value: 1000000, gst_amount: 180000 });
  const inv1 = await invoice(o.id, 300000);
  await invoice(o.id, 400000);
  await invoice(o.id, 200000);
  await pay(inv1);
  const r = await sales.one('orders', o.id);
  assert.equal(r.billed, 900000);
  assert.equal(r.pending_billing, 100000);
  assert.equal(r.received, 354000);
  assert.equal(r.outstanding, 900000 * 1.18 - 354000);
  const { rows } = await sales.list('orders', { id: o.id });
  assert.equal(rows[0].pending_billing, 100000);
});

test('GRN defaults follow GRN Required', async () => {
  const o = await newOrder({ grn_required: 1 });
  assert.equal(o.grn_status, 'GRN Pending');
  assert.equal((await sales.update('orders', o.id, { grn_required: 0 })).grn_status, 'Not Required');
  assert.equal((await newOrder()).grn_status, 'Not Required');
});

test('Supply Only: PO → purchase → billing → dispatch → GRN gate → payment → completed', async () => {
  const o = await newOrder({ project_type: 'Supply Only', grn_required: 1 });
  assert.equal(o.status, 'PO Received');
  const line = await sales.create('order_items', { order_id: o.id, item: 'Firewall', qty: 2, sell_price: 100000 });
  await admin.create('quotations', { order_id: o.id, order_item_id: line.id, vendor_id: vendor.id, qty: 2, price: 80000 });
  assert.equal(await status(o.id), 'Purchase Planning');
  const vpo = await admin.create('purchase_orders', { order_id: o.id, order_item_id: line.id, vendor_id: vendor.id, vpo_number: 'V1', qty: 1, price: 80000 });
  assert.equal(await status(o.id), 'Purchase Partially Completed');
  await admin.update('purchase_orders', vpo.id, { qty: 2 });
  assert.equal(await status(o.id), 'Purchase Completed');
  const i1 = await invoice(o.id, 100000);
  assert.equal(await status(o.id), 'Billing Partially Completed');
  const i2 = await invoice(o.id, 100000);
  assert.equal(await status(o.id), 'Billing Completed');
  const d1 = await admin.create('dispatches', { order_id: o.id, invoice_id: i1.id, status: 'Dispatched' });
  assert.equal(await status(o.id), 'Dispatch Partially Completed');
  const d2 = await admin.create('dispatches', { order_id: o.id, invoice_id: i2.id, status: 'In Transit' });
  assert.equal(await status(o.id), 'Dispatch Completed');
  await admin.update('dispatches', d1.id, { status: 'Delivered', delivery_date: '2026-10-05' });
  await admin.update('dispatches', d2.id, { status: 'Delivered', delivery_date: '2026-10-05' });
  assert.equal(await status(o.id), 'Delivery Completed', 'GRN pending holds the order');
  await sales.update('orders', o.id, { grn_status: 'GRN Completed' });
  assert.equal(await status(o.id), 'Payment Pending', 'Supply Only skips installation');
  await pay(await admin.one('invoices', i1.id));
  assert.equal(await status(o.id), 'Payment Pending');
  await pay(await admin.one('invoices', i2.id));
  assert.equal(await status(o.id), 'Order Completed');
});

test('Supply + Installation: delivery → installation → sign-off → handover → final invoice → completed', async () => {
  const o = await newOrder({ project_type: 'Supply + Installation', po_value: 300000 });
  const line = await sales.create('order_items', { order_id: o.id, item: 'Switch', qty: 2, sell_price: 100000 });
  await admin.create('purchase_orders', { order_id: o.id, order_item_id: line.id, vendor_id: vendor.id, vpo_number: 'V2', qty: 2, price: 80000 });
  const mat = await invoice(o.id, 200000);
  assert.equal(await status(o.id), 'Billing Completed', 'material value billed; installation billed later');
  await admin.create('dispatches', { order_id: o.id, invoice_id: mat.id, status: 'Delivered', delivery_date: '2026-10-05' });
  assert.equal(await status(o.id), 'Installation Pending');
  app.db.prepare('INSERT INTO plan_days (order_id, day_no) VALUES (?, 1)').run(o.id);
  await touch(o.id);
  assert.equal(await status(o.id), 'Installation In Progress');
  app.db.prepare('INSERT INTO installation_reports (order_id, signed) VALUES (?, 1)').run(o.id);
  await touch(o.id);
  assert.equal(await status(o.id), 'Installation Completed');
  app.db.prepare("UPDATE orders SET handover_status = 'Handover Submitted' WHERE id = ?").run(o.id);
  await touch(o.id);
  assert.equal(await status(o.id), 'Handover Pending');
  app.db.prepare("UPDATE orders SET handover_status = 'Handover Completed' WHERE id = ?").run(o.id);
  await touch(o.id);
  assert.equal(await status(o.id), 'Handover Completed');
  const fin = await invoice(o.id, 100000, { invoice_type: 'Installation' });
  assert.equal(await status(o.id), 'Payment Pending');
  await pay(await admin.one('invoices', mat.id));
  await pay(await admin.one('invoices', fin.id));
  assert.equal(await status(o.id), 'Order Completed');
});

test('Installation Only without material skips purchase and dispatch; cancelled wins', async () => {
  const o = await newOrder({ project_type: 'Installation Only' });
  assert.equal(o.status, 'Installation Pending');
  assert.equal((await sales.update('orders', o.id, { cancelled: 1 })).status, 'Cancelled');
  assert.equal((await sales.update('orders', o.id, { cancelled: 0 })).status, 'Installation Pending');
});

test('computeStatus is pure', () => {
  const base = { project_type: 'Supply Only', po_value: 100, billed: 100, invoices: 1, lines: 1, lines_bought: 1, ship: 1, dispatched: 1, delivered: 1, unpaid: 0 };
  assert.equal(computeStatus(base), 'Order Completed');
  assert.equal(computeStatus({ ...base, lines_bought: 0, any_bought: 0, quotes: 0 }), 'PO Received');
  assert.equal(computeStatus({ ...base, grn_required: 1, grn_status: 'GRN Received' }), 'Delivery Completed');
  assert.equal(computeStatus({ ...base, project_type: 'Supply + Installation', material_value: 100 }), 'Installation Pending');
  assert.equal(computeStatus({ ...base, override: 1, signed: 1, project_type: 'Other', installation_required: 1, material_value: 100, handover_status: 'Handover Completed', unpaid: 1 }), 'Payment Pending');
  assert.equal(computeStatus({ ...base, cancelled: 1 }), 'Cancelled');
});
