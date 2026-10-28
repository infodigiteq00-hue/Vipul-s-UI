import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helper.js';

const app = await startApp();
after(() => app.close());
const admin = await app.as('admin');
const stage = (p, key) => p.stages.find(s => s.key === key);
const doc = (entity, record_id, order_id, category, name, mime = 'application/pdf') =>
  app.db.prepare('INSERT INTO documents (entity, record_id, order_id, category, name, mime, size) VALUES (?, ?, ?, ?, ?, ?, 1)').run(entity, record_id, order_id, category, name, mime);

const cust = await admin.create('customers', { name: 'Zenith Labs', city: 'Pune' });
const supply = await admin.create('orders', { customer_id: cust.id, po_number: 'ZL-PO-901', project_name: 'Project ABC', po_value: 100000, project_type: 'Supply Only' });
const item = await admin.create('order_items', { order_id: supply.id, item: 'Firewall', qty: 1, sell_price: 100000, serial_tracked: 1 });
const vendor = await admin.create('vendors', { name: 'NetSupply' });
await admin.create('quotations', { order_id: supply.id, order_item_id: item.id, vendor_id: vendor.id, qty: 1, price: 70000, selected: 1 });
const vpo = await admin.create('purchase_orders', { order_id: supply.id, order_item_id: item.id, vendor_id: vendor.id, vpo_number: 'VPO-55', qty: 1, price: 70000 });
await admin.create('stock', { order_id: supply.id, order_item_id: item.id, item: 'Firewall', qty: 1, serial_number: 'FW-SN-7781' });
const inv = await admin.create('invoices', { order_id: supply.id, invoice_number: 'INV/24/101', invoice_date: '2026-01-10', amount: 100000, gst_amount: 18000 });
const dsp = await admin.create('dispatches', { order_id: supply.id, invoice_id: inv.id, courier: 'BlueDart', lr_awb_number: 'AWB123' });
const sc = await admin.create('service_contracts', { customer_id: cust.id, order_id: supply.id, warranty_end: '2099-01-01' });
const tkt = await admin.create('tickets', { customer_id: cust.id, contract_id: sc.id, issue: 'Firewall reboots', complaint_date: '2026-02-01', serial_number: 'FW-SN-7781' });
const ren = await admin.create('renewals', { customer_id: cust.id, order_id: supply.id, product_service: 'Firewall Subscription', start_date: '2026-01-01', expiry_date: '2027-01-01' });

test('lifecycle: every Module 27 stage in order; Supply Only skips installation; GRN skipped when not required', async () => {
  const p = await admin.get(`/api/project/${supply.id}`);
  assert.deepEqual(p.stages.map(s => s.key), ['customer', 'po', 'po_value', 'material', 'quotations', 'vendor', 'purchase_order', 'purchase_invoice',
    'material_received', 'invoices', 'dispatch', 'pod', 'grn', 'engineers', 'daily_reports', 'photos', 'installation_report', 'signoff', 'handover',
    'final_invoice', 'payment', 'warranty', 'pm', 'troubleshooting', 'service_history', 'renewal']);
  for (const k of ['engineers', 'daily_reports', 'photos', 'installation_report', 'signoff', 'handover', 'grn']) assert.equal(stage(p, k).state, 'skipped', k);
  assert.equal(stage(p, 'quotations').state, 'done');
  assert.equal(stage(p, 'vendor').summary, 'NetSupply');
  assert.equal(stage(p, 'purchase_order').state, 'done');
  assert.equal(stage(p, 'material_received').state, 'done');
  assert.equal(stage(p, 'invoices').state, 'done');
  assert.equal(stage(p, 'dispatch').state, 'active');
  assert.equal(stage(p, 'warranty').state, 'done');
  assert.equal(stage(p, 'troubleshooting').state, 'active');
  assert.equal(stage(p, 'renewal').state, 'active');
  assert.equal(stage(p, 'payment').records[0].href, `#/accounts/invoice/${inv.id}`);

  const site = await admin.create('orders', { customer_id: cust.id, po_number: 'ZL-PO-902', project_name: 'Site Rollout', po_value: 5000, project_type: 'Supply + Installation', grn_required: 1, grn_status: 'GRN Pending' });
  const q = await admin.get(`/api/project/${site.id}`);
  assert.equal(stage(q, 'grn').state, 'active');
  assert.equal(stage(q, 'engineers').state, 'pending');
  assert.equal(stage(q, 'installation_report').state, 'pending');
});

