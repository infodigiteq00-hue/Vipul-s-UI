// Module 5 — margin calculation. Read-only analytics over sales + purchase + billing. Everything ex-GST:
//   Selling (line)    = order_items.qty × sell_price.   Selling (PO) = orders.po_value (Σ lines when PO value is blank).
//   Estimated cost    = per line: Σ VPO qty × price (status ≠ Cancelled) when VPOs exist,
//                       else finalized quote qty × price − discount + freight + other charges, else null ("no cost yet").
//                       Lines that need no purchase (services / labour) cost 0.
//   Actual cost       = Σ purchase_invoices.value.
//   Gross profit      = selling − estimated cost;  GM % = GP / selling × 100   (₹5,00,000 − ₹4,25,000 = ₹75,000 = 15%).
//   Final estimated   = GP − orders.other_costs.
//   Final actual      = (Σ invoices.amount, or PO value until billed) − actual cost − other costs.
// Cancelled orders are excluded everywhere. Totals and level tables count only fully costed POs (every purchasable
// line has a VPO or finalized quote); POs still awaiting a cost are listed separately so they can't inflate margin.
import { err } from '../http.js';
import { round2 } from '../../shared/format.js';

const LEVELS = ['product', 'po', 'project', 'customer', 'salesperson', 'vendor'];
const SUMS = ['po_value', 'selling', 'cost', 'actual_cost', 'other_costs', 'final_estimated', 'final_actual'];
const ACTIVE = `COALESCE(o.cancelled, 0) = 0 AND COALESCE(o.status, '') <> 'Cancelled'`;

export const pct = (part, whole) => (whole ? round2((part / whole) * 100) : null);
const sum = (rows, k) => rows.reduce((s, r) => s + (r[k] ?? 0), 0);

/** Orders + costed lines (3 queries). orderIds limits to those orders. */
function compute(db, orderIds) {
  const only = orderIds ? ` AND o.id IN (${orderIds.map(() => '?').join(',') || 'NULL'})` : '';
  const ids = orderIds ?? [];
  const orders = db.prepare(`SELECT o.id order_id, o.code, o.project_name, o.customer_id, c.name customer, o.salesperson_id, u.name salesperson,
      COALESCE(o.po_value, 0) po_value, COALESCE(o.other_costs, 0) other_costs,
      (SELECT SUM(amount) FROM invoices WHERE order_id = o.id) billed,
      (SELECT SUM(value) FROM purchase_invoices WHERE order_id = o.id) actual_cost
    FROM orders o LEFT JOIN customers c ON c.id = o.customer_id LEFT JOIN users u ON u.id = o.salesperson_id
    WHERE ${ACTIVE}${only} ORDER BY o.id`).all(...ids);
  // SQLite: with a single MAX(), bare columns come from that row → the latest finalized quote per line.
  const lines = db.prepare(`SELECT i.id, i.order_id, i.item, i.qty, i.unit, i.sell_price, COALESCE(i.qty, 0) * COALESCE(i.sell_price, 0) selling,
      COALESCE(i.requires_purchase, 1) requires_purchase, q.cost quote_cost, q.vendor_id quote_vendor_id, q.vendor quote_vendor,
      (SELECT SUM(value) FROM purchase_invoices WHERE order_item_id = i.id) actual_cost
    FROM order_items i JOIN orders o ON o.id = i.order_id
    LEFT JOIN (SELECT x.order_item_id, x.vendor_id, v.name vendor, MAX(x.id),
        COALESCE(x.qty, 0) * COALESCE(x.price, 0) - COALESCE(x.discount, 0) + COALESCE(x.freight, 0) + COALESCE(x.other_charges, 0) cost
      FROM quotations x LEFT JOIN vendors v ON v.id = x.vendor_id WHERE x.selected = 1 GROUP BY x.order_item_id) q ON q.order_item_id = i.id
    WHERE ${ACTIVE}${only} ORDER BY i.id`).all(...ids);
  const vpo = Map.groupBy(db.prepare(`SELECT p.order_item_id, p.vendor_id, v.name vendor, SUM(COALESCE(p.qty, 0) * COALESCE(p.price, 0)) cost
    FROM purchase_orders p JOIN orders o ON o.id = p.order_id LEFT JOIN vendors v ON v.id = p.vendor_id
    WHERE COALESCE(p.status, '') <> 'Cancelled' AND ${ACTIVE}${only} GROUP BY p.order_item_id, p.vendor_id`).all(...ids), p => p.order_item_id);

  for (const l of lines) {
    const po = vpo.get(l.id), quote = l.quote_cost != null ? [{ vendor_id: l.quote_vendor_id, vendor: l.quote_vendor, cost: l.quote_cost }] : null;
    l.parts = !l.requires_purchase ? [] : po ?? quote ?? [];  // cost split by vendor
    l.source = !l.requires_purchase ? '—' : po ? 'PO' : quote ? 'Quote' : '—';
    l.cost = !l.requires_purchase ? 0 : l.parts.length ? round2(sum(l.parts, 'cost')) : null;
    l.vendor = l.parts.map(p => p.vendor).join(', ') || null;
    l.actual_cost ??= 0;
    l.gross_profit = l.cost == null ? null : round2(l.selling - l.cost);
    l.gross_margin_pct = l.cost == null ? null : pct(l.selling - l.cost, l.selling);
  }
  const byOrder = Map.groupBy(lines, l => l.order_id);
  return {
    lines,
    orders: orders.map(o => {
      const ls = byOrder.get(o.order_id) ?? [];
      const selling = o.po_value || round2(sum(ls, 'selling'));
      const revenue = o.billed || selling;
      const estimated_cost = round2(sum(ls, 'cost')), actual_cost = round2(o.actual_cost ?? 0);
      const gross_profit = round2(selling - estimated_cost);
      const final_estimated = round2(gross_profit - o.other_costs);
      const final_actual = round2(revenue - actual_cost - o.other_costs);
      return {
        ...o, billed: o.billed ?? 0, selling, estimated_cost, actual_cost, gross_profit, gross_margin_pct: pct(gross_profit, selling),
        final_estimated, final_estimated_pct: pct(final_estimated, selling), final_actual, final_actual_pct: pct(final_actual, revenue),
        costed: ls.length > 0 && ls.every(l => l.cost != null),
        missing_lines: ls.filter(l => l.cost == null).length,
      };
    }),
  };
}

