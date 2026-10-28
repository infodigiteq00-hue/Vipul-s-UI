// Modules 1 / 10 / 11 — customer PO money roll-up, GRN defaults, and the automatic PO status engine.
import { round2 } from '../../shared/format.js';

const ph = a => a.map(() => '?').join(',');
const sumBy = (db, sql, ids) => new Map(db.prepare(sql.replace('$IDS', ph(ids))).all(...ids).map(r => [r.order_id, r.s ?? 0]));
const NEAR = 0.5; // ₹ tolerance for "fully billed / paid"

/**
 * PO status, walked stage by stage; the first stage not yet finished decides (Module 1 list, Module 10/11 rules):
 *  1. Cancelled.
 *  2. Purchase — only when lines need purchase. None bought → PO Received (Purchase Planning once quotes exist),
 *     some → Purchase Partially Completed.
 *  3. Billing — target = PO value (Supply Only) or the material line value (installation projects bill installation later).
 *     Nothing billed → Purchase Completed / PO Received; under target → Billing Partially Completed.
 *  4. Dispatch — invoices that ship (dispatch_status ≠ Not Applicable). None out → Billing Completed, some → Dispatch
 *     Partially Completed, all out but not all delivered → Dispatch Completed.
 *  5. GRN — when required and something shipped, hold at Delivery Completed until GRN Completed.
 *  6. Installation (Supply + Installation / Installation Only; Supply Only skips 6–7): no sign-off → Installation In
 *     Progress (plan or daily reports exist) or Installation Pending; signed/overridden, handover not started → Installation Completed.
 *  7. Handover — until Handover Completed → Handover Pending.
 *  8. Payment — not fully billed yet → Handover Completed (install) / Delivery Completed; every invoice paid → Order Completed, else Payment Pending.
 */
export function computeStatus(f) {
  if (+f.cancelled) return 'Cancelled';
  const install = f.project_type !== 'Supply Only' && (f.project_type === 'Supply + Installation' || f.project_type === 'Installation Only' || !!+f.installation_required);
  const po = +f.po_value || 0, billed = +f.billed || 0;
  if (f.lines > 0) {
    if (f.lines_bought === 0 && !f.any_bought) return f.quotes ? 'Purchase Planning' : 'PO Received';
    if (f.lines_bought < f.lines) return 'Purchase Partially Completed';
  }
  const target = install ? +f.material_value || 0 : po;
  if (target > 0) {
    if (!billed) return f.lines > 0 ? 'Purchase Completed' : 'PO Received';
    if (billed < target - NEAR) return 'Billing Partially Completed';
  }
  if (f.ship > 0) {
    if (!f.dispatched) return 'Billing Completed';
    if (f.dispatched < f.ship) return 'Dispatch Partially Completed';
    if (f.delivered < f.ship) return 'Dispatch Completed';
    if (+f.grn_required && f.grn_status !== 'GRN Completed') return 'Delivery Completed';
  }
  const fullyBilled = f.invoices > 0 && billed >= po - NEAR;
  if (install) {
    if (!f.signed) return f.install_started ? 'Installation In Progress' : 'Installation Pending';
    if (!f.handover_status || f.handover_status === 'Not Applicable') return 'Installation Completed';
    if (f.handover_status !== 'Handover Completed') return 'Handover Pending';
    if (!fullyBilled) return 'Handover Completed';
  } else if (!fullyBilled) return f.ship > 0 ? 'Delivery Completed' : 'PO Received';
  return f.unpaid ? 'Payment Pending' : 'Order Completed';
}

