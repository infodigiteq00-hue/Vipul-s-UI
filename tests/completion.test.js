import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helper.js';
import { today, addDays } from '../shared/format.js';

const app = await startApp();
after(() => app.close());
const admin = await app.as('admin');
const pm = await app.as('pm');
const acc = await app.as('accounts');
const eng = await app.as('engineer', 'Pratik');
const cust = await admin.create('customers', { name: 'Acme Corp' });
const newOrder = name => admin.create('orders', { customer_id: cust.id, po_number: `PO-${name}`, project_name: name, project_location: 'Pune plant', description: 'CCTV + rack', po_value: 100000, project_type: 'Supply + Installation' });
const order = await newOrder('Project ABC');
const handover = (id, status) => pm.raw('PUT', `/api/completion/${id}/handover`, { status });
const addHandoverDoc = id => app.db.prepare("INSERT INTO documents (entity, record_id, order_id, category, name, mime) VALUES ('orders', ?, ?, 'ho_manuals', 'manual.pdf', 'application/pdf')").run(id, id);

test('draft prefills report from project data', async () => {
  const item = await admin.create('order_items', { order_id: order.id, item: 'Camera', qty: 2, unit: 'Nos' });
  await admin.create('stock', { order_id: order.id, order_item_id: item.id, item: 'Camera', qty: 1, serial_number: 'SN-1' });
  await admin.create('plan_days', { order_id: order.id, day_no: 1, engineer_id: eng.id, actual_work: 'Rack installation' });
  const d = await pm.get(`/api/completion/${order.id}/draft`);
  assert.equal(d.customer, 'Acme Corp');
  assert.equal(d.po_number, 'PO-Project ABC');
  assert.equal(d.site, 'Pune plant');
  assert.equal(d.scope, 'CCTV + rack');
  assert.equal(d.engineers, 'Pratik');
  assert.match(d.material_installed, /Camera — 2 Nos \(S\/N: SN-1\)/);
  assert.match(d.work_completed, /Day 1: Rack installation/);
});

test('sign-off gates handover completion and invoice request', async () => {
  const r = await pm.create('installation_reports', { order_id: order.id, site: 'Pune plant' });
  assert.equal(r.status, 'Draft');
  assert.equal((await pm.raw('POST', '/api/e/installation_reports', { order_id: order.id })).status, 409, 'one report per project');
  assert.equal((await pm.post(`/api/completion/reports/${r.id}/send`)).status, 'Sent for Sign-off');
  assert.equal((await pm.update('installation_reports', r.id, { customer_remarks: 'ok' })).status, 'Sent for Sign-off');

  addHandoverDoc(order.id);
  assert.equal((await handover(order.id, 'Handover Completed')).status, 409);
  assert.equal((await pm.raw('POST', `/api/completion/${order.id}/invoice-request`, {})).status, 409);
  assert.equal((await pm.raw('POST', '/api/e/invoice_requests', { order_id: order.id })).status, 409, 'generic create is gated too');
  assert.equal((await pm.raw('PUT', `/api/e/installation_reports/${r.id}`, { signed: 1 })).status, 400, 'customer rep required');

  const signed = await pm.update('installation_reports', r.id, { signed: 1, customer_rep: 'Mr. Shah' });
  assert.equal(signed.status, 'Signed');
  assert.equal(signed.signed_at, today());
  assert.equal((await pm.one('orders', order.id)).handover_status, 'Handover Pending');
  assert.equal((await pm.raw('POST', `/api/completion/reports/${r.id}/send`)).status, 409);
  assert.equal((await pm.raw('DELETE', `/api/e/installation_reports/${r.id}`)).status, 403); // delete is admin only

  assert.equal((await handover(order.id, 'Handover Submitted')).body.handover_status, 'Handover Submitted');
  assert.equal((await handover(order.id, 'Handover Completed')).body.handover_status, 'Handover Completed');
  assert.equal((await handover(order.id, 'Done')).status, 400);
});

test('handover submit needs at least one handover document', async () => {
  const o = await newOrder('No Docs');
  await admin.create('installation_reports', { order_id: o.id, signed: 1, customer_rep: 'X' });
  assert.equal((await handover(o.id, 'Handover Submitted')).status, 400);
  addHandoverDoc(o.id);
  assert.equal((await handover(o.id, 'Handover Submitted')).status, 200);
});

