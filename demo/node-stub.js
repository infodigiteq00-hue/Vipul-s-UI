// Browser stand-ins for the Node built-ins the server imports, so the real server code runs unchanged in a page.
// index.html's import map points every `node:*` specifier here. node:sqlite is backed by sql.js (SQLite → WASM).
// Uploads, OCR and password hashing are inert: the demo blocks those routes / accepts any password.

// ---- node:sqlite  (the subset the app uses: exec, prepare().all/get/run, isTransaction)
let single; // every path shares one in-memory database
export class DatabaseSync {
  constructor() {
    if (single) return single;
    single = this;
    this.db = new globalThis.__SQL.Database();
    this.isTransaction = false;
  }
  exec(sql) {
    this.db.exec(sql);
    if (/^\s*BEGIN/i.test(sql)) this.isTransaction = true;
    else if (/^\s*(COMMIT|ROLLBACK)/i.test(sql)) this.isTransaction = false;
  }
  prepare(sql) {
    const self = this;
    // one plain object = named params ($name in SQL); otherwise positional
    const params = a => (a.length === 1 && a[0] && typeof a[0] === 'object'
      ? Object.fromEntries(Object.entries(a[0]).map(([k, v]) => [`$${k}`, v ?? null]))
      : a.map(v => v ?? null));
    const rows = (a, first) => {
      const st = self.db.prepare(sql), out = [];
      try { st.bind(params(a)); while (st.step()) { out.push(st.getAsObject()); if (first) break; } } finally { st.free(); }
      return out;
    };
    return {
      all: (...a) => rows(a),
      get: (...a) => rows(a, true)[0],
      run: (...a) => {
        self.db.run(sql, params(a));
        return { changes: self.db.getRowsModified(), lastInsertRowid: self.db.exec('SELECT last_insert_rowid()')[0].values[0][0] };
      },
    };
  }
}

// ---- node:http — keep the request handler; demo/boot.js feeds it fetch() calls
export const createServer = handler => { globalThis.__handler ??= handler; return { listen() {}, on() {}, close() {} }; };

// ---- node:crypto — demo accepts any password
const hex = u8 => [...u8].map(b => b.toString(16).padStart(2, '0')).join('');
export const randomBytes = n => {
  const u8 = crypto.getRandomValues(new Uint8Array(n));
  return { toString: enc => (enc === 'base64url' ? btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : hex(u8)) };
};
export const scryptSync = () => ({ length: 64, toString: () => 'demo' });
export const timingSafeEqual = () => true;

// ---- node:path / node:url
export const join = (...p) => p.join('/').replace(/\/+/g, '/');
export const normalize = p => p;
export const extname = p => /\.[^./]*$/.exec(p)?.[0] ?? '';
export const dirname = p => p.replace(/\/[^/]*$/, '') || '/';
export const fileURLToPath = u => new URL(u).pathname;

// ---- node:fs, node:fs/promises, node:stream, node:child_process, node:util, node:os, node:zlib — never reached in the demo
const no = () => { throw Object.assign(new Error('Not available in the demo'), { code: 'ENOENT' }); };
export const mkdirSync = () => {};
export const existsSync = () => false;
export const rmSync = () => {};
export const unlinkSync = no, createReadStream = no, createWriteStream = no, statSync = () => undefined;
export const mkdtemp = no, writeFile = no, readdir = no, rm = no, tmpdir = () => '/tmp';
export const pipeline = no, execFile = no, inflateRawSync = no;
export class Transform {}
export const promisify = f => f;
