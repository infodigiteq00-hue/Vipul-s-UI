import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { entities } from '../shared/entities/index.js';
import { sqlType, isStored } from '../shared/schema.js';

/** Opens SQLite and creates/extends one table per entity. Adding a field to a schema = new column on next boot. */
export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

  for (const e of Object.values(entities)) {
    db.exec(`CREATE TABLE IF NOT EXISTS "${e.name}" (
      id INTEGER PRIMARY KEY, code TEXT,
      created_at TEXT DEFAULT (datetime('now','localtime')), updated_at TEXT, created_by INTEGER)`);
    const have = new Set(db.prepare(`PRAGMA table_info("${e.name}")`).all().map(c => c.name));
    for (const f of Object.values(e.fields)) {
      if (!isStored(f) || have.has(f.key)) continue;
      db.exec(`ALTER TABLE "${e.name}" ADD COLUMN "${f.key}" ${sqlType(f)}`);
    }
    // Every link is indexed so "open one project, see everything" stays fast.
    for (const f of Object.values(e.fields)) {
      if (f.type === 'ref' || f.key === 'status') db.exec(`CREATE INDEX IF NOT EXISTS "ix_${e.name}_${f.key}" ON "${e.name}"("${f.key}")`);
    }
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE INDEX IF NOT EXISTS ix_documents_rec ON documents(entity, record_id);`);
  if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'password_hash')) {
    db.exec('ALTER TABLE users ADD COLUMN password_hash TEXT');
    db.exec('ALTER TABLE documents ADD COLUMN path TEXT');
  }
  return db;
}

/** Runs fn inside a transaction (nested calls join the outer one). */
export function tx(db, fn) {
  if (db.isTransaction) return fn();
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
