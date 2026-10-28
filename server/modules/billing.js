// Modules 2 / 8 / 9 — many customer invoices per PO, billing status, dispatch and proof of delivery.
import { err } from '../http.js';
import { money, round2, fmtDate, addDays, daysBetween, today } from '../../shared/format.js';

const OVER_BILLING = 0.005; // Material billing may exceed the PO value by 0.5% (rounding) without approval
const NO_DISPATCH = ['Installation', 'Service']; // these invoice types ship nothing → dispatch 'Not Applicable'

const billingStatus = (po, billed) => (!billed ? 'Billing Pending' : billed >= po ? 'Fully Billed' : 'Partially Billed');
const totals = (po, billed) => ({ po_value: po, billed: round2(billed), pending_billing: round2(po - billed), billing_status: billingStatus(po, billed) });
const ph = a => a.map(() => '?').join(',');

const hasPod = (db, id) => id != null && !!db.prepare("SELECT 1 FROM documents WHERE entity = 'dispatches' AND record_id = ? AND category = 'pod_document'").get(id);

/** invoice.dispatch_status = status of its latest dispatch; `fallback` when it has none (else unchanged). */
const syncInvoice = (db, id, fallback = null) => id && db.prepare(`UPDATE invoices SET dispatch_status =
  COALESCE((SELECT status FROM dispatches WHERE invoice_id = invoices.id ORDER BY id DESC LIMIT 1), ?, dispatch_status)
  WHERE id = ? AND dispatch_status IS NOT 'Not Applicable'`).run(fallback, id);

