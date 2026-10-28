// Module 7 — material receiving: Purchased → Received → Stock, serials, warehouse, warranty.
import { err } from '../http.js';
import { tx } from '../db.js';
import { addMonths, addDays, daysUntil, today, round2 } from '../../shared/format.js';

const ins = ids => ids.map(() => '?').join(',');

/** PO lines with purchased (Σ VPO qty, not cancelled), received (Σ stock qty) and pending to receive. */
function lines(db, where, params = []) {
  const rows = db.prepare(`
    SELECT i.id, i.order_id, i.item, i.unit, i.qty AS required, i.serial_tracked,
      o.code AS order_code, o.po_number, o.project_name, c.name AS customer,
      COALESCE(p.n, 0) AS purchased, p.vendor, COALESCE(s.n, 0) AS received
    FROM order_items i
    JOIN orders o ON o.id = i.order_id
    LEFT JOIN customers c ON c.id = o.customer_id
    LEFT JOIN (SELECT order_item_id, SUM(qty) n, GROUP_CONCAT(DISTINCT v.name) vendor FROM purchase_orders po
      LEFT JOIN vendors v ON v.id = po.vendor_id WHERE po.status IS NOT 'Cancelled' GROUP BY order_item_id) p ON p.order_item_id = i.id
    LEFT JOIN (SELECT order_item_id, SUM(qty) n FROM stock GROUP BY order_item_id) s ON s.order_item_id = i.id
    WHERE i.requires_purchase IS NOT 0 AND ${where}
    ORDER BY o.id DESC, i.id`).all(...params);
  for (const r of rows) r.pending = Math.max(0, round2(r.purchased - r.received));
  return rows;
}

const receivedStatus = (got, qty) => (got <= 0 ? 'Not Received' : !qty || got >= qty ? 'Received' : 'Partially Received');

/** Recomputes purchase invoice received_status and VPO status (FIFO over the line's VPOs) for the given stock rows. */
function syncPurchase(db, ...rows) {
  for (const id of new Set(rows.map(r => r?.purchase_invoice_id).filter(Boolean))) {
    const p = db.prepare('SELECT qty, (SELECT COALESCE(SUM(qty), 0) FROM stock WHERE purchase_invoice_id = ?) got FROM purchase_invoices WHERE id = ?').get(id, id);
    if (p) db.prepare('UPDATE purchase_invoices SET received_status = ? WHERE id = ?').run(receivedStatus(p.got, p.qty), id);
  }
  for (const id of new Set(rows.map(r => r?.order_item_id).filter(Boolean))) {
    let left = db.prepare('SELECT COALESCE(SUM(qty), 0) n FROM stock WHERE order_item_id = ?').get(id).n;
    for (const po of db.prepare("SELECT id, qty FROM purchase_orders WHERE order_item_id = ? AND status IS NOT 'Cancelled' ORDER BY id").all(id)) {
      const got = Math.min(left, po.qty ?? 0);
      left -= got;
      db.prepare('UPDATE purchase_orders SET status = ? WHERE id = ?').run(got <= 0 ? 'Issued' : got >= po.qty ? 'Received' : 'Partially Received', po.id);
    }
  }
}