test('ids chain links customer → PO → purchase → invoice → dispatch → contract → ticket → renewal', async () => {
  const { ids } = await admin.get(`/api/project/${supply.id}`);
  assert.equal(ids.customer.code, cust.code);
  assert.equal(ids.po.label, 'ZL-PO-901');
  assert.equal(ids.project.code, supply.code);
  assert.deepEqual(ids.purchase.map(x => x.code), [vpo.code]);
  assert.deepEqual(ids.invoice.map(x => x.code), [inv.code]);
  assert.deepEqual(ids.dispatch.map(x => x.code), [dsp.code]);
  assert.deepEqual(ids.contract.map(x => x.code), [sc.code]);
  assert.deepEqual(ids.ticket.map(x => x.code), [tkt.code], 'ticket linked through its contract');
  assert.deepEqual(ids.renewal.map(x => x.code), [ren.code]);
});

test('search finds by PO number (exact forwards), serial, customer; any role can use it', async () => {
  const eng = await app.as('engineer');
  const byPo = await eng.get('/api/search?q=zl-po-901');
  assert.equal(byPo.results.orders[0].href, `#/project/${supply.id}`);
  assert.equal(byPo.exact, `#/project/${supply.id}`);
  const bySerial = await eng.get('/api/search?q=SN-7781');
  assert.equal(bySerial.results.serials[0].href, `#/project/${supply.id}`);
  assert.ok(bySerial.results.tickets.length);
  const byCust = await eng.get('/api/search?q=Zenith');
  assert.equal(byCust.results.customers[0].href, `#/customer/${cust.id}`);
  assert.equal((await eng.get(`/api/search?q=${supply.code}`)).results.orders[0].code, supply.code);
  assert.deepEqual((await eng.get('/api/search?q=Z')).results, {});
});

test('documents grouped by stage; document browser filters by group', async () => {
  doc('orders', supply.id, supply.id, 'po_attachment', 'po.pdf');
  doc('quotations', 1, supply.id, 'quotation_attachment', 'quote.pdf');
  doc('dispatches', dsp.id, supply.id, 'pod_document', 'pod.jpg', 'image/jpeg');
  doc('orders', supply.id, supply.id, 'ho_manuals', 'manual.pdf');
  doc('invoices', inv.id, supply.id, 'invoice_pdf', 'inv.pdf');
  doc('tickets', tkt.id, null, 'service_report', 'sr.pdf');
  const { documents } = await admin.get(`/api/project/${supply.id}`);
  const names = g => documents[g].map(d => d.name);
  assert.deepEqual(names('Customer / PO'), ['po.pdf']);
  assert.deepEqual(names('Purchase'), ['quote.pdf']);
  assert.deepEqual(names('Logistics'), ['pod.jpg']);
  assert.deepEqual(names('Project'), ['manual.pdf']);
  assert.deepEqual(names('Service'), ['sr.pdf'], 'ticket docs without order_id still reach the project');
  assert.deepEqual(names('Accounts'), ['inv.pdf']);
  const all = await admin.get('/api/documents?group=Logistics');
  assert.deepEqual(all.rows.map(r => r.name), ['pod.jpg']);
  assert.equal(all.rows[0].project_name, 'Project ABC');
  assert.equal(all.counts.Accounts, 1);
  assert.equal((await admin.get('/api/documents?q=manual')).rows.length, 1);
});

test('customer 360 rolls up orders, outstanding, tickets, renewals', async () => {
  const c = await admin.get(`/api/customer/${cust.id}`);
  assert.equal(c.customer.name, 'Zenith Labs');
  assert.equal(c.totals.orders, 2);
  assert.equal(c.totals.outstanding, 118000);
  assert.equal(c.totals.open_tickets, 1);
  assert.equal(c.renewals.length, 1);
  assert.equal(c.contracts.length, 1);
});
