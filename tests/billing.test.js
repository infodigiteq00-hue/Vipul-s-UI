import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helper.js';
import billing from '../server/modules/billing.js';
import { addDays, today } from '../shared/format.js';

const app = await startApp();
after(() => app.close());
const admin = await app.as('admin');
const cust = await admin.create('customers', { name: 'Acme Corp' });
let n = 0;
const newOrder = (extra = {}) => admin.create('orders', { customer_id: cust.id, po_number: `PO-${++n}`, project_name: `Project ${n}`, po_value: 1000000, ...extra });
const invoice = (order, amount, extra = {}) => admin.create('invoices', { order_id: order.id, invoice_number: `INV-${order.id}-${amount}-${++n}`, invoice_date: '2026-01-10', amount, ...extra });
const addPod = d => app.db.prepare("INSERT INTO documents (entity, record_id, order_id, category, name) VALUES ('dispatches', ?, ?, 'pod_document', 'pod.pdf')").run(d.id, d.order_id);

test('Module 2: 10L PO, invoices 3L + 4L + 2L → pending billing 1L, Partially Billed', async () => {
  const o = await newOrder();
  assert.equal((await admin.get(`/api/billing/order/${o.id}`)).billing_status, 'Billing Pending');
  for (const a of [300000, 400000, 200000]) await invoice(o, a);
  const b = await admin.get(`/api/billing/order/${o.id}`);
  assert.deepEqual([b.po_value, b.billed, b.pending_billing, b.billing_status, b.invoices.length], [1000000, 900000, 100000, 'Partially Billed', 3]);
  const row = (await admin.get('/api/billing/summary')).rows.find(r => r.id === o.id);
  assert.deepEqual([row.billed, row.pending_billing, row.invoices, row.dispatch_pending], [900000, 100000, 3, 3]);
  assert.equal((await admin.one('orders', o.id)).pending_billing, 100000);
  assert.equal((await (await app.as('engineer')).raw('GET', '/api/billing/summary')).status, 403);
});

test('over-billing guard: Material only, 0.5% tolerance, allow_over_billing overrides', async () => {
  const o = await newOrder();
  await invoice(o, 900000);
  const r = await admin.raw('POST', '/api/e/invoices', { order_id: o.id, invoice_number: 'X1', invoice_date: '2026-01-10', amount: 200000 });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /exceed/);
  await invoice(o, 105000); // exactly +0.5% → allowed
  await invoice(o, 50000, { invoice_type: 'Installation' }); // not checked
  const over = await invoice(o, 10000, { allow_over_billing: true });
  assert.equal(over.allow_over_billing, 1);
  const b = await admin.get(`/api/billing/order/${o.id}`);
  assert.equal(b.billing_status, 'Fully Billed');
  assert.equal(b.pending_billing, -65000);
  await admin.update('invoices', b.invoices[0].id, { remarks: 'edit without growth is fine' });
});

test('due date = invoice date + PO credit days, else default setting; explicit kept', async () => {
  const o45 = await newOrder({ credit_days: 45 });
  assert.equal((await invoice(o45, 1000)).due_date, '2026-02-24');
  const o = await newOrder();
  assert.equal((await invoice(o, 1000)).due_date, '2026-02-09');
  assert.equal((await invoice(o, 1000, { due_date: '2026-03-01' })).due_date, '2026-03-01');
  assert.equal((await invoice(o, 1000, { invoice_type: 'Service' })).dispatch_status, 'Not Applicable');
});

test('dispatch: order from invoice, invoice dispatch_status kept in sync, delivery date → Delivered', async () => {
  const o = await newOrder();
  const inv = await invoice(o, 1000);
  assert.equal(inv.dispatch_status, 'Dispatch Pending');
  const d = await admin.create('dispatches', { invoice_id: inv.id, courier: 'Blue Dart' });
  assert.equal(d.order_id, o.id);
  assert.equal((await admin.one('invoices', inv.id)).dispatch_status, 'Ready for Dispatch');
  await admin.update('dispatches', d.id, { status: 'In Transit' });
  assert.equal((await admin.one('invoices', inv.id)).dispatch_status, 'In Transit');
  const del = await admin.update('dispatches', d.id, { delivery_date: '2026-01-15' });
  assert.deepEqual([del.status, del.pod_status], ['Delivered', 'Delivered']);
  assert.equal((await admin.one('invoices', inv.id)).dispatch_status, 'Delivered');
  await admin.del(`/api/e/dispatches/${d.id}`);
  assert.equal((await admin.one('invoices', inv.id)).dispatch_status, 'Dispatch Pending');
  const na = await invoice(o, 1000, { dispatch_status: 'Not Applicable' });
  await admin.create('dispatches', { invoice_id: na.id, status: 'Dispatched' });
  assert.equal((await admin.one('invoices', na.id)).dispatch_status, 'Not Applicable');
});

test('POD: Delivered → POD Uploaded → Delivery Completed (needs a POD document)', async () => {
  const o = await newOrder();
  const inv = await invoice(o, 1000);
  const d = await admin.create('dispatches', { invoice_id: inv.id, status: 'Delivered', pod_status: 'Delivery Completed' });
  assert.equal(d.pod_status, 'Delivered'); // readonly: can't skip the flow
  const url = `/api/billing/dispatches/${d.id}/pod-complete`;
  assert.equal((await admin.raw('POST', url)).status, 400);
  assert.ok(billing.alerts({ db: app.db }).some(a => a.level === 'info' && a.href === `#/billing/${o.id}`));
  addPod(d);
  assert.equal((await admin.one('dispatches', d.id)).pod_status, 'POD Uploaded');
  assert.equal((await admin.post(url)).pod_status, 'Delivery Completed');
  assert.equal((await admin.update('dispatches', d.id, { courier: 'DTDC' })).pod_status, 'Delivery Completed');
});

test('alerts: invoice not dispatched > 3 days after invoice date', async () => {
  const o = await newOrder();
  await invoice(o, 1000, { invoice_number: 'LATE-1', invoice_date: addDays(today(), -5) });
  await invoice(o, 1000, { invoice_number: 'FRESH-1', invoice_date: addDays(today(), -1) });
  const mine = billing.alerts({ db: app.db }).filter(a => a.href === `#/billing/${o.id}`);
  assert.deepEqual(mine.map(a => [a.level, a.title]), [['warn', 'Invoice LATE-1 not dispatched']]);
});
