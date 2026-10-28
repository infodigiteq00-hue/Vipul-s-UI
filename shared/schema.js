// Entity definitions shared by server (tables, validation) and browser (forms, tables).
// Keep this file free of Node- or DOM-only APIs.

const field = type => (label, o = {}) => ({ type, label, ...o });

export const text = field('text');
export const textarea = field('textarea');
export const int = field('int');
export const num = field('number');
export const money = field('money');
export const pct = field('percent');
export const date = field('date');
export const datetime = field('datetime');
export const bool = field('bool');
/** Not a column: attachments stored in `documents` with category = field key. `{signature: true}` renders a pad. */
export const files = field('files');
export const choice = (label, options, o = {}) => ({ type: 'enum', label, options, ...o });
/** `where` narrows the option list, e.g. ref('users', 'Engineer', { where: { role: 'engineer' } });
 *  `filterBy: 'order_id'` narrows it to records matching this form's order_id. */
export const ref = (target, label, o = {}) => ({ type: 'ref', ref: target, label, ...o });

const SQL_TYPE = { int: 'INTEGER', bool: 'INTEGER', ref: 'INTEGER', number: 'REAL', money: 'REAL', percent: 'REAL' };
export const sqlType = f => SQL_TYPE[f.type] ?? 'TEXT';
export const isStored = f => f.type !== 'files';
export const NUMERIC = new Set(['int', 'number', 'money', 'percent', 'ref', 'bool']);

/**
 * entity({ name, module, label, plural?, prefix?, display, fields, computed?, list?, sort? })
 * - name: table + API path (/api/e/<name>)
 * - module: owning module id (write access, see roles.js)
 * - prefix: human code, e.g. 'PO' → PO-0001 (stored in `code`)
 * - display: field used as the record's label in refs and search
 * - computed: read-only values added by server `decorate` hooks (for table columns)
 * - list: default table columns
 * Field options: required, readonly, hidden, default, help, full (full-width),
 *   show(data) → bool (conditional), calc(data) → value (auto-computed, server is authoritative).
 */
export function entity(def) {
  for (const group of ['fields', 'computed']) {
    def[group] = Object.fromEntries(Object.entries(def[group] ?? {}).map(([key, f]) => [key, { ...f, key }]));
  }
  def.plural ??= def.label + 's';
  def.display ??= Object.keys(def.fields).find(k => def.fields[k].type === 'text') ?? 'code';
  def.list ??= Object.keys(def.fields).filter(k => isStored(def.fields[k])).slice(0, 6);
  def.sort ??= '-id';
  return def;
}

/** Field or computed definition by key (also knows the implicit columns). */
export function fieldOf(def, key) {
  return def.fields[key] ?? def.computed[key] ?? IMPLICIT[key] ?? { key, type: 'text', label: key };
}

const IMPLICIT = {
  id: { key: 'id', type: 'int', label: 'ID' },
  code: { key: 'code', type: 'text', label: 'No.' },
  created_at: { key: 'created_at', type: 'datetime', label: 'Created' },
  updated_at: { key: 'updated_at', type: 'datetime', label: 'Updated' },
};
