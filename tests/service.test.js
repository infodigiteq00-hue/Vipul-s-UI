import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helper.js';
import { pmSchedule, warrantyStage, serviceHistory } from '../server/modules/service.js';
import { addDays, today } from '../shared/format.js';

const app = await startApp();
after(() => app.close());

const admin = await app.as('admin');
const svc = await app.as('service');
const pratik = await app.as('engineer', 'Pratik');
const nandan = await app.as('engineer', 'Nandan');
const karan = await app.as('engineer', 'Karan');
const cust = await admin.create('customers', { name: 'ABC Ltd' });
const order = await admin.create('orders', { customer_id: cust.id, po_number: 'PO-1', project_name: 'Project ABC', project_location: 'Pune', po_value: 100000, warranty_months: 36 });

test('pmSchedule: 3 years × 4/yr → Year 1..3 · Visit 1..4, quarterly, inside each year', () => {
  const s = pmSchedule({ start: '2026-10-10', months: 36, perYear: 4 });
  assert.equal(s.length, 12);
  assert.deepEqual([...new Set(s.map(v => v.year_no))], [1, 2, 3]);
  assert.deepEqual(s.slice(0, 4).map(v => v.visit_no), [1, 2, 3, 4]);
  assert.equal(s[0].scheduled_date, '2027-01-10');
  assert.equal(s[3].scheduled_date, '2027-10-09');
  assert.equal(s[11].scheduled_date, '2029-10-09');
  assert.equal(pmSchedule({ start: '2026-10-10', months: 36, perYear: 3 }).length, 9);
});

test('contract from order: warranty end math, AMC follows, PM schedule auto-created', async () => {
  const c = await svc.post(`/api/service/contracts/from-order/${order.id}`, { installation_date: '2026-10-10' });
  assert.equal(c.customer_id, cust.id);
  assert.equal(c.site, 'Pune');
  assert.equal(c.warranty_start, '2026-10-10');
  assert.equal(c.warranty_end, '2029-10-09');
  assert.equal(c.pm_per_year, 4);
  assert.equal(typeof c.warranty_days_left, 'number');
  const { rows } = await svc.list('pm_visits', { contract_id: c.id });
  assert.equal(rows.length, 12);
  assert.equal(rows[0].order_id, order.id);
  assert.match(rows[0].code, /^PM-\d{4}$/);
  // idempotent
  assert.equal((await svc.post(`/api/service/contracts/from-order/${order.id}`)).id, c.id);
  // add AMC → amc dates + regenerated schedule (nothing completed yet)
  const u = await svc.update('service_contracts', c.id, { amc_months: 12, pm_per_year: 2 });
  assert.equal(u.amc_start, '2029-10-10');
  assert.equal(u.amc_end, '2030-10-09');
  assert.equal((await svc.list('pm_visits', { contract_id: c.id })).total, 8);
});

test('ticket status auto + customer from contract', async () => {
  const c = await svc.post(`/api/service/contracts/from-order/${order.id}`);
  const t = await svc.create('tickets', { contract_id: c.id, issue: 'Camera offline', customer_id: cust.id });
  assert.equal(t.status, 'Open');
  assert.equal(t.order_id, order.id);
  assert.equal(t.complaint_date, today());
  assert.equal((await svc.update('tickets', t.id, { engineer_id: nandan.id })).status, 'Assigned');
  assert.equal((await svc.update('tickets', t.id, { resolved: 1 })).status, 'Resolved');
  assert.equal((await svc.update('tickets', t.id, { closure_date: today() })).status, 'Closed');
  await (await app.as('admin')).del(`/api/e/tickets/${t.id}`);
});

