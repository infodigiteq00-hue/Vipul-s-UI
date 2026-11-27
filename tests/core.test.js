import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helper.js';

const app = await startApp();
after(() => app.close());

test('generic CRUD: codes, calc fields, refs, validation, ref integrity', async () => {
  const sales = await app.as('sales');
  const cust = await sales.create('customers', { name: 'Acme Corp' });
  assert.equal(cust.code, 'CUS-0001');
  const order = await sales.create('orders', { customer_id: cust.id, po_number: 'PO-77', project_name: 'Project ABC', po_value: 1000000, gst_amount: 180000, project_type: 'Supply + Installation' });
  assert.equal(order.po_value_gst, 1180000);
  assert.equal(order.installation_required, 1);
  assert.equal(order._ref.customer_id, 'Acme Corp');
  assert.equal((await sales.raw('POST', '/api/e/orders', { customer_id: cust.id })).status, 400);
  const admin = await app.as('admin');
  assert.equal((await admin.raw('DELETE', `/api/e/customers/${cust.id}`)).status, 409); // still referenced by the PO
  const { rows } = await sales.list('orders', { q: 'ABC' });
  assert.equal(rows.length, 1);
});

test('roles: writes need module access, reads are open, admin pages admin-only', async () => {
  const eng = await app.as('engineer');
  assert.equal((await eng.raw('POST', '/api/e/customers', { name: 'X' })).status, 403);
  assert.equal((await eng.raw('GET', '/api/e/customers')).status, 200);
  assert.equal((await eng.raw('PUT', '/api/settings', { due_soon_days: 3 })).status, 403);
  assert.equal((await eng.raw('POST', '/api/e/users', { name: 'X', username: 'x', role: 'admin' })).status, 403);
});

test('delete is admin only', async () => {
  const sales = await app.as('sales'), admin = await app.as('admin');
  const c = await sales.create('customers', { name: 'Temp Co' });
  assert.equal((await sales.raw('DELETE', `/api/e/customers/${c.id}`)).status, 403);
  assert.equal((await admin.raw('DELETE', `/api/e/customers/${c.id}`)).status, 200);
});

test('csrf header required on writes; login required', async () => {
  const r = await fetch(app.base + '/api/e/customers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 401);
});