/** Everything computeStatus needs for one order. */
function facts(db, id) {
  const o = db.prepare('SELECT cancelled, project_type, installation_required, grn_required, grn_status, handover_status, po_value FROM orders WHERE id = ?').get(id);
  if (!o) return null;
  const lines = db.prepare(`SELECT COUNT(*) lines, SUM(bought >= qty) lines_bought, SUM(bought > 0) any_bought, SUM(amount) material_value FROM (
      SELECT COALESCE(i.qty, 0) qty, COALESCE(i.amount, 0) amount,
        (SELECT COALESCE(SUM(p.qty), 0) FROM purchase_orders p WHERE p.order_item_id = i.id AND p.status IS NOT 'Cancelled') bought
      FROM order_items i WHERE i.order_id = ? AND COALESCE(i.requires_purchase, 1) = 1)`).get(id);
  const inv = db.prepare(`SELECT COUNT(*) invoices, COALESCE(SUM(amount), 0) billed,
      SUM(dispatch_status IS NOT 'Not Applicable') ship,
      SUM(dispatch_status IN ('Dispatched', 'In Transit', 'Delivered')) dispatched,
      SUM(dispatch_status = 'Delivered') delivered,
      SUM(COALESCE(total, amount, 0) - (SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.invoice_id = invoices.id) > ${NEAR}) unpaid
    FROM invoices WHERE order_id = ?`).get(id);
  const one = sql => db.prepare(sql).get(id).n;
  return {
    ...o, ...lines, ...inv,
    lines_bought: lines.lines_bought ?? 0, any_bought: lines.any_bought ?? 0, ship: inv.ship ?? 0, dispatched: inv.dispatched ?? 0, delivered: inv.delivered ?? 0, unpaid: inv.unpaid ?? 0,
    quotes: one('SELECT COUNT(*) n FROM quotations WHERE order_id = ?'),
    install_started: one('SELECT (SELECT COUNT(*) FROM plan_days WHERE order_id = ?1) + (SELECT COUNT(*) FROM daily_reports WHERE order_id = ?1) n'),
    signed: one('SELECT COUNT(*) n FROM installation_reports WHERE order_id = ? AND (signed = 1 OR override = 1)'),
  };
}

/** Direct SQL write (not ctx.save) so the engine never re-triggers itself. */
export function syncStatus(db, id) {
  const f = facts(db, id);
  if (!f) return null;
  const status = computeStatus(f);
  db.prepare('UPDATE orders SET status = ? WHERE id = ? AND status IS NOT ?').run(status, id, status);
  return status;
}

export default {
  id: 'sales',

  hooks: {
    orders: {
      beforeSave(data, ctx) {
        const m = { ...ctx.old, ...data };
        if (!+m.grn_required) { if (m.grn_status !== 'Not Required') data.grn_status = 'Not Required'; }
        else if (!m.grn_status || m.grn_status === 'Not Required') data.grn_status = 'GRN Pending';
      },
      // Module 2: pending billing = PO value − Σ invoice amounts (ex-GST). Outstanding = Σ invoice totals − received.
      decorate(rows, { db }) {
        if (!rows.length) return;
        const ids = rows.map(r => r.id);
        const billed = sumBy(db, 'SELECT order_id, SUM(amount) s FROM invoices WHERE order_id IN ($IDS) GROUP BY order_id', ids);
        const totals = sumBy(db, 'SELECT order_id, SUM(COALESCE(total, amount)) s FROM invoices WHERE order_id IN ($IDS) GROUP BY order_id', ids);
        const received = sumBy(db, 'SELECT i.order_id, SUM(p.amount) s FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.order_id IN ($IDS) GROUP BY i.order_id', ids);
        for (const r of rows) {
          r.billed = round2(billed.get(r.id) ?? 0);
          r.pending_billing = round2((r.po_value || 0) - r.billed);
          r.received = round2(received.get(r.id) ?? 0);
          r.outstanding = round2((totals.get(r.id) ?? 0) - r.received);
        }
      },
    },
  },

  onOrderChange(orderId, { db }) { syncStatus(db, orderId); },

  // Catch up statuses for data written before the engine existed (or by direct SQL).
  init({ db }) {
    for (const { id } of db.prepare('SELECT id FROM orders').all()) syncStatus(db, id);
  },
};
