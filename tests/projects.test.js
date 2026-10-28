import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helper.js';
import { variance } from '../server/modules/projects.js';
import { today, addDays } from '../shared/format.js';

const app = await startApp();
after(() => app.close());

const admin = await app.as('admin');
const pm = await app.as('pm');
const eng = await app.as('engineer', 'Pratik');
const eng2 = await app.as('engineer', 'Nandan');
const cust = await admin.create('customers', { name: 'Acme' });
const newOrder = (o = {}) => admin.create('orders', { customer_id: cust.id, po_number: 'PO-1', project_name: 'Project ABC', project_location: 'Pune', po_value: 1000, project_type: 'Supply + Installation', ...o });

test('variance labels (Module 14 examples)', () => {
  assert.equal(variance('2026-09-10', '2026-09-08').label, 'Completed 2 days early');
  assert.equal(variance('2026-09-10', '2026-09-14').label, 'Delayed by 4 days');
  assert.equal(variance('2026-09-10', '2026-09-10').label, 'On time');
  assert.equal(variance('2026-09-10', null, '2026-09-11').label, 'Overdue by 1 day');
  assert.equal(variance('2026-09-10', null, '2026-09-07').label, 'Due in 3 days');
  assert.equal(variance('2026-09-30', null, '2026-09-01').label, 'On track');
  assert.equal(variance(null, null).label, 'Not planned');
});

test('plan: 10 days → Day 1..10 with dates; reshape keeps work, drops only empty days', async () => {
  const o = await newOrder();
  const p = await pm.post(`/api/projects/${o.id}/plan`, { planned_start: '2026-09-01', planned_days: 10, engineer_id: eng.id });
  assert.equal(p.order.planned_completion, '2026-09-10');
  assert.deepEqual(p.plan_days.map(d => d.day_no), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(p.plan_days[0].date, '2026-09-01');
  assert.equal(p.plan_days[9].date, '2026-09-10');
  assert.ok(p.plan_days.every(d => d.engineer_id === eng.id && d.status === 'Planned'));

  await pm.update('plan_days', p.plan_days[8].id, { actual_work: 'Rack installation', status: 'Done' }); // day 9 has work
  const short = await pm.post(`/api/projects/${o.id}/plan`, { planned_start: '2026-09-01', planned_days: 7 });
  assert.deepEqual(short.plan_days.map(d => d.day_no), [1, 2, 3, 4, 5, 6, 7, 9]);
  assert.equal(short.order.planned_days, 7);
  assert.equal(short.order.planned_completion, '2026-09-07');

  assert.equal((await eng.raw('POST', `/api/projects/${o.id}/plan`, { planned_start: '2026-09-01', planned_days: 3 })).status, 403);
  const supply = await newOrder({ project_type: 'Supply Only' });
  assert.equal((await pm.raw('POST', `/api/projects/${supply.id}/plan`, { planned_start: '2026-09-01', planned_days: 3 })).status, 400);
});

test('completion: variance remark required, reason required when late', async () => {
  const o = await newOrder();
  await pm.post(`/api/projects/${o.id}/plan`, { planned_start: '2026-09-01', planned_days: 10 });
  const put = body => pm.raw('PUT', `/api/projects/${o.id}/completion`, body);
  assert.equal((await put({ actual_completion: '2026-09-08' })).status, 400);
  assert.equal((await put({ actual_completion: '2026-09-14', delay_remark: 'Cable late' })).status, 400);
  const early = await put({ actual_completion: '2026-09-08', delay_remark: 'Site ready early' });
  assert.equal(early.body.variance.label, 'Completed 2 days early');
  const late = await put({ actual_completion: '2026-09-14', delay_reason: 'Material Delay', delay_remark: 'Cable late' });
  assert.equal(late.body.variance.label, 'Delayed by 4 days');
  assert.equal(late.body.order.delay_reason, 'Material Delay');
  assert.equal((await put({ actual_completion: '2026-09-10' })).body.variance.label, 'On time');

  const { rows } = await pm.get('/api/projects');
  const row = rows.find(r => r.id === o.id);
  assert.equal(row.variance.label, 'On time');
  assert.equal(row.progress, 100);
  assert.ok(!rows.some(r => r.project_type === 'Supply Only'));
});

test('daily reports: engineer files own only; location defaults from order', async () => {
  const o = await newOrder();
  const r = await eng.create('daily_reports', { engineer_id: eng2.id, date: today(), order_id: o.id, work_completed: 'Cabling' });
  assert.equal(r.engineer_id, eng.id);
  assert.equal(r.location, 'Pune');
  assert.equal((await eng2.raw('PUT', `/api/e/daily_reports/${r.id}`, { work_completed: 'x' })).status, 403);
  assert.equal((await eng2.raw('DELETE', `/api/e/daily_reports/${r.id}`)).status, 403);
  const byPm = await pm.create('daily_reports', { engineer_id: eng2.id, date: today(), order_id: o.id });
  assert.equal(byPm.engineer_id, eng2.id);
});

test('my-work: assignments split by day, reports, tickets, overdue alert', async () => {
  const o = await newOrder({ project_name: 'Overdue Site' });
  await pm.post(`/api/projects/${o.id}/plan`, { planned_start: addDays(today(), -1), planned_days: 3, engineer_id: eng2.id });
  await admin.create('tickets', { customer_id: cust.id, issue: 'Camera down', complaint_date: today(), engineer_id: eng2.id, status: 'Assigned' });
  await eng2.create('daily_reports', { date: today(), order_id: o.id, work_completed: 'Day 2 done' });
  const w = await eng2.get('/api/projects/my-work');
  assert.deepEqual([w.overdue.length, w.today.length, w.upcoming.length], [1, 1, 1]);
  assert.equal(w.today[0].project_name, 'Overdue Site');
  assert.equal(w.reports.filter(r => r.order_id === o.id).length, 1);
  assert.equal(w.tickets.length, 1);
  assert.deepEqual(w.pm_visits, []);

  // engineer may record actuals on own day, not on someone else's
  assert.equal((await eng2.update('plan_days', w.today[0].id, { actual_work: 'Cabling', progress: 80, planned_work: 'hijack' })).planned_work, null);
  assert.equal((await eng.raw('PUT', `/api/e/plan_days/${w.today[0].id}`, { actual_work: 'x' })).status, 403);

  const late = await newOrder({ project_name: 'Late Site' });
  await pm.post(`/api/projects/${late.id}/plan`, { planned_start: addDays(today(), -5), planned_days: 2 });
  const alerts = await pm.get('/api/alerts');
  assert.ok(alerts.some(a => a.href === `#/projects/${late.id}` && a.level === 'critical'));
});