export default {
  id: 'billing',

  routes: {
    'GET /api/billing/order/:orderId': ctx => {
      const order = ctx.get('orders', +ctx.params.orderId);
      const invoices = ctx.list('invoices', { order_id: order.id, sort: 'invoice_date', limit: 2000 }).rows;
      const dispatches = ctx.list('dispatches', { order_id: order.id, sort: 'id', limit: 2000 }).rows;
      for (const i of invoices) i.dispatches = dispatches.filter(d => d.invoice_id === i.id);
      return { order, ...totals(order.po_value || 0, invoices.reduce((s, i) => s + (i.amount || 0), 0)), invoices, dispatches };
    },

    'GET /api/billing/summary': ctx => ({
      rows: ctx.db.prepare(`SELECT o.id, o.code, o.po_number, o.project_name, c.name AS customer, COALESCE(o.po_value, 0) AS po_value,
          COALESCE(i.billed, 0) AS billed, COALESCE(i.n, 0) AS invoices, COALESCE(i.waiting, 0) AS dispatch_pending
        FROM orders o LEFT JOIN customers c ON c.id = o.customer_id
        LEFT JOIN (SELECT order_id, SUM(amount) billed, COUNT(*) n, SUM(dispatch_status = 'Dispatch Pending') waiting FROM invoices GROUP BY order_id) i ON i.order_id = o.id
        WHERE COALESCE(o.cancelled, 0) = 0 AND COALESCE(o.status, '') NOT IN ('Order Completed', 'Cancelled')
        ORDER BY o.id DESC`).all().map(r => ({ ...r, ...totals(r.po_value, r.billed) })),
    }),

    // Module 9 — the explicit last step: POD Uploaded → Delivery Completed.
    'POST /api/billing/dispatches/:id/pod-complete': ctx => {
      const d = ctx.get('dispatches', +ctx.params.id);
      if (d.status !== 'Delivered') throw err(400, 'Mark the dispatch as Delivered first');
      if (!hasPod(ctx.db, d.id)) throw err(400, 'Upload the POD document first');
      return ctx.save('dispatches', { pod_status: 'Delivery Completed' }, { id: d.id, trusted: true });
    },
  },

  hooks: {
    orders: {
      // Module 2: PO value − total customer billing = pending billing (keeps values another module already set).
      decorate(rows, ctx) {
        if (!rows.length) return;
        const ids = rows.map(r => r.id);
        const billed = new Map(ctx.db.prepare(`SELECT order_id, SUM(amount) s FROM invoices WHERE order_id IN (${ph(ids)}) GROUP BY order_id`).all(...ids).map(r => [r.order_id, r.s]));
        for (const r of rows) {
          r.billed ??= round2(billed.get(r.id) ?? 0);
          r.pending_billing ??= round2((r.po_value || 0) - r.billed);
          r.billing_status ??= billingStatus(r.po_value || 0, r.billed);
        }
      },
    },

    invoices: {
      beforeSave(data, ctx) {
        const m = { ...ctx.old, ...data };
        if (!m.order_id) return; // "required" check follows
        const o = ctx.db.prepare('SELECT po_value, credit_days FROM orders WHERE id = ?').get(m.order_id);
        if (!o) throw err(400, 'Customer PO not found');
        if (!m.due_date && m.invoice_date) data.due_date = addDays(m.invoice_date, o.credit_days ?? ctx.setting('default_credit_days'));
        if (!ctx.old && NO_DISPATCH.includes(m.invoice_type) && (m.dispatch_status ?? 'Dispatch Pending') === 'Dispatch Pending') data.dispatch_status = 'Not Applicable';
        // Over-billing guard: only Material invoices are checked (installation / service are often billed beyond the
        // material PO), against the order's total billing of every type, and only when this save grows it.
        const grew = !ctx.old || m.order_id !== ctx.old.order_id || m.invoice_type !== ctx.old.invoice_type || m.amount > ctx.old.amount;
        if ((m.invoice_type ?? 'Material') !== 'Material' || +m.allow_over_billing || !grew) return;
        const { s } = ctx.db.prepare('SELECT COALESCE(SUM(amount), 0) s FROM invoices WHERE order_id = ? AND id IS NOT ?').get(m.order_id, ctx.old?.id ?? null);
        const total = s + (+m.amount || 0), po = o.po_value || 0;
        if (total > po * (1 + OVER_BILLING) + 0.005) throw err(400, `Total billing ${money(total)} would exceed the PO value ${money(po)} by ${money(total - po)}. Tick “Allow Over-billing” to save anyway.`);
      },
      afterSave(row, ctx) { syncInvoice(ctx.db, row.id); },
    },

    dispatches: {
      beforeSave(data, ctx) {
        const m = { ...ctx.old, ...data };
        if (m.invoice_id) {
          const inv = ctx.db.prepare('SELECT order_id FROM invoices WHERE id = ?').get(m.invoice_id);
          if (!inv) throw err(400, 'Invoice not found');
          data.order_id = inv.order_id;
        }
        if (m.delivery_date && m.status !== 'Delivered') m.status = data.status = 'Delivered';
        // Module 9: Delivered → POD Uploaded (POD document exists) → Delivery Completed (pod-complete route only).
        data.pod_status = m.status !== 'Delivered' ? 'Pending'
          : m.pod_status === 'Delivery Completed' ? m.pod_status
          : hasPod(ctx.db, ctx.old?.id) ? 'POD Uploaded' : 'Delivered';
      },
      afterSave(row, ctx) {
        syncInvoice(ctx.db, row.invoice_id);
        if (ctx.old && ctx.old.invoice_id !== row.invoice_id) syncInvoice(ctx.db, ctx.old.invoice_id, 'Dispatch Pending');
      },
      afterDelete(row, ctx) { syncInvoice(ctx.db, row.invoice_id, 'Dispatch Pending'); },
      // Uploads land after the record is saved, so a POD on file shows as 'POD Uploaded' straight away.
      decorate(rows, ctx) {
        const ids = rows.filter(r => r.pod_status === 'Delivered').map(r => r.id);
        if (!ids.length) return;
        const pod = new Set(ctx.db.prepare(`SELECT record_id FROM documents WHERE entity = 'dispatches' AND category = 'pod_document' AND record_id IN (${ph(ids)})`).all(...ids).map(d => d.record_id));
        for (const r of rows) if (pod.has(r.id)) r.pod_status = 'POD Uploaded';
      },
    },
  },

  alerts({ db }) {
    const now = today();
    const late = db.prepare(`SELECT i.invoice_number, i.invoice_date, i.order_id, o.project_name FROM invoices i JOIN orders o ON o.id = i.order_id
      WHERE i.dispatch_status IN ('Dispatch Pending', 'Ready for Dispatch') AND i.invoice_date < ? AND COALESCE(o.cancelled, 0) = 0`).all(addDays(now, -3))
      .map(r => ({ level: 'warn', title: `Invoice ${r.invoice_number} not dispatched`, detail: `${r.project_name} · invoiced ${fmtDate(r.invoice_date)}, ${daysBetween(r.invoice_date, now)} days ago`, href: `#/billing/${r.order_id}`, date: r.invoice_date }));
    const noPod = db.prepare(`SELECT d.code, d.order_id, d.delivery_date, o.project_name FROM dispatches d JOIN orders o ON o.id = d.order_id
      WHERE d.status = 'Delivered' AND d.pod_status IS NOT 'Delivery Completed'
        AND NOT EXISTS (SELECT 1 FROM documents WHERE entity = 'dispatches' AND record_id = d.id AND category = 'pod_document')`).all()
      .map(r => ({ level: 'info', title: `POD not uploaded for ${r.code}`, detail: `${r.project_name} · delivered ${fmtDate(r.delivery_date)}`, href: `#/billing/${r.order_id}`, date: r.delivery_date }));
    return [...late, ...noPod];
  },
};