/** Margin per non-cancelled customer PO (optionally only orderIds). */
export function orderMargins(db, orderIds) {
  return compute(db, orderIds).orders;
}

/** POs left out of margin totals because some purchasable line has no cost yet (or the PO has no lines). */
function awaitingCost(orders) {
  const list = orders.filter(o => !o.costed).map(o => ({ order_id: o.order_id, code: o.code, project_name: o.project_name, customer: o.customer, po_value: o.po_value, missing_lines: o.missing_lines }));
  return { count: list.length, po_value: round2(sum(list, 'po_value')), orders: list };
}

/** Company-wide totals across fully costed, non-cancelled orders (dashboard), plus the POs awaiting cost. */
export function marginTotals(db) {
  const all = orderMargins(db), rows = all.filter(o => o.costed), s = k => round2(sum(rows, k));
  const selling = s('selling'), gross_profit = s('gross_profit');
  return {
    po_value: s('po_value'), selling, estimated_cost: s('estimated_cost'), actual_cost: s('actual_cost'), gross_profit,
    gross_margin_pct: pct(gross_profit, selling), other_costs: s('other_costs'), final_estimated: s('final_estimated'), final_actual: s('final_actual'),
    costed_count: rows.length, uncosted: awaitingCost(all),
  };
}

/** Sums items by key → rows with gross profit + GM %. */
export function rollup(items) {
  const groups = new Map();
  for (const it of items) {
    let g = groups.get(it.key);
    if (!g) groups.set(it.key, (g = { key: it.key, label: it.label, count: 0, uncosted: 0 }));
    g.count++;
    g.uncosted += it.uncosted ? 1 : 0;
    for (const k of SUMS) if (it[k] != null) g[k] = (g[k] ?? 0) + it[k];
  }
  return [...groups.values()].map(g => {
    for (const k of SUMS) if (g[k] != null) g[k] = round2(g[k]);
    g.gross_profit = round2(g.selling - g.cost);
    g.gross_margin_pct = pct(g.gross_profit, g.selling);
    return g;
  });
}

const ORDER_KEY = {
  po: o => [o.order_id, `${o.code} · ${o.project_name}`],
  project: o => [o.project_name, o.project_name],
  customer: o => [o.customer_id, o.customer],
  salesperson: o => [o.salesperson_id, o.salesperson ?? 'Unassigned'],
};

/** Items to roll up for a level: one per order, per line (product) or per line × vendor (vendor). */
function items(level, { orders, lines }) {
  if (level === 'product') return lines.map(l => ({ order_id: l.order_id, key: l.item.trim().toLowerCase(), label: l.item, selling: l.selling, cost: l.cost ?? 0, actual_cost: l.actual_cost, uncosted: l.cost == null }));
  if (level === 'vendor') return lines.flatMap(l => l.parts.map(p => ({
    order_id: l.order_id, key: p.vendor_id, label: p.vendor ?? 'Unknown vendor', cost: p.cost,
    selling: l.cost ? (l.selling * p.cost) / l.cost : l.selling / l.parts.length, // selling split in proportion to cost
  })));
  return orders.map(o => {
    const [key, label] = ORDER_KEY[level](o);
    return { order_id: o.order_id, key, label, po_value: o.po_value, selling: o.selling, cost: o.estimated_cost, actual_cost: o.actual_cost, other_costs: o.other_costs, final_estimated: o.final_estimated, final_actual: o.final_actual, uncosted: !o.costed };
  });
}

export default {
  id: 'margins',
  routes: {
    'GET /api/margins': ctx => {
      const level = ctx.query.level || 'po';
      if (!LEVELS.includes(level)) throw err(400, `Level must be one of ${LEVELS.join(', ')}`);
      const data = compute(ctx.db);
      const costed = new Set(data.orders.filter(o => o.costed).map(o => o.order_id));
      const list = items(level, data).filter(i => costed.has(i.order_id));
      const [totals = { count: 0, uncosted: 0, selling: 0, cost: 0, gross_profit: 0, gross_margin_pct: null }] = rollup(list.map(i => ({ ...i, key: 0, label: 'Total' })));
      return { level, rows: rollup(list).sort((a, b) => b.gross_profit - a.gross_profit), totals, costed_count: costed.size, uncosted: awaitingCost(data.orders) };
    },
    'GET /api/margins/order/:id': ctx => {
      const { orders: [o], lines } = compute(ctx.db, [+ctx.params.id]);
      if (!o) throw err(404, 'Customer PO not found or cancelled');
      return { ...o, lines: lines.map(({ parts, quote_cost, quote_vendor_id, quote_vendor, ...l }) => l) };
    },
  },
};
