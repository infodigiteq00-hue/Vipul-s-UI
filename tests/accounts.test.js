import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helper.js';
import { paymentStatus } from '../server/modules/accounts.js';
import { today, addDays } from '../shared/format.js';

const app = await startApp();
after(() => app.close());
const admin = await app.as('admin');
const acc = await app.as('accounts');
const cust = await admin.create('customers', { name: 'Acme Corp', contact_person: 'Ravi' });
const order = await admin.create('orders', { customer_id: cust.id, po_number: 'PO-18', project_name: 'Project ABC', po_value: 5000000, credit_days: 30 });
let n = 0;
const invoice = (amount, due_date) => admin.create('invoices', { order_id: order.id, invoice_number: `INV-T${++n}`, invoice_date: addDays(today(), -40), amount, gst_amount: 0, due_date });
const stored = id => app.db.prepare('SELECT payment_status FROM invoices WHERE id = ?').get(id).payment_status;

test('payment status precedence', () => {
  const t = '2026-09-17', s = (o, soon = 7) => paymentStatus({ total: 300000, paid: 0, ...o }, t, soon);
  assert.equal(s({ due_date: '2026-09-15' }), 'Overdue'); // spec INV-002: due 15 Sep, today 17 Sep
  assert.equal(s({ due_date: '2026-09-30' }), 'Not Due'); // spec INV-001
  assert.equal(s({ due_date: '2026-09-20' }), 'Due Soon');
  assert.equal(s({ due_date: '2026-09-20' }, 2), 'Not Due');
  assert.equal(s({ due_date: '2026-09-17' }), 'Due Soon'); // due today is not yet overdue
  assert.equal(s({ due_date: '2026-09-30', has_followup: true }), 'Payment Follow-up');
  assert.equal(s({ due_date: '2026-09-20', has_followup: true }), 'Payment Follow-up');
  assert.equal(s({ due_date: '2026-09-15', has_followup: true }), 'Overdue');
  assert.equal(s({ due_date: '2026-09-15', paid: 1000 }), 'Partially Paid');
  assert.equal(s({ due_date: '2026-09-15', paid: 299999.6 }), 'Fully Paid');
  assert.equal(s({ due_date: null }), 'Not Due');
});

test('spec example via API: overdue 2 days, shows in follow-up list', async () => {
  const inv = await invoice(300000, addDays(today(), -2));
  assert.equal(inv.payment_status, 'Overdue');
  assert.equal(inv.days_overdue, 2);
  assert.equal(inv.balance, 300000);
  assert.equal(stored(inv.id), 'Overdue');
  const { rows, counts } = await acc.get('/api/accounts/followup?status=Overdue');
  const row = rows.find(r => r.id === inv.id);
  assert.equal(row.customer, 'Acme Corp');
  assert.equal(row.days_overdue, 2);
  assert.ok(counts.Overdue >= 1);
  const alerts = await acc.get('/api/alerts');
  assert.ok(alerts.some(a => a.href === `#/accounts/invoice/${inv.id}` && a.level === 'warn'));
});

test('payments: partial → fully paid, overpayment guard, persisted status, list excludes paid', async () => {
  const inv = await invoice(100000, addDays(today(), 20));
  assert.equal(inv.payment_status, 'Not Due');
  assert.equal((await acc.raw('POST', '/api/e/payments', { invoice_id: inv.id, payment_date: today(), amount: 0 })).status, 400);
  const p1 = await acc.create('payments', { invoice_id: inv.id, payment_date: today(), amount: 60000 });
  assert.equal(p1.order_id, order.id);
  assert.equal(stored(inv.id), 'Partially Paid');
  const over = await acc.raw('POST', '/api/e/payments', { invoice_id: inv.id, payment_date: today(), amount: 40001 });
  assert.equal(over.status, 400);
  assert.match(over.body.error, /balance/);
  assert.equal((await acc.raw('PUT', `/api/e/payments/${p1.id}`, { amount: 100001 })).status, 400); // editing counts other payments only
  const p2 = await acc.create('payments', { invoice_id: inv.id, payment_date: today(), amount: 40000 });
  assert.equal(stored(inv.id), 'Fully Paid');
  const one = await acc.one('invoices', inv.id);
  assert.deepEqual([one.paid, one.balance, one.days_overdue, one.payment_status], [100000, 0, null, 'Fully Paid']);
  const { rows } = await acc.get('/api/accounts/followup');
  assert.ok(!rows.some(r => r.id === inv.id));
  assert.ok((await acc.get('/api/accounts/followup?status=Fully%20Paid')).rows.some(r => r.id === inv.id));
  await admin.del(`/api/e/payments/${p2.id}`);
  assert.equal(stored(inv.id), 'Partially Paid');
  await acc.post('/api/e/payments', { invoice_id: inv.id, payment_date: today(), amount: 50000, allow_overpayment: true });
  assert.equal(stored(inv.id), 'Fully Paid');
});

test('follow-ups: status, invoice detail, summary buckets, due follow-ups', async () => {
  const inv = await invoice(200000, addDays(today(), 25));
  const fu = await acc.create('followups', { invoice_id: inv.id, followup_date: today(), person_contacted: 'Ravi', customer_response: 'Will pay next week', expected_payment_date: addDays(today(), 5), next_followup_date: today() });
  assert.equal(fu.order_id, order.id);
  assert.equal(stored(inv.id), 'Payment Follow-up');
  const d = await acc.get(`/api/accounts/invoice/${inv.id}`);
  assert.equal(d.customer.name, 'Acme Corp');
  assert.equal(d.followups[0].id, fu.id);
  assert.equal(d.invoice.expected_payment_date, addDays(today(), 5));
  const row = (await acc.get('/api/accounts/followup?q=acme')).rows.find(r => r.id === inv.id);
  assert.equal(row.last_response, 'Will pay next week');
  assert.equal(row.bucket, 'this_week');
  const s = await acc.get('/api/accounts/summary');
  assert.ok(s.expected.this_week >= 200000);
  assert.ok(s.followups_due.today >= 1);
  assert.ok(s.overdue.count >= 1 && s.outstanding.amount >= s.overdue.amount);
  const sales = await app.as('sales');
  assert.equal((await sales.raw('GET', '/api/accounts/summary')).status, 403);
});
