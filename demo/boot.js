// Starts the real backend inside the page (SQLite via WASM), seeds demo data, routes fetch('/api/…') to it, then loads the app.
globalThis.process = { env: {}, argv: [], exit() {}, cwd: () => '/' };
globalThis.Buffer = { isBuffer: () => false, concat: a => a.join(''), from: () => ({ length: 64 }) }; // body chunks are strings here
globalThis.__SQL = await initSqlJs({ locateFile: f => `/demo/${f}` });

await import('/server/seed.js'); // builds the app (captures its request handler) and fills it with demo data
const handler = globalThis.__handler;

const realFetch = fetch.bind(globalThis);
let cookie = '';
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

globalThis.fetch = (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return realFetch(input, init);
  const method = (init.method ?? 'GET').toUpperCase();
  if (method === 'POST' && /^\/api\/(files|extract)$/.test(url.pathname)) return Promise.resolve(json(501, { error: 'File upload and document autofill need the full app — not available in this demo' }));

  const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  if (cookie) headers.cookie = cookie;
  const body = typeof init.body === 'string' ? init.body : '';
  return new Promise(resolve => {
    const on = {};
    const req = { url: url.pathname + url.search, method, headers, // readJson() registers data → end → error; deliver the body once it has all three
      on(ev, cb) { on[ev] = cb; if (ev === 'error') queueMicrotask(() => { if (body) on.data?.(body); on.end?.(); }); }, destroy() {} };
    const out = {};
    const res = {
      headersSent: false,
      setHeader() {},
      writeHead(status, h) { out.status = status; out.headers = h; this.headersSent = true; },
      end(data) {
        const { 'Set-Cookie': set, ...h } = out.headers ?? {};
        for (const c of [].concat(set ?? [])) cookie = /Max-Age=0/i.test(c) ? '' : c.split(';')[0];
        resolve(new Response(data, { status: out.status ?? 200, headers: h }));
      },
    };
    handler(req, res);
  });
};

// Start signed in as admin; sign out and use any other demo user to see a role's view.
await fetch('/api/login', { method: 'POST', headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'demo' }) });
await import('/js/main.js');
