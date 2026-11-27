import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helper.js';

const app = await startApp();
after(() => app.close());

test('sales can add employees but not admins, roles or duplicate usernames', async () => {
  const sales = await app.as('sales');
  const e = await sales.create('users', { name: 'Kiran Patil', username: 'kiran.p', role: 'engineer', phone: '+91 98200 11122' });
  assert.equal(e.code.startsWith('USR-'), true);
  assert.equal((await sales.raw('POST', '/api/e/users', { name: 'Evil', username: 'evil', role: 'admin' })).status, 403);
  assert.equal((await sales.raw('PUT', `/api/e/users/${e.id}`, { role: 'pm' })).status, 403);
  assert.equal((await sales.raw('POST', '/api/e/users', { name: 'Dup', username: 'KIRAN.P', role: 'engineer' })).status, 409);
  assert.equal((await sales.update('users', e.id, { phone: '+91 98200 99999' })).phone, '+91 98200 99999');
  const adminUser = app.db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get();
  assert.equal((await sales.raw('PUT', `/api/e/users/${adminUser.id}`, { phone: '1' })).status, 403);
});

test('new employee has no login until an admin sets a password; other roles are read-only', async () => {
  const sales = await app.as('sales'), eng = await app.as('engineer');
  const e = await sales.create('users', { name: 'No Login', username: 'nologin', role: 'service' });
  const r = await fetch(`${app.base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ username: 'nologin', password: 'anything' }) });
  assert.equal(r.status, 401);
  assert.equal((await eng.raw('POST', '/api/e/users', { name: 'X', username: 'x', role: 'engineer' })).status, 403);
  assert.ok(e.id);
});

test('search matches name, phone and role label', async () => {
  const sales = await app.as('sales');
  await sales.create('users', { name: 'Zoya Searchable', username: 'zoya', role: 'purchase', phone: '+91 90000 55555' });
  const find = async q => (await sales.list('users', { q })).rows.map(u => u.username);
  assert.ok((await find('searchable')).includes('zoya'));
  assert.ok((await find('55555')).includes('zoya'));
  assert.ok((await find('purchase')).includes('zoya'));
  assert.ok((await find('Project Manager')).every(u => u !== 'zoya'));
  assert.ok((await find('zzzznomatch')).length === 0);
});