test('override is admin-only and needs a reason', async () => {
  const o = await newOrder('Override Site');
  const r = await pm.create('installation_reports', { order_id: o.id });
  assert.equal((await pm.raw('PUT', `/api/e/installation_reports/${r.id}`, { override: 1, override_reason: 'Customer abroad' })).status, 403);
  assert.equal((await admin.raw('PUT', `/api/e/installation_reports/${r.id}`, { override: 1 })).status, 400);
  const ov = await admin.update('installation_reports', r.id, { override: 1, override_reason: 'Customer abroad, approved by MD' });
  assert.equal(ov.status, 'Overridden');
  assert.equal((await pm.one('orders', o.id)).handover_status, 'Handover Pending');
  assert.equal((await pm.update('installation_reports', r.id, { customer_remarks: 'later', override: 1 })).status, 'Overridden', 'unchanged override is fine for pm');
  const q = await pm.post(`/api/completion/${o.id}/invoice-request`);
  assert.match(q.message, /overridden by management/);
});

test('invoice request: audit fields, immutability, status flow, alerts', async () => {
  const q = await pm.post(`/api/completion/${order.id}/invoice-request`, {});
  assert.equal(q.status, 'Invoice Request Pending');
  assert.equal(q.requested_by, pm.id);
  assert.ok(q.requested_at);
  assert.equal(q.message, 'Project ABC installation completed. Customer sign-off received. Please raise installation invoice.');
  assert.equal((await pm.raw('POST', `/api/completion/${order.id}/invoice-request`, {})).status, 409, 'one open request');

  assert.ok((await acc.get('/api/alerts')).some(a => a.href === '#/invoice-requests' && /Project ABC/.test(a.title)));
  assert.ok(!(await pm.get('/api/alerts')).some(a => a.href === '#/invoice-requests'));

  const step = await acc.update('invoice_requests', q.id, { status: 'Invoice to be Raised', requested_by: acc.id, requested_at: '2020-01-01 00:00:00', order_id: 999 });
  assert.equal(step.requested_by, pm.id);
  assert.equal(step.requested_at, q.requested_at);
  assert.equal(step.order_id, order.id);
  assert.equal(step.status_by, acc.id);

  assert.equal((await acc.raw('PUT', `/api/e/invoice_requests/${q.id}`, { status: 'Invoice Number Entered' })).status, 400);
  const other = await newOrder('Other');
  const wrong = await admin.create('invoices', { order_id: other.id, invoice_number: 'INV-X', invoice_date: today(), amount: 10 });
  assert.equal((await acc.raw('PUT', `/api/e/invoice_requests/${q.id}`, { status: 'Invoice Number Entered', invoice_id: wrong.id })).status, 400);
  const inv = await admin.create('invoices', { order_id: order.id, invoice_type: 'Installation', invoice_number: 'INV-77', invoice_date: today(), amount: 50000 });
  assert.equal((await acc.update('invoice_requests', q.id, { status: 'Invoice Number Entered', invoice_id: inv.id })).status, 'Invoice Number Entered');
  await acc.update('invoice_requests', q.id, { status: 'Invoice Submitted to Customer' });
  assert.equal((await acc.one('invoices', inv.id)).submitted_to_customer, 1);
  assert.equal((await acc.raw('PUT', `/api/e/invoice_requests/${q.id}`, { status: 'Invoice Raised', invoice_id: null })).status, 200);
});

test('board stages and sign-off alert', async () => {
  const o = await newOrder('Waiting Site');
  app.db.prepare('UPDATE orders SET actual_completion = ? WHERE id = ?').run(addDays(today(), -5), o.id);
  const { rows } = await pm.get('/api/completion');
  assert.equal(rows.find(r => r.id === o.id).stage, 'report');
  assert.ok(!rows.some(r => r.id === order.id), 'fully done project leaves the board');
  assert.deepEqual(rows.find(r => r.project_name === 'No Docs').needs, ['handover', 'invoice']);
  assert.ok((await pm.get('/api/alerts')).some(a => a.href === `#/completion/${o.id}` && /Sign-off pending/.test(a.title)));
  assert.equal((await eng.raw('GET', '/api/completion')).status, 403);
  const d = await pm.get(`/api/completion/${order.id}`);
  assert.equal(d.report.status, 'Signed');
  assert.equal(d.handover_docs.ho_manuals, 1);
  assert.equal(d.requests.length, 1);
});
