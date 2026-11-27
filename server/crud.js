// Generic record engine: list/get/save/remove for every entity, with per-module hooks.
import { entities } from '../shared/entities/index.js';
import { isStored, NUMERIC } from '../shared/schema.js';
import { err } from './http.js';
import { tx } from './db.js';

const IMPLICIT = ['id', 'code', 'created_at', 'updated_at', 'created_by'];
const q = s => `"${s}"`;

export function def(name) {
  const e = entities[name];
  if (!e) throw err(404, `Unknown entity: ${name}`);
  return e;
}
const columns = e => [...IMPLICIT, ...Object.values(e.fields).filter(isStored).map(f => f.key)];

function coerce(f, v) {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  switch (f.type) {
    case 'bool': return v === true || v === 1 || v === '1' || v === 'true' || v === 'on' ? 1 : 0;
    case 'int': case 'ref': { const n = Number(v); if (!Number.isInteger(n)) throw err(400, `${f.label}: whole number expected`); return n; }
    case 'number': case 'money': case 'percent': { const n = Number(v); if (!Number.isFinite(n)) throw err(400, `${f.label}: number expected`); return n; }
    case 'date': if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw err(400, `${f.label}: date expected (YYYY-MM-DD)`); return v;
    case 'enum': if (!f.options.includes(v)) throw err(400, `${f.label}: “${v}” is not an option`); return v;
    default: return typeof v === 'object' ? JSON.stringify(v) : String(v).trim() || null;
  }
}

/**
 * modules: array of server module objects ({ id, hooks, onOrderChange }).
 * Returns the store; each request gets ctx bound helpers (ctx.list/get/save/remove/orderChanged).
 */
