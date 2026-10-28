// Boots a fresh app (in-memory DB, temp uploads) on a random port. Usage:
//   const app = await startApp(); const sales = await app.as('sales');
//   const c = await sales.post('/api/e/customers', { name: 'Acme' });   // throws on non-2xx (err.status)
//   const { status, body } = await sales.raw('GET', '/api/e/orders');   // never throws
//   after(() => app.close());
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { hashPassword } from '../server/auth.js';

process.env.ADMIN_PASSWORD ??= 'admin-test';

export async function startApp() {
  const dir = mkdtempSync(join(tmpdir(), 'bms-test-'));
  const { server, db, store } = createApp({ dbPath: ':memory:', uploadsDir: join(dir, 'uploads') });
  await new Promise(r => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  let n = 0;

  /** Signed-in client for a new user with this role (admin, sales, purchase, pm, engineer, accounts, service). */
  async function as(role = 'admin', name = `${role} user ${++n}`) {
    const username = `${role}${n}_${Date.now()}`;
    const id = Number(db.prepare('INSERT INTO users (name, username, role, active, password_hash) VALUES (?, ?, ?, 1, ?)').run(name, username, role, hashPassword('pw-test')).lastInsertRowid);
    const res = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ username, password: 'pw-test' }) });
    const cookie = res.headers.get('set-cookie').split(';')[0];
    async function raw(method, path, body) {
      const r = await fetch(base + path, { method, headers: { cookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await r.text();
      let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
      return { status: r.status, body: parsed };
    }
    const ok = async (method, path, body) => {
      const r = await raw(method, path, body);
      if (r.status >= 300) throw Object.assign(new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`), { status: r.status });
      return r.body;
    };
    return {
      id, role, raw,
      get: p => ok('GET', p), post: (p, b) => ok('POST', p, b ?? {}), put: (p, b) => ok('PUT', p, b ?? {}), del: p => ok('DELETE', p),
      /** create via generic CRUD: await c.create('customers', { name: 'Acme' }) */
      create: (entity, data) => ok('POST', `/api/e/${entity}`, data),
      update: (entity, id, data) => ok('PUT', `/api/e/${entity}/${id}`, data),
      list: (entity, params = {}) => ok('GET', `/api/e/${entity}?${new URLSearchParams(params)}`),
      one: (entity, id) => ok('GET', `/api/e/${entity}/${id}`),
    };
  }

  return { base, db, store, as, close: () => { server.close(); rmSync(dir, { recursive: true, force: true }); } };
}
