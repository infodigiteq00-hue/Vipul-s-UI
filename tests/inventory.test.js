import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helper.js';
import { today } from '../shared/format.js';

const app = await startApp();
after(() => app.close());

const admin = await app.as('admin');
const store = await app.as('purchase');
const cust = await admin.create('customers', { name: 'Acme Corp' });
const order = await admin.create('orders', { customer_id: cust.id, po_number: 'PO-7', project_name: 'Branch Firewalls', po_value: 500000, warranty_months: 36 });
const fw = await admin.create('order_items', { order_id: order.id, item: 'Firewall', qty: 5, sell_price: 100000, serial_tracked: 1 });
const cable = await admin.create('order_items', { order_id: order.id, item: 'Cat6 cable', qty: 10, unit: 'Box', sell_price: 5000 });
const ven = await admin.create('vendors', { name: 'NetSupply' });
const vpo = await admin.create('purchase_orders', { order_id: order.id, order_item_id: fw.id, vendor_id: ven.id, vpo_number: 'VPO-1', qty: 5, price: 80000 });
const cancelled = await admin.create('purchase_orders', { order_id: order.id, order_item_id: fw.id, vendor_id: ven.id, vpo_number: 'VPO-X', qty: 5, price: 80000, status: 'Cancelled' });
const pinv = await admin.create('purchase_invoices', { order_id: order.id, purchase_order_id: vpo.id, vendor_id: ven.id, order_item_id: fw.id, invoice_number: 'NS-100', qty: 5 });
await admin.create('purchase_orders', { order_id: order.id, order_item_id: cable.id, vendor_id: ven.id, vpo_number: 'VPO-2', qty: 10, price: 4000 });

const status = async () => [(await admin.one('purchase_invoices', pinv.id)).received_status, (await admin.one('purchase_orders', vpo.id)).status];

test('receive with serials creates one stock row per serial and updates purchase statuses', async () => {
  const { rows } = await store.post('/api/inventory/receive', { order_item_id: fw.id, purchase_invoice_id: pinv.id, serials: 'FW-001\nFW-002\n FW-003 ', warehouse: 'Main', warranty_start: '2026-10-10' });
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(r => [r.serial_number, r.qty, r.item, r.order_id, r.received_date]), ['FW-001', 'FW-002', 'FW-003'].map(s => [s, 1, 'Firewall', order.id, today()]));
  assert.equal(rows[0].warranty_end, '2029-10-09');
  assert.equal(rows[0].customer, 'Acme Corp');
  assert.deepEqual(await status(), ['Partially Received', 'Partially Received']);
  assert.equal((await admin.one('purchase_orders', cancelled.id)).status, 'Cancelled');
  const items = await admin.list('order_items', { order_id: order.id });
  assert.equal(items.rows.find(r => r.id === fw.id).received_qty, 3);
  assert.equal(items.rows.find(r => r.id === cable.id).received_qty, 0);
});

test('over-receive and duplicate serials are rejected unless forced', async () => {
  const over = await store.raw('POST', '/api/inventory/receive', { order_item_id: fw.id, serials: ['A', 'B', 'C'] });
  assert.equal(over.status, 400);
  assert.match(over.body.error, /Only 2 pending/);
  assert.equal((await store.raw('POST', '/api/inventory/receive', { order_item_id: fw.id, serials: ['FW-001'] })).status, 409);
  assert.equal((await store.raw('POST', '/api/inventory/receive', { order_item_id: cable.id, qty: 11 })).status, 400);
  const { rows } = await store.post('/api/inventory/receive', { order_item_id: cable.id, qty: 11, batch_number: 'B-9', force: true });
  assert.deepEqual(rows.map(r => [r.qty, r.batch_number, r.serial_number]), [[11, 'B-9', null]]);
});

test('fully received → Received; deleting a receipt rolls back', async () => {
  const { rows } = await store.post('/api/inventory/receive', { order_item_id: fw.id, purchase_invoice_id: pinv.id, qty: 2 });
  assert.equal(rows.length, 2, 'serial-tracked lines get one row per unit even without serials');
  assert.deepEqual(await status(), ['Received', 'Received']);
  await admin.del(`/api/e/stock/${rows[0].id}`);
  assert.deepEqual(await status(), ['Partially Received', 'Partially Received']);
});

test('generic stock save defaults item, order and warranty end', async () => {
  const s = await store.create('stock', { order_item_id: cable.id, qty: 1, warranty_start: '2027-01-31' });
  assert.equal(s.item, 'Cat6 cable');
  assert.equal(s.order_id, order.id);
  assert.equal(s.warranty_end, '2030-01-30');
  assert.ok(s.warranty_days_left > 1000);
  const kept = await store.create('stock', { item: 'Spare SFP', qty: 2, warranty_start: '2026-01-01', warranty_end: '2026-06-30' });
  assert.equal(kept.warranty_end, '2026-06-30');
  assert.ok(kept.warranty_days_left < 0);
});

test('pending report and serial lookup', async () => {
  const pending = await store.get('/api/inventory/pending');
  const line = pending.rows.find(r => r.id === fw.id);
  assert.deepEqual([line.purchased, line.received, line.pending, line.vendor, line.order_code], [5, 4, 1, 'NetSupply', order.code]);
  assert.ok(!pending.rows.some(r => r.id === cable.id), 'over-received lines are not pending');
  const all = await store.get(`/api/inventory/pending?order_id=${order.id}`);
  assert.equal(all.rows.length, 2);
  const hit = await store.get('/api/inventory/serial/fw-002');
  assert.equal(hit.stock.serial_number, 'FW-002');
  assert.equal(hit.order.id, order.id);
  assert.equal(hit.customer.name, 'Acme Corp');
  assert.equal((await store.raw('GET', '/api/inventory/serial/NOPE')).status, 404);
  const sum = await store.get('/api/inventory/summary');
  assert.ok(sum.status['In Stock'] >= 4);
  assert.deepEqual(sum.warehouses, ['Main']);
  assert.equal((await (await app.as('accounts')).raw('POST', '/api/inventory/receive', { order_item_id: fw.id, qty: 1 })).status, 403);
});
