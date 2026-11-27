import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { openDb } from './db.js';
import { router, readJson, send, serveStatic, err, HttpError } from './http.js';
import { createStore, def } from './crud.js';
import { currentUser, checkPassword, createSession, sessionCookie, ensureAdmin, hashPassword } from './auth.js';
import { filesApi } from './files.js';
import { extract } from './extract.js';
import { modules } from './modules/index.js';
import { can, ACCESS } from '../shared/roles.js';
import { SETTINGS } from '../shared/settings.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WEB = join(ROOT, 'web'), SHARED = join(ROOT, 'shared');
const LEVEL = { critical: 0, warn: 1, info: 2 };
const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'";

/** Builds the app. opts: { dbPath, uploadsDir }. Returns { server, db, store }. */
export function createApp({ dbPath = join(ROOT, 'data/app.db'), uploadsDir = join(ROOT, 'data/uploads') } = {}) {
  const db = openDb(dbPath);
  ensureAdmin(db);
  const store = createStore(db, modules);
  const files = filesApi(uploadsDir);
  const r = router();

  const setting = key => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : SETTINGS[key]?.default;
  };
  const mustWrite = (ctx, entity) => {
    const e = def(entity);
    if (entity === 'documents' || !can(ctx.user, e.module)) throw err(403, `No write access to ${e.plural}`);
  };
  const adminOnly = ctx => { if (ctx.user.role !== 'admin') throw err(403, 'Admin only'); };

  // ---- auth
  r.add('POST', '/api/login', async ctx => {
    const { username, password } = ctx.body;
    const u = db.prepare('SELECT id, password_hash FROM users WHERE username = ? AND active = 1').get(String(username ?? '').trim());
    if (!u || !checkPassword(String(password ?? ''), u.password_hash)) throw err(401, 'Wrong username or password');
    ctx.setCookie(sessionCookie(createSession(db, u.id)));
    return { ok: true };
  }, { public: true });
  r.add('POST', '/api/logout', ctx => {
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token = ?').run(ctx.user.id, ctx.cookieToken);
    ctx.setCookie(sessionCookie('', 0));
    return { ok: true };
  });
  r.add('GET', '/api/me', ctx => ({
    user: ctx.user,
    modules: Object.keys(ACCESS).filter(m => can(ctx.user, m)),
    company: setting('company_name'),
  }));
  r.add('PUT', '/api/users/:id/password', ctx => {
    if (ctx.user.role !== 'admin' && ctx.user.id !== +ctx.params.id) throw err(403, 'Not allowed');
    const pw = String(ctx.body.password ?? '');
    if (pw.length < 6) throw err(400, 'Password must be at least 6 characters');
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(pw), +ctx.params.id);
    return { ok: true };
  });

  // ---- generic records (reads open to signed-in users so refs resolve; writes need module access)
  r.add('GET', '/api/e/:entity', ctx => ctx.list(ctx.params.entity, ctx.query));
  r.add('GET', '/api/e/:entity/:id', ctx => ctx.get(ctx.params.entity, +ctx.params.id));
  r.add('POST', '/api/e/:entity', ctx => { mustWrite(ctx, ctx.params.entity); return ctx.save(ctx.params.entity, ctx.body); });
  r.add('PUT', '/api/e/:entity/:id', ctx => { mustWrite(ctx, ctx.params.entity); return ctx.save(ctx.params.entity, ctx.body, { id: +ctx.params.id }); });
  r.add('DELETE', '/api/e/:entity/:id', ctx => { adminOnly(ctx); return ctx.remove(ctx.params.entity, +ctx.params.id); }); // deleting is destructive: admin only
  r.add('GET', '/api/options/:entity', ctx => store.options(ctx, ctx.params.entity, ctx.query));

  // ---- files
  r.add('GET', '/api/files', ctx => {
    const { entity, record_id, order_id } = ctx.query;
    if (order_id) return ctx.list('documents', { order_id, limit: 2000 });
    return ctx.list('documents', { entity, record_id, category: ctx.query.category, limit: 2000 });
  });
  r.add('POST', '/api/files', ctx => { mustWrite(ctx, ctx.query.entity); return files.upload(ctx); }, { rawBody: true });
  // Autofill a form from an uploaded document (nothing is saved).
  r.add('POST', '/api/extract', ctx => { mustWrite(ctx, ctx.query.entity); return extract(ctx); }, { rawBody: true });
  r.add('GET', '/api/files/:id/raw', (ctx, res) => { files.download(ctx, res); return undefined; }, { stream: true });
  r.add('DELETE', '/api/files/:id', ctx => {
    const doc = store.raw('documents', +ctx.params.id);
    if (doc) mustWrite(ctx, doc.entity);
    return files.remove(ctx);
  });

  // ---- settings + alerts
  r.add('GET', '/api/settings', () => Object.fromEntries(Object.entries(SETTINGS).map(([k, s]) => [k, { ...s, value: setting(k) }])));
  r.add('PUT', '/api/settings', ctx => {
    adminOnly(ctx);
    for (const [k, v] of Object.entries(ctx.body)) if (k in SETTINGS) db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, JSON.stringify(v));
    return { ok: true };
  });
  // An alert goes to roles with access to its module, or to alert.roles when given (admin sees all).
  r.add('GET', '/api/alerts', ctx => modules
    .filter(m => m.alerts)
    .flatMap(m => m.alerts(ctx).map(a => ({ module: m.id, level: 'info', ...a })))
    .filter(a => (a.roles ? ctx.user.role === 'admin' || a.roles.includes(ctx.user.role) : can(ctx.user, a.module)))
    .sort((a, b) => LEVEL[a.level] - LEVEL[b.level] || String(a.date ?? '').localeCompare(String(b.date ?? ''))));

  // ---- module routes: 'GET /api/x/:id': ctx => result   (guarded by the module's role access)
  for (const m of modules) {
    for (const [key, handler] of Object.entries(m.routes ?? {})) {
      const [method, path] = key.split(' ');
      r.add(method, path, handler, { module: m.id });
    }
    m.init?.({ db, store, setting });
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const path = url.pathname;
    try {
      if (!path.startsWith('/api/')) {
        res.setHeader('Content-Security-Policy', CSP);
        const ok = path.startsWith('/shared/') ? serveStatic(req, res, SHARED, path.slice(7))
          : serveStatic(req, res, WEB, path === '/' ? '/index.html' : path);
        if (!ok) send(res, 404, 'Not found');
        return;
      }
      const route = r.match(req.method, path);
      if (!route) throw err(404, 'No such endpoint');
      const user = currentUser(db, req);
      if (!route.meta.public && !user) throw err(401, 'Please sign in');
      if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'fetch') throw err(403, 'Missing X-Requested-With header');
      if (route.meta.module && !can(user, route.meta.module)) throw err(403, 'Your role can’t access this');
      const cookie = [];
      const ctx = {
        db, store, user, req, setting,
        params: route.params,
        query: Object.fromEntries(url.searchParams),
        body: route.meta.rawBody || req.method === 'GET' ? {} : await readJson(req),
        cookieToken: (req.headers.cookie ?? '').match(/sid=([^;]+)/)?.[1],
        setCookie: c => cookie.push(c),
      };
      ctx.list = (n, q) => store.list(ctx, n, q);
      ctx.get = (n, id) => store.get(ctx, n, id);
      ctx.save = (n, data, o) => store.save(ctx, n, data, o);
      ctx.remove = (n, id) => store.remove(ctx, n, id);
      ctx.orderChanged = id => store.orderChanged(ctx, id);
      const out = await route.handler(ctx, res);
      if (!route.meta.stream) send(res, 200, out ?? { ok: true }, cookie.length ? { 'Set-Cookie': cookie } : {});
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      if (!res.headersSent) send(res, e.status ?? 500, { error: e instanceof HttpError ? e.message : 'Server error' });
      else res.end();
    }
  });
  return { server, db, store };
}
