// Modules 3, 4, 6 — purchase pending (Required → Purchased → Pending), vendor quote comparison + finalization,
// vendor purchase orders and purchase invoices.
import { err } from '../http.js';
import { round2, today, daysUntil, fmtDate } from '../../shared/format.js';

const LIVE = `p.order_item_id = i.id AND p.status IS NOT 'Cancelled'`;
const BOUGHT = `(SELECT COALESCE(SUM(p.qty), 0) FROM purchase_orders p WHERE ${LIVE})`;
const OPEN = `COALESCE(o.status, '') NOT IN ('Cancelled', 'Order Completed') AND COALESCE(o.cancelled, 0) = 0`;
const sum = (rows, f) => round2(rows.reduce((s, r) => s + (+f(r) || 0), 0));

/** order_items rows → purchased_qty (live VPOs), pending_qty, vendor (VPO vendors, else finalized quote). One query. */
function decorateItems(rows, { db }) {
  if (!rows.length) return;
  const ids = rows.map(r => r.id);
  const got = new Map(db.prepare(`SELECT i.id, ${BOUGHT} bought,
      COALESCE((SELECT GROUP_CONCAT(name, ', ') FROM (SELECT DISTINCT v.name FROM purchase_orders p JOIN vendors v ON v.id = p.vendor_id WHERE ${LIVE})),
        (SELECT v.name FROM quotations q JOIN vendors v ON v.id = q.vendor_id WHERE q.order_item_id = i.id AND q.selected = 1 LIMIT 1)) vendor
    FROM order_items i WHERE i.id IN (${ids.map(() => '?').join(',')})`).all(...ids).map(r => [r.id, r]));
  for (const r of rows) {
    const g = got.get(r.id);
    r.purchased_qty = g?.bought ?? 0;
    r.pending_qty = +r.requires_purchase ? Math.max(0, round2((+r.qty || 0) - r.purchased_qty)) : 0;
    r.vendor = g?.vendor ?? null;
  }
}

