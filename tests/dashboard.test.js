import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helper.js';
import { today, addDays } from '../shared/format.js';

const app = await startApp();
after(() => app.close());

const t = today(), ago = n => addDays(t, -n), ahead = n => addDays(t, n);
const ins = (table, row) => Number(app.db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(',')}) VALUES (${Object.keys(row).map(() => '?').join(',')})`).run(...Object.values(row)).lastInsertRowid);

// Fixture: two live orders + one cancelled order that must never count.
const cus = ins('customers', { name: 'Acme' });
const ven = ins('vendors', { name: 'ABC Distributors' });
const eng = ins('users', { name: 'Ravi', username: 'ravi', role: 'engineer', active: 1 });
const o1 = ins('orders', { customer_id: cus, po_number: 'P1', project_name: 'Alpha', project_type: 'Supply + Installation', installation_required: 1, po_value: 100000, po_received_date: ago(5), status: 'Installation In Progress', grn_required: 1, grn_status: 'GRN Pending', planned_completion: ago(2) });
const o2 = ins('orders', { customer_id: cus, po_number: 'P2', project_name: 'Beta', project_type: 'Supply Only', installation_required: 0, po_value: 50000, po_received_date: ago(60), status: 'Order Completed' });
const oc = ins('orders', { customer_id: cus, po_number: 'P3', project_name: 'Gone', project_type: 'Supply Only', po_value: 999999, po_received_date: ago(1), status: 'Cancelled', cancelled: 1 });

const it1 = ins('order_items', { order_id: o1, item: 'Laptop', qty: 10, sell_price: 5000, requires_purchase: 1 });
const itc = ins('order_items', { order_id: oc, item: 'Junk', qty: 99, sell_price: 1000, requires_purchase: 1 });
ins('purchase_orders', { order_id: o1, order_item_id: it1, vendor_id: ven, vpo_number: 'V1', po_date: ago(3), qty: 6, price: 4000, status: 'Issued' });
ins('purchase_orders', { order_id: oc, order_item_id: itc, vendor_id: ven, vpo_number: 'V9', po_date: ago(3), qty: 50, price: 4000, status: 'Issued' });
ins('stock', { order_id: o1, order_item_id: it1, item: 'Laptop', qty: 4, warranty_end: ahead(30) });
ins('quotations', { order_id: o1, order_item_id: it1, vendor_id: ven, qty: 10, price: 4000, final_cost: 47200, selected: 1 });
ins('quotations', { order_id: o1, order_item_id: it1, vendor_id: ven, qty: 10, price: 4500, final_cost: 53100, selected: 0 });

const inv1 = ins('invoices', { order_id: o1, invoice_number: 'I1', invoice_date: ago(40), amount: 60000, gst_amount: 10800, total: 70800, due_date: ago(10), dispatch_status: 'Dispatched' });
const inv2 = ins('invoices', { order_id: o2, invoice_number: 'I2', invoice_date: ago(20), amount: 50000, gst_amount: 9000, total: 59000, due_date: ahead(10), dispatch_status: 'Delivered' });
ins('invoices', { order_id: oc, invoice_number: 'I3', invoice_date: ago(1), amount: 999999, total: 999999, due_date: ago(1), dispatch_status: 'Dispatch Pending' });
ins('payments', { invoice_id: inv1, order_id: o1, payment_date: ago(5), amount: 20800 });
ins('payments', { invoice_id: inv2, order_id: o2, payment_date: ago(2), amount: 59000 });
ins('followups', { invoice_id: inv1, order_id: o1, followup_date: ago(1), expected_payment_date: ahead(7), next_followup_date: t });
ins('dispatches', { order_id: o1, invoice_id: inv1, status: 'Delivered' });
ins('dispatches', { order_id: o2, invoice_id: inv2, status: 'Delivered' });

ins('plan_days', { order_id: o1, day_no: 1, date: t, engineer_id: eng, status: 'Done' });
ins('plan_days', { order_id: o1, day_no: 2, date: t, engineer_id: eng, progress: 0 });
ins('daily_reports', { engineer_id: eng, date: t, order_id: o1 });
const sc = ins('service_contracts', { customer_id: cus, order_id: o2, warranty_end: ahead(60), amc_end: ahead(200), status: 'Active' });
ins('tickets', { customer_id: cus, issue: 'Down', complaint_date: ago(3), priority: 'High', status: 'Open', engineer_id: eng, visit_date: t });
ins('tickets', { customer_id: cus, issue: 'Slow', complaint_date: ago(9), status: 'Closed' });
ins('pm_visits', { contract_id: sc, customer_id: cus, scheduled_date: ago(1), status: 'Scheduled' });
ins('pm_visits', { contract_id: sc, customer_id: cus, scheduled_date: t, done_date: t, status: 'Completed' });
ins('renewals', { customer_id: cus, product_service: 'Antivirus', start_date: ago(300), expiry_date: ahead(20), value: 8000, status: 'Follow-up' });
ins('renewals', { customer_id: cus, product_service: 'AMC', start_date: ago(400), expiry_date: ago(30), value: 30000, status: 'Won' });
ins('renewals', { customer_id: cus, product_service: 'Backup', start_date: ago(400), expiry_date: ago(10), value: 5000, status: 'Lost' });

test('admin gets every section with correct numbers, cancelled orders excluded', async () => {
  const admin = await app.as('admin');
  const d = await admin.get('/api/dashboard');
  assert.deepEqual(Object.keys(d).sort(), ['accounts', 'orders', 'projects', 'purchase', 'renewals', 'service']);

  const o = d.orders;
  assert.equal(o.po_value, 150000);
  assert.equal(o.po_count, 2);
  assert.equal(o.new_count, 1);
  assert.equal(o.billed, 110000);
  assert.equal(o.pending_billing, 40000);
  assert.equal(o.pending_dispatch, 1);
  assert.equal(o.delivered, 2);
  assert.equal(o.grn_pending, 1);
  assert.equal(o.installation_in_progress, 1);
  assert.equal(o.delayed, 1);
  assert.equal(o.completed, 1);
  assert.ok(!o.by_status.some(s => s.status === 'Cancelled'));

  const p = d.purchase;
  assert.equal(p.pending_qty, 4);
  assert.equal(p.pending_value, 20000);
  assert.equal(p.received_qty, 4);
  assert.equal(p.material_pending_qty, 2);
  assert.equal(p.value, 24000);
  assert.equal(p.compared_lines, 1);
  assert.equal(p.saving, 5900);
  assert.deepEqual(p.vendors.map(v => [v.name, v.value]), [['ABC Distributors', 24000]]);

  const pr = d.projects;
  assert.equal(pr.active, 1);
  assert.equal(pr.delayed, 1);
  assert.equal(pr.reports_today, 1);
  assert.equal(pr.progress[0].pct, 50);
  assert.equal(pr.deployment[0].name, 'Ravi');
  assert.equal(pr.deployment[0].days, 1);

  const s = d.service;
  assert.equal(s.open, 1);
  assert.equal(s.urgent, 1);
  assert.equal(s.closed, 1);
  assert.equal(s.pm_due, 1);
  assert.equal(s.pm_overdue, 1);
  assert.equal(s.pm_done, 1);
  assert.equal(s.visits, 2);
  assert.equal(s.customers[0].total, 3);

  const a = d.accounts;
  assert.equal(a.total_billing, 129800);
  assert.equal(a.outstanding, 50000);
  assert.equal(a.overdue_count, 1);
  assert.equal(a.overdue, 50000);
  assert.equal(a.followups_due, 1);
  assert.equal(a.expected, 50000);
  assert.equal(a.monthly.length, 6);
  assert.equal(a.monthly.reduce((x, m) => x + m.collected, 0), 79800);

  const r = d.renewals;
  assert.equal(r.warranty, 2); // contract + serial item
  assert.equal(r.amc, 0);
  assert.equal(r.subscriptions, 1);
  assert.equal(r.opportunities, 1);
  assert.equal(r.value, 8000);
  assert.equal(r.renewed, 1);
  assert.equal(r.lost_value, 5000);
});

test('period filter narrows flow values only', async () => {
  const admin = await app.as('admin');
  const d = await admin.get(`/api/dashboard?from=${ago(30)}&to=${t}`);
  assert.equal(d.orders.po_value, 100000);
  assert.equal(d.orders.billed, 50000);
  assert.equal(d.orders.pending_billing, 40000);
});

test('roles only see sections for their modules', async () => {
  const eng = await app.as('engineer');
  assert.deepEqual(Object.keys(await eng.get('/api/dashboard')).sort(), ['projects', 'service']);
  const acc = await app.as('accounts');
  assert.deepEqual(Object.keys(await acc.get('/api/dashboard')).sort(), ['accounts', 'purchase', 'renewals']);
});
