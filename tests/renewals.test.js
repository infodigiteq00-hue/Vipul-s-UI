import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helper.js';
import { today, addDays } from '../shared/format.js';

const app = await startApp();
after(() => app.close());
const d = n => addDays(today(), n);

test('won: links new PO, opens successor term with same length, keeps old record + history', async () => {
  const sales = await app.as('sales');
  const cust = await sales.create('customers', { name: 'Won Corp' });
  const po = await sales.create('orders', { customer_id: cust.id, po_number: 'REN-PO-1', project_name: 'AMC 2027', po_value: 120000 });
  const r = await sales.create('renewals', { customer_id: cust.id, product_service: 'AMC', start_date: '2026-01-01', expiry_date: '2026-12-31', value: 100000 });
  assert.equal(r.status, 'Not Started');
  assert.equal(typeof r.days_remaining, 'number');

  const { renewal, next } = await sales.post(`/api/renewals/${r.id}/won`, { new_order_id: po.id, value: 110000 });
  assert.equal(renewal.status, 'Won');
  assert.equal(renewal.new_order_id, po.id);
  assert.deepEqual([next.previous_id, next.start_date, next.expiry_date, next.status, next.value, next.order_id, next.customer_id, next.product_service],
    [r.id, '2027-01-01', '2027-12-31', 'Not Started', 110000, po.id, cust.id, 'AMC']);
  assert.equal((await sales.one('renewals', r.id)).status, 'Won');
  assert.equal((await sales.raw('POST', `/api/renewals/${r.id}/won`, {})).status, 409);

  const odd = await sales.post(`/api/renewals/${next.id}/won`, { expiry_date: '2028-06-30' });
  assert.deepEqual([odd.next.start_date, odd.next.expiry_date, odd.next.value], ['2028-01-01', '2028-06-30', 110000]);

  const h = await sales.get(`/api/renewals/${next.id}/history`);
  assert.deepEqual(h.chain.map(x => x.id), [r.id, next.id, odd.next.id]);
});

test('lost requires a reason (route and generic save)', async () => {
  const sales = await app.as('sales');
  const cust = await sales.create('customers', { name: 'Lost Corp' });
  const r = await sales.create('renewals', { customer_id: cust.id, product_service: 'Antivirus', start_date: d(-300), expiry_date: d(65) });
  assert.equal((await sales.raw('POST', `/api/renewals/${r.id}/lost`, {})).status, 400);
  assert.equal((await sales.raw('POST', `/api/renewals/${r.id}/lost`, { lost_reason: '   ' })).status, 400);
  assert.equal((await sales.raw('PUT', `/api/e/renewals/${r.id}`, { status: 'Lost' })).status, 400);
  const lost = await sales.post(`/api/renewals/${r.id}/lost`, { lost_reason: 'Moved to competitor' });
  assert.deepEqual([lost.status, lost.lost_reason], ['Lost', 'Moved to competitor']);
  assert.equal((await (await app.as('engineer')).raw('POST', `/api/renewals/${r.id}/lost`, { lost_reason: 'x' })).status, 403);
});

test('activities: author + date default; call → Follow-up, quotation → Quoted, never backwards', async () => {
  const sales = await app.as('sales');
  const cust = await sales.create('customers', { name: 'Talk Corp' });
  const r = await sales.create('renewals', { customer_id: cust.id, product_service: 'Backup', start_date: d(-200), expiry_date: d(165), status: 'Pending' });
  const a = await sales.create('renewal_activities', { renewal_id: r.id, type: 'Call', notes: 'Spoke to IT head' });
  assert.deepEqual([a.user_id, a.date], [sales.id, today()]);
  assert.equal((await sales.one('renewals', r.id)).status, 'Follow-up');
  await sales.create('renewal_activities', { renewal_id: r.id, type: 'Quotation', notes: 'Sent Q-1' });
  assert.equal((await sales.one('renewals', r.id)).status, 'Quoted');
  await sales.create('renewal_activities', { renewal_id: r.id, type: 'Meeting', notes: 'Negotiating' });
  assert.equal((await sales.one('renewals', r.id)).status, 'Quoted');
  // entering a quotation ref on the renewal also marks it Quoted
  const r2 = await sales.create('renewals', { customer_id: cust.id, product_service: 'Cloud Services', start_date: d(-10), expiry_date: d(355) });
  assert.equal((await sales.update('renewals', r2.id, { quotation_ref: 'Q-REN-9' })).status, 'Quoted');
  const h = await sales.get(`/api/renewals/${r.id}/history`);
  assert.equal(h.activities.length, 3);
});