export function createStore(db, modules) {
  const hooksFor = name => modules.flatMap(m => m.hooks?.[name] ? [m.hooks[name]] : []);
  const runHooks = (name, kind, ...args) => { for (const h of hooksFor(name)) h[kind]?.(...args); };

  function where(e, query) {
    const conds = [], vals = [];
    for (const [k, raw] of Object.entries(query)) {
      if (raw === undefined || raw === '' || !(k in e.fields || k === 'id' || k === 'code') || !isStored(e.fields[k] ?? {})) continue;
      const f = e.fields[k] ?? { type: k === 'id' ? 'int' : 'text' };
      const parts = NUMERIC.has(f.type) || f.type === 'enum' ? String(raw).split(',') : [raw];
      if (raw === 'null') conds.push(`${q(k)} IS NULL`);
      else { conds.push(`${q(k)} IN (${parts.map(() => '?').join(',')})`); vals.push(...parts.map(p => (NUMERIC.has(f.type) ? Number(p) : p))); }
    }
    if (query.q) {
      const like = ['code', ...Object.values(e.fields).filter(f => f.type === 'text' || f.type === 'textarea').map(f => f.key)];
      const needle = String(query.q).toLowerCase();
      const enums = Object.values(e.fields).filter(f => f.type === 'enum')
        .map(f => [f.key, f.options.filter(o => String(f.labels?.[o] ?? o).toLowerCase().includes(needle))]).filter(([, hit]) => hit.length);
      conds.push(`(${[...like.map(k => `${q(k)} LIKE ?`), ...enums.map(([k, hit]) => `${q(k)} IN (${hit.map(() => '?').join(',')})`)].join(' OR ')})`);
      vals.push(...like.map(() => `%${query.q}%`), ...enums.flatMap(([, hit]) => hit)); // so typing “engineer” or “overdue” also matches roles / statuses
    }
    return { sql: conds.length ? ' WHERE ' + conds.join(' AND ') : '', vals };
  }

  /** Adds row._ref = { field: label } for every ref field, one query per target entity. */
  function attachRefs(e, rows) {
    for (const f of Object.values(e.fields)) {
      if (f.type !== 'ref') continue;
      const ids = [...new Set(rows.map(r => r[f.key]).filter(v => v != null))];
      if (!ids.length) continue;
      const t = def(f.ref);
      const labels = new Map(db.prepare(`SELECT id, COALESCE(${q(t.display)}, code) AS l FROM ${q(t.name)} WHERE id IN (${ids.map(() => '?').join(',')})`)
        .all(...ids).map(r => [r.id, r.l]));
      for (const r of rows) if (r[f.key] != null) (r._ref ??= {})[f.key] = labels.get(r[f.key]) ?? `#${r[f.key]}`;
    }
    return rows;
  }

  function list(ctx, name, query = {}) {
    const e = def(name);
    const w = where(e, query);
    const cols = columns(e);
    let sort = String(query.sort || e.sort), dir = 'ASC';
    if (sort.startsWith('-')) { sort = sort.slice(1); dir = 'DESC'; }
    if (!cols.includes(sort)) sort = 'id';
    const limit = Math.min(+query.limit || 200, 2000), offset = +query.offset || 0;
    const rows = db.prepare(`SELECT ${cols.map(q).join(',')} FROM ${q(name)}${w.sql} ORDER BY ${q(sort)} ${dir}, id ${dir} LIMIT ? OFFSET ?`).all(...w.vals, limit, offset);
    const { n } = db.prepare(`SELECT COUNT(*) n FROM ${q(name)}${w.sql}`).get(...w.vals);
    attachRefs(e, rows);
    runHooks(name, 'decorate', rows, ctx);
    return { rows, total: n };
  }

  function raw(name, id) {
    const e = def(name);
    return db.prepare(`SELECT ${columns(e).map(q).join(',')} FROM ${q(name)} WHERE id = ?`).get(id);
  }

  function get(ctx, name, id) {
    const row = raw(name, id);
    if (!row) throw err(404, `${def(name).label} not found`);
    attachRefs(def(name), [row]);
    runHooks(name, 'decorate', [row], ctx);
    return row;
  }

  /** opts.id → update; opts.trusted → server code may set readonly fields. */
  function save(ctx, name, input, opts = {}) {
    const e = def(name);
    return tx(db, () => {
      const old = opts.id ? raw(name, opts.id) : null;
      if (opts.id && !old) throw err(404, `${e.label} not found`);
      const data = {};
      for (const f of Object.values(e.fields)) {
        if (!isStored(f) || (f.readonly && !opts.trusted) || !(f.key in input)) continue;
        data[f.key] = coerce(f, input[f.key]);
      }
      const hctx = { ...ctx, old, input };
      runHooks(name, 'beforeSave', data, hctx);
      const merged = { ...old, ...data };
      for (const f of Object.values(e.fields)) {
        if (!old && merged[f.key] == null && f.default !== undefined && isStored(f)) merged[f.key] = data[f.key] = typeof f.default === 'function' ? f.default(merged) : f.default;
      }
      for (const f of Object.values(e.fields)) if (f.calc) merged[f.key] = data[f.key] = coerce(f, f.calc(merged));
      for (const f of Object.values(e.fields)) {
        if (f.required && isStored(f) && (merged[f.key] == null || merged[f.key] === '') && (!f.show || f.show(merged))) throw err(400, `${f.label} is required`);
      }
      for (const [k, v] of Object.entries(data)) {
        if (!e.fields[k] || !isStored(e.fields[k])) delete data[k];
        else data[k] = v === undefined ? null : coerce(e.fields[k], v);
      }
      const keys = Object.keys(data);
      let id = opts.id;
      if (old) {
        if (keys.length) db.prepare(`UPDATE ${q(name)} SET ${keys.map(k => `${q(k)} = ?`).join(',')}, updated_at = datetime('now','localtime') WHERE id = ?`).run(...keys.map(k => data[k]), id);
      } else {
        id = Number(db.prepare(`INSERT INTO ${q(name)} (${['created_by', ...keys].map(q).join(',')}) VALUES (${['?', ...keys.map(() => '?')].join(',')})`)
          .run(ctx.user?.id ?? null, ...keys.map(k => data[k])).lastInsertRowid);
        if (e.prefix) db.prepare(`UPDATE ${q(name)} SET code = ? WHERE id = ?`).run(`${e.prefix}-${String(id).padStart(4, '0')}`, id);
      }
      const row = raw(name, id);
      runHooks(name, 'afterSave', row, hctx);
      touchOrders(ctx, name, row, old);
      return get(ctx, name, id);
    });
  }

  function remove(ctx, name, id) {
    const e = def(name);
    return tx(db, () => {
      const row = raw(name, id);
      if (!row) throw err(404, `${e.label} not found`);
      runHooks(name, 'beforeDelete', row, ctx); // may block, or clear dependent rows first
      for (const other of Object.values(entities)) {
        for (const f of Object.values(other.fields)) {
          if (f.type !== 'ref' || f.ref !== name || other.name === 'documents') continue;
          const { n } = db.prepare(`SELECT COUNT(*) n FROM ${q(other.name)} WHERE ${q(f.key)} = ?`).get(id);
          if (n) throw err(409, `Can’t delete: used by ${n} ${n === 1 ? other.label : other.plural}`);
        }
      }
      db.prepare(`DELETE FROM ${q(name)} WHERE id = ?`).run(id);
      db.prepare('DELETE FROM documents WHERE entity = ? AND record_id = ?').run(name, id);
      runHooks(name, 'afterDelete', row, ctx);
      touchOrders(ctx, name, null, row);
      return { ok: true };
    });
  }

  function touchOrders(ctx, name, row, old) {
    const ids = name === 'orders' ? [row?.id ?? old?.id] : [row?.order_id, old?.order_id];
    for (const id of new Set(ids.filter(Boolean))) orderChanged(ctx, id);
  }

  /** Lets every module react to "something about this order changed" (status engine, etc.). Re-entry safe. */
  function orderChanged(ctx, orderId) {
    const busy = (ctx._orderBusy ??= new Set());
    if (busy.has(orderId)) return;
    busy.add(orderId);
    try { for (const m of modules) m.onOrderChange?.(orderId, ctx); } finally { busy.delete(orderId); }
  }

  /** [{id, code, label}] for ref pickers. */
  function options(ctx, name, query = {}) {
    const e = def(name);
    const w = where(e, query);
    return db.prepare(`SELECT id, code, COALESCE(${q(e.display)}, code) AS label FROM ${q(name)}${w.sql} ORDER BY id DESC LIMIT 1000`).all(...w.vals);
  }

  return { list, get, raw, save, remove, options, orderChanged };
}