export default {
  id: 'inventory',
  routes: {
    'GET /api/inventory/pending': ctx => ({
      rows: ctx.query.order_id
        ? lines(ctx.db, 'i.order_id = ?', [+ctx.query.order_id])
        : lines(ctx.db, "COALESCE(p.n, 0) > COALESCE(s.n, 0) AND o.status IS NOT 'Cancelled' AND o.cancelled IS NOT 1"),
    }),

    /** body: { order_item_id, purchase_invoice_id?, qty, serials?: [] | 'one per line', batch_number?, warehouse?, received_date?, warranty_start?, remarks?, force? } */
    'POST /api/inventory/receive': ctx => {
      const b = ctx.body;
      const [line] = lines(ctx.db, 'i.id = ?', [+b.order_item_id || 0]);
      if (!line) throw err(400, 'Choose a PO line to receive against');
      const serials = (Array.isArray(b.serials) ? b.serials : String(b.serials ?? '').split(/[\n,]+/)).map(s => String(s).trim()).filter(Boolean);
      const qty = serials.length || +b.qty;
      const perUnit = serials.length || line.serial_tracked;
      if (!(qty > 0)) throw err(400, 'Quantity must be more than 0');
      if (perUnit && !Number.isInteger(qty)) throw err(400, 'Serial-tracked material is received in whole units');
      if (new Set(serials).size < serials.length) throw err(400, 'Duplicate serial numbers in the list');
      if (!b.force) {
        if (qty > line.pending) throw err(400, `Only ${line.pending} pending to receive for ${line.item} (purchased ${line.purchased}, received ${line.received})`);
        const dup = serials.length && ctx.db.prepare(`SELECT serial_number s FROM stock WHERE serial_number IN (${ins(serials)})`).get(...serials);
        if (dup) throw err(409, `Serial ${dup.s} is already in stock`);
      }
      const base = {
        order_id: line.order_id, order_item_id: line.id, purchase_invoice_id: b.purchase_invoice_id || null, item: line.item,
        received_date: b.received_date || today(), batch_number: b.batch_number, warehouse: b.warehouse, warranty_start: b.warranty_start, remarks: b.remarks,
      };
      const rows = perUnit ? Array.from({ length: qty }, (_, i) => ({ ...base, qty: 1, serial_number: serials[i] ?? null })) : [{ ...base, qty }];
      return { rows: tx(ctx.db, () => rows.map(r => ctx.save('stock', r))) };
    },

    'GET /api/inventory/serial/:serial': ctx => {
      const hit = ctx.db.prepare('SELECT id FROM stock WHERE serial_number = ? COLLATE NOCASE ORDER BY id DESC').get(ctx.params.serial.trim());
      if (!hit) throw err(404, 'Serial number not found');
      const stock = ctx.get('stock', hit.id);
      const order = stock.order_id ? ctx.get('orders', stock.order_id) : null;
      return { stock, order, customer: order?.customer_id ? ctx.get('customers', order.customer_id) : null };
    },

    /** Counts per status + known warehouses, for the stock list filters. */
    'GET /api/inventory/summary': ctx => ({
      status: Object.fromEntries(ctx.db.prepare('SELECT status, COUNT(*) n FROM stock GROUP BY status').all().map(r => [r.status, r.n])),
      warehouses: ctx.db.prepare("SELECT DISTINCT warehouse w FROM stock WHERE warehouse IS NOT NULL AND warehouse <> '' ORDER BY 1").all().map(r => r.w),
    }),
  },

  hooks: {
    order_items: {
      decorate(rows, ctx) {
        const ids = rows.map(r => r.id);
        if (!ids.length) return;
        const got = new Map(ctx.db.prepare(`SELECT order_item_id k, SUM(qty) n FROM stock WHERE order_item_id IN (${ins(ids)}) GROUP BY order_item_id`).all(...ids).map(r => [r.k, r.n]));
        for (const r of rows) r.received_qty = got.get(r.id) ?? 0;
      },
    },
    stock: {
      beforeSave(data, ctx) {
        const m = { ...ctx.old, ...data };
        const pinv = m.purchase_invoice_id && ctx.db.prepare('SELECT order_id, order_item_id FROM purchase_invoices WHERE id = ?').get(m.purchase_invoice_id);
        if (!m.order_item_id && pinv?.order_item_id) m.order_item_id = data.order_item_id = pinv.order_item_id;
        const line = m.order_item_id && ctx.db.prepare('SELECT order_id, item FROM order_items WHERE id = ?').get(m.order_item_id);
        if (!m.item && line) data.item = line.item;
        if (!m.order_id && (line?.order_id || pinv?.order_id)) m.order_id = data.order_id = line?.order_id || pinv.order_id;
        if (m.warranty_start && !m.warranty_end && m.order_id) {
          const months = ctx.db.prepare('SELECT warranty_months n FROM orders WHERE id = ?').get(m.order_id)?.n;
          if (months) data.warranty_end = addDays(addMonths(m.warranty_start, months), -1);
        }
      },
      afterSave(row, ctx) { syncPurchase(ctx.db, row, ctx.old); },
      afterDelete(row, ctx) { syncPurchase(ctx.db, row); },
      decorate(rows, ctx) {
        const ids = [...new Set(rows.map(r => r.order_id).filter(Boolean))];
        const cust = new Map(ids.length ? ctx.db.prepare(`SELECT o.id, c.name FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id IN (${ins(ids)})`).all(...ids).map(r => [r.id, r.name]) : []);
        for (const r of rows) { r.warranty_days_left = daysUntil(r.warranty_end); r.customer = cust.get(r.order_id) ?? null; }
      },
    },
  },
};