test('alerts follow renewal_alert_days thresholds; closed renewals stay quiet', async () => {
  const sales = await app.as('sales'), admin = await app.as('admin');
  const cust = await sales.create('customers', { name: 'Alert Corp' });
  const mk = (n, extra = {}) => sales.create('renewals', { customer_id: cust.id, product_service: 'Firewall Subscription', description: `FW ${n}`, start_date: d(n - 365), expiry_date: d(n), ...extra });
  await Promise.all([mk(-5), mk(20), mk(50), mk(80), mk(120), mk(10, { status: 'Won' })]);
  const levels = async () => Object.fromEntries((await sales.get('/api/alerts'))
    .filter(a => a.module === 'renewals' && a.title.startsWith('Alert Corp')).map(a => [a.title, a.level]));
  assert.deepEqual(await levels(), {
    'Alert Corp’s FW -5 expired 5 days ago': 'critical',
    'Alert Corp’s FW 20 expires in 20 days': 'critical',
    'Alert Corp’s FW 50 expires in 50 days': 'warn',
    'Alert Corp’s FW 80 expires in 80 days': 'info',
  });
  await admin.put('/api/settings', { renewal_alert_days: [150, 100, 60] });
  const l2 = await levels();
  assert.deepEqual([l2['Alert Corp’s FW 120 expires in 120 days'], l2['Alert Corp’s FW 80 expires in 80 days'], l2['Alert Corp’s FW 50 expires in 50 days']], ['info', 'warn', 'critical']);
  assert.equal((await (await app.as('purchase')).get('/api/alerts')).filter(a => a.module === 'renewals').length, 0);
  await admin.put('/api/settings', { renewal_alert_days: [90, 60, 30] });
});

test('sync from service contracts is idempotent; from-contract reuses the existing renewal', async () => {
  const admin = await app.as('admin');
  const cust = await admin.create('customers', { name: 'Contract Corp' });
  const sc = data => admin.create('service_contracts', { customer_id: cust.id, ...data });
  const amc = await sc({ amc_start: d(-265), amc_end: d(100) });
  const war = await sc({ warranty_start: d(-530), warranty_end: d(200) });
  const far = await sc({ amc_start: d(-100), amc_end: d(500) });
  const off = await sc({ amc_end: d(30), status: 'Cancelled' });
  const first = await admin.post('/api/renewals/sync');
  assert.ok(first.created >= 2);
  assert.equal((await admin.post('/api/renewals/sync')).created, 0);
  const mine = (await admin.list('renewals', { customer_id: cust.id })).rows;
  assert.deepEqual(mine.map(r => [r.contract_id, r.product_service, r.start_date, r.expiry_date]).sort((a, b) => a[0] - b[0]),
    [[amc.id, 'AMC', d(-265), d(100)], [war.id, 'Warranty Extension', d(-530), d(200)]]);
  const again = await admin.post(`/api/renewals/from-contract/${amc.id}`);
  assert.equal(again.id, mine.find(r => r.contract_id === amc.id).id);
  const made = await admin.post(`/api/renewals/from-contract/${far.id}`);
  assert.deepEqual([made.contract_id, made.expiry_date, made.status], [far.id, d(500), 'Not Started']);
  assert.equal((await admin.list('renewals', { contract_id: off.id })).total, 0);
  assert.equal((await admin.raw('POST', '/api/renewals/from-contract/99999')).status, 404);
});