test('service history totals match the spec example', async () => {
  const c = await svc.post(`/api/service/contracts/from-order/${order.id}`);
  const { rows: visits } = await svc.list('pm_visits', { contract_id: c.id });
  const v1 = await pratik.update('pm_visits', visits[0].id, { engineer_id: pratik.id, done_date: '2027-01-10', report: 'Quarterly PM' });
  assert.equal(v1.status, 'Completed');
  await svc.create('tickets', { customer_id: cust.id, order_id: order.id, issue: 'CCTV camera issue', engineer_id: nandan.id, visit_date: '2027-02-22', resolved: 1 });
  await svc.create('tickets', { customer_id: cust.id, order_id: order.id, issue: 'Network issue', engineer_id: karan.id, visit_date: '2027-04-15', resolved: 1 });
  await svc.create('tickets', { customer_id: cust.id, order_id: order.id, issue: 'Not visited yet' });
  await pratik.update('pm_visits', visits[1].id, { engineer_id: pratik.id, done_date: '2027-06-10', report: 'Quarterly PM' });
  const h = await svc.get(`/api/service/history?order_id=${order.id}`);
  assert.deepEqual(h.totals, { visits: 4, pm: 2, troubleshooting: 2, engineers: ['Pratik', 'Nandan', 'Karan'] });
  assert.deepEqual(h.rows.map(r => r.type), ['Preventive Maintenance', 'Troubleshooting', 'Troubleshooting', 'Preventive Maintenance']);
  assert.equal(h.rows[1].activity, 'CCTV camera issue');
  assert.deepEqual(serviceHistory(app.db, { customer_id: cust.id }).totals.visits, 4);
  // schedule no longer regenerates once a visit is completed
  await svc.update('service_contracts', c.id, { pm_per_year: 6 });
  assert.equal((await svc.list('pm_visits', { contract_id: c.id })).total, visits.length);
});

test('warranty stages + alerts respect the configured thresholds', async () => {
  assert.equal(warrantyStage(200), null);
  assert.equal(warrantyStage(150), 'Internal alert');
  assert.equal(warrantyStage(80), 'Sales/Accounts alert');
  assert.equal(warrantyStage(45), 'Renewal follow-up');
  assert.equal(warrantyStage(10), 'High priority renewal');
  assert.equal(warrantyStage(-1), 'Expired');
  assert.equal(warrantyStage(45, [40, 20]), null);
  assert.equal(warrantyStage(15, [40, 20]), 'High priority renewal');

  const c2 = await admin.create('customers', { name: 'Expiring Co' });
  const k = await svc.create('service_contracts', { customer_id: c2.id, warranty_start: addDays(today(), -300), warranty_end: addDays(today(), 45), pm_per_year: 0 });
  const w = await svc.get('/api/service/warranty?within=60');
  assert.equal(w.rows.find(r => r.id === k.id && r.kind === 'Warranty').stage, 'Renewal follow-up');
  const sales = await app.as('sales');
  let a = (await sales.get('/api/alerts')).find(x => x.href === `#/service/${k.id}`);
  assert.equal(a.level, 'warn');

  await admin.put('/api/settings', { warranty_alert_days: [100, 50, 40, 30] });
  a = (await sales.get('/api/alerts')).find(x => x.href === `#/service/${k.id}`);
  assert.equal(a.level, 'info'); // 45 days → second stage (Sales/Accounts)
  assert.deepEqual(a.roles, ['sales', 'accounts']);
  await admin.put('/api/settings', { warranty_alert_days: [180, 90, 60, 30] });
});

test('alerts: due PM visits and open critical tickets', async () => {
  const c3 = await admin.create('customers', { name: 'PM Co' });
  const k = await svc.create('service_contracts', { customer_id: c3.id, warranty_start: addDays(today(), -100), warranty_months: 12, pm_per_year: 4 });
  await svc.create('tickets', { customer_id: c3.id, issue: 'Server down', priority: 'Critical' });
  const alerts = await svc.get('/api/alerts');
  assert.ok(alerts.some(x => x.href === '#/pm' && x.title.includes('PM Co')));
  assert.ok(alerts.some(x => x.level === 'critical' && x.detail === 'Server down'));
  assert.ok(k.id);
});