export default {
  id: 'purchase',
  routes: {
    // Module 3 — live purchase pending report across every open customer PO.
    'GET /api/purchase/pending': ctx => {
      const { order_id, pending } = ctx.query;
      const rows = ctx.db.prepare(`SELECT i.*, o.code order_code, o.po_number, o.project_name, o.delivery_date, o.status order_status, c.name customer
        FROM order_items i JOIN orders o ON o.id = i.order_id LEFT JOIN customers c ON c.id = o.customer_id
        WHERE i.requires_purchase = 1 AND ${OPEN}${order_id ? ' AND o.id = ?' : ''} ORDER BY o.id DESC, i.id`).all(...(order_id ? [+order_id] : []));
      decorateItems(rows, ctx);
      const orders = new Map();
      for (const { order_code, po_number, project_name, delivery_date, order_status, customer, ...line } of rows) {
        if (pending === '1' && !(line.pending_qty > 0)) continue;
        if (!orders.has(line.order_id)) orders.set(line.order_id, { id: line.order_id, code: order_code, po_number, project_name, delivery_date, status: order_status, customer, lines: [] });
        orders.get(line.order_id).lines.push(line);
      }
      for (const o of orders.values()) Object.assign(o, { required: sum(o.lines, l => l.qty), purchased: sum(o.lines, l => l.purchased_qty), pending: sum(o.lines, l => l.pending_qty) });
      return {
        orders: [...orders.values()],
        summary: { orders: new Set(rows.map(r => r.order_id)).size, lines: rows.length, pending_lines: rows.filter(r => r.pending_qty > 0).length, done_lines: rows.filter(r => !(r.pending_qty > 0)).length },
      };
    },

    // Workspace: lines with their vendor comparison, VPOs, purchase invoices, totals.
    'GET /api/purchase/order/:orderId': ctx => {
      const id = +ctx.params.orderId;
      const order = ctx.get('orders', id);
      const by = { order_id: id, limit: 2000, sort: 'id' };
      const lines = ctx.list('order_items', by).rows;
      const quotes = ctx.list('quotations', by).rows;
      const pos = ctx.list('purchase_orders', by).rows;
      const invoices = ctx.list('purchase_invoices', by).rows;
      const unit = q => (+q.final_cost || 0) / (+q.qty || 1); // landed cost per unit, so unequal quantities compare fairly
      for (const l of lines) {
        l.quotations = quotes.filter(q => q.order_item_id === l.id).sort((a, b) => unit(a) - unit(b));
        const min = l.quotations.length > 1 ? unit(l.quotations[0]) : null;
        for (const q of l.quotations) q.lowest = +(unit(q) === min);
      }
      const live = pos.filter(p => p.status !== 'Cancelled'), need = lines.filter(l => +l.requires_purchase);
      return {
        order, lines, purchase_orders: pos, purchase_invoices: invoices,
        totals: {
          required: sum(need, l => l.qty), purchased: sum(need, l => l.purchased_qty), pending: sum(need, l => l.pending_qty),
          po_value: sum(live, p => p.qty * p.price), po_total: sum(live, p => p.total),
          invoice_value: sum(invoices, i => i.value), invoice_total: sum(invoices, i => i.total),
        },
      };
    },

    // Module 4 — finalize this vendor (siblings are un-selected by the afterSave hook; all quotes are kept).
    'POST /api/purchase/quotations/:id/finalize': ctx => ctx.save('quotations', { selected: 1 }, { id: +ctx.params.id }),

    // Module 6 — Customer PO → Requirement → Vendor Selection → Purchase Order.
    'POST /api/purchase/quotations/:id/create-po': ctx => {
      const q = ctx.get('quotations', +ctx.params.id);
      if (!+q.selected) throw err(409, 'Finalize this quotation before creating a purchase order');
      const b = ctx.body, data = { quotation_id: q.id, po_date: b.po_date || today() };
      for (const k of ['vpo_number', 'delivery_date', 'qty', 'payment_terms']) if (b[k] != null && b[k] !== '') data[k] = b[k];
      return ctx.save('purchase_orders', data);
    },
  },

  hooks: {
    order_items: { decorate: decorateItems },
    quotations: {
      afterSave(row, { db }) {
        if (+row.selected) db.prepare('UPDATE quotations SET selected = 0 WHERE order_item_id = ? AND id <> ? AND selected = 1').run(row.order_item_id, row.id);
      },
    },
    purchase_orders: {
      // Blank fields default from the quotation.
      beforeSave(data, { db, old }) {
        const m = { ...old, ...data };
        if (!m.quotation_id) return;
        const q = db.prepare('SELECT * FROM quotations WHERE id = ?').get(m.quotation_id);
        if (!q) throw err(400, 'Quotation not found');
        // Unit price net of the quote's total discount; freight / other charges stay on the quote's landed cost.
        const src = { ...q, price: +q.qty ? round2((q.qty * q.price - (+q.discount || 0)) / q.qty) : q.price };
        for (const k of ['order_id', 'order_item_id', 'vendor_id', 'qty', 'price', 'gst_pct', 'payment_terms']) if (m[k] == null && src[k] != null) data[k] = src[k];
      },
    },
    purchase_invoices: {
      // Blank fields default from the purchase order: value = qty × PO price, GST from the PO's GST %.
      beforeSave(data, { db, old }) {
        const m = { ...old, ...data };
        if (!m.purchase_order_id) return;
        const p = db.prepare('SELECT * FROM purchase_orders WHERE id = ?').get(m.purchase_order_id);
        if (!p) throw err(400, 'Purchase order not found');
        for (const k of ['order_id', 'vendor_id', 'order_item_id', 'qty']) if (m[k] == null && p[k] != null) m[k] = data[k] = p[k];
        if (m.value == null && m.qty != null) m.value = data.value = round2(m.qty * p.price);
        if (m.gst_amount == null && m.value != null) data.gst_amount = round2((m.value * (+p.gst_pct || 0)) / 100);
      },
    },
  },

  // Orders still waiting on purchase with delivery due within 7 days (or already past).
  alerts({ db }) {
    return db.prepare(`SELECT o.id, o.code, o.project_name, o.delivery_date, COUNT(*) n FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE i.requires_purchase = 1 AND ${OPEN} AND o.delivery_date <= date('now', 'localtime', '+7 days') AND i.qty > ${BOUGHT}
      GROUP BY o.id`).all().map(o => {
      const d = daysUntil(o.delivery_date);
      return {
        level: 'warn', date: o.delivery_date, href: `#/purchase/${o.id}`,
        title: `Purchase pending · ${o.code}${o.project_name ? ` · ${o.project_name}` : ''}`,
        detail: `${o.n} line${o.n > 1 ? 's' : ''} still to buy · delivery ${d < 0 ? `was due ${fmtDate(o.delivery_date)}` : d === 0 ? 'today' : `in ${d} day${d > 1 ? 's' : ''}`}`,
      };
    });
  },
};
