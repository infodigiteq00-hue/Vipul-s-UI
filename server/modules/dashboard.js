// Module 26 — management dashboards. Read-only, batched SQL over every module's tables.
import { can } from '../../shared/roles.js';
import { ORDER_STATUS } from '../../shared/entities/sales.js';
import { RENEWAL_STATUS } from '../../shared/entities/renewals.js';
import { today, addDays, addMonths, round2 } from '../../shared/format.js';
import * as margins from './margins.js';

const LIVE = "COALESCE(o.cancelled, 0) = 0 AND COALESCE(o.status, '') <> 'Cancelled'";
const DONE = `(o.actual_completion IS NOT NULL OR o.status IN (${ORDER_STATUS.slice(ORDER_STATUS.indexOf('Installation Completed'), -1).map(s => `'${s}'`).join(',')}))`;
const DELAYED = '((o.planned_completion < $today AND o.actual_completion IS NULL) OR o.actual_completion > o.planned_completion)';
const ODATE = 'COALESCE(o.po_received_date, o.po_date, date(o.created_at))';
const CLOSED = "COALESCE(t.status, 'Open') IN ('Resolved', 'Closed')";
const OPEN_REN = "COALESCE(r.status, 'Not Started') NOT IN ('Won', 'Lost')";
const AMC_TYPES = "('AMC', 'Service Contract', 'Support Contract')";
// Invoices of live orders with balance, effective due date and the latest follow-up.
const INV = `WITH inv AS (SELECT i.*,
    i.total - COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id = i.id), 0) AS bal,
    COALESCE(i.due_date, date(i.invoice_date, '+' || COALESCE(o.credit_days, $credit) || ' days')) AS due,
    (SELECT f.expected_payment_date FROM followups f WHERE f.invoice_id = i.id ORDER BY f.followup_date DESC, f.id DESC LIMIT 1) AS expected,
    (SELECT f.next_followup_date FROM followups f WHERE f.invoice_id = i.id ORDER BY f.followup_date DESC, f.id DESC LIMIT 1) AS next_fu
  FROM invoices i JOIN orders o ON o.id = i.order_id WHERE ${LIVE})`;

const ISO = /^\d{4}-\d{2}-\d{2}$/;

function dashboard(ctx) {
  const { db, user } = ctx;
  const t = today(), m0 = t.slice(0, 8) + '01';
  const P = {
    today: t, from: ISO.test(ctx.query.from) ? ctx.query.from : '0000-01-01', to: ISO.test(ctx.query.to) ? ctx.query.to : '9999-12-31',
    d30: addDays(t, -30), n30: addDays(t, 30), n7: addDays(t, 7), n90: addDays(t, 90),
    m0, m1: addDays(addMonths(m0, 1), -1), m6: addMonths(m0, -5), credit: +ctx.setting('default_credit_days') || 30,
  };
  // node:sqlite rejects unused named params, so bind only the ones the SQL mentions.
  const bind = sql => Object.fromEntries([...new Set(sql.match(/\$\w+/g) ?? [])].map(k => [k.slice(1), P[k.slice(1)]]));
  const one = sql => ({ ...db.prepare(sql).get(bind(sql)) });
  const all = sql => db.prepare(sql).all(bind(sql)).map(r => ({ ...r }));
  const out = {};

  const ord = () => (ord.row ??= one(`WITH b AS (SELECT order_id, SUM(amount) billed FROM invoices GROUP BY order_id),
      dlv AS (SELECT order_id FROM dispatches GROUP BY order_id HAVING TOTAL(COALESCE(status, '') <> 'Delivered') = 0)
    SELECT TOTAL(${ODATE} BETWEEN $from AND $to) po_count, TOTAL(CASE WHEN ${ODATE} BETWEEN $from AND $to THEN o.po_value END) po_value,
      TOTAL(${ODATE} >= $d30) new_count, TOTAL(CASE WHEN ${ODATE} >= $d30 THEN o.po_value END) new_value,
      TOTAL(MAX(COALESCE(o.po_value, 0) - COALESCE(b.billed, 0), 0) > 0.5) pending_billing_count,
      TOTAL(MAX(COALESCE(o.po_value, 0) - COALESCE(b.billed, 0), 0)) pending_billing,
      TOTAL(d.order_id IS NOT NULL) delivered,
      TOTAL(d.order_id IS NOT NULL AND o.grn_required = 1 AND COALESCE(o.grn_status, '') <> 'GRN Completed') grn_pending,
      TOTAL(o.status = 'Installation Pending') installation_pending, TOTAL(o.status = 'Installation In Progress') installation_in_progress,
      TOTAL(${DELAYED}) delayed, TOTAL(${DONE}) completed,
      TOTAL(o.installation_required = 1 AND NOT ${DONE}) active,
      TOTAL(o.installation_required = 1 AND NOT ${DONE} AND o.planned_completion BETWEEN $today AND $n7) due_week
    FROM orders o LEFT JOIN b ON b.order_id = o.id LEFT JOIN dlv d ON d.order_id = o.id WHERE ${LIVE}`));

  if (can(user, 'sales')) {
    const o = ord();
    out.orders = {
      ...Object.fromEntries(['po_count', 'po_value', 'new_count', 'new_value', 'pending_billing_count', 'pending_billing', 'delivered', 'grn_pending',
        'installation_pending', 'installation_in_progress', 'delayed', 'completed'].map(k => [k, o[k]])),
      ...one(`SELECT TOTAL(CASE WHEN i.invoice_date BETWEEN $from AND $to THEN i.amount END) billed,
          TOTAL(COALESCE(i.dispatch_status, 'Dispatch Pending') NOT IN ('Delivered', 'Not Applicable')) pending_dispatch,
          TOTAL(CASE WHEN COALESCE(i.dispatch_status, 'Dispatch Pending') NOT IN ('Delivered', 'Not Applicable') THEN i.amount END) pending_dispatch_value
        FROM invoices i JOIN orders o ON o.id = i.order_id WHERE ${LIVE}`),
      by_status: all(`SELECT o.status, COUNT(*) n, TOTAL(o.po_value) value FROM orders o WHERE ${LIVE} GROUP BY o.status`)
        .sort((a, b) => ORDER_STATUS.indexOf(a.status) - ORDER_STATUS.indexOf(b.status)),
    };
  }

  if (can(user, 'purchase')) {
    const PO = `FROM purchase_orders p JOIN orders o ON o.id = p.order_id WHERE ${LIVE} AND COALESCE(p.status, '') <> 'Cancelled' AND COALESCE(p.po_date, date(p.created_at)) BETWEEN $from AND $to`;
    out.purchase = {
      ...one(`WITH li AS (SELECT i.qty, COALESCE(i.sell_price, 0) price,
          COALESCE((SELECT SUM(p.qty) FROM purchase_orders p WHERE p.order_item_id = i.id AND COALESCE(p.status, '') <> 'Cancelled'), 0) bought,
          COALESCE((SELECT SUM(s.qty) FROM stock s WHERE s.order_item_id = i.id), 0) got
        FROM order_items i JOIN orders o ON o.id = i.order_id WHERE ${LIVE} AND COALESCE(i.requires_purchase, 1) = 1)
        SELECT TOTAL(qty > bought) pending_lines, TOTAL(MAX(qty - bought, 0)) pending_qty, TOTAL(MAX(qty - bought, 0) * price) pending_value,
          TOTAL(got) received_qty, TOTAL(got >= qty) received_lines,
          TOTAL(MAX(bought - got, 0)) material_pending_qty, TOTAL(bought > got) material_pending_lines FROM li`),
      ...one(`SELECT TOTAL(p.qty * p.price) value, COUNT(DISTINCT p.vpo_number) vpo_count ${PO}`),
      ...one(`SELECT COUNT(*) compared_lines, TOTAL(saving) saving FROM (SELECT MAX(q.final_cost) - MAX(CASE WHEN q.selected = 1 THEN q.final_cost END) saving
        FROM quotations q JOIN orders o ON o.id = q.order_id WHERE ${LIVE} GROUP BY q.order_item_id HAVING COUNT(*) >= 2)`),
      vendors: all(`SELECT v.id, v.name, TOTAL(p.qty * p.price) value ${PO.replace('WHERE', 'JOIN vendors v ON v.id = p.vendor_id WHERE')} GROUP BY v.id ORDER BY value DESC LIMIT 8`),
      margin: margins.marginTotals?.(db) ?? null,
    };
  }

  if (can(user, 'projects')) {
    const o = ord();
    out.projects = {
      active: o.active, due_week: o.due_week, delayed: o.delayed, completed: o.completed,
      ...one('SELECT COUNT(*) reports_today, COUNT(DISTINCT engineer_id) engineers_today FROM daily_reports WHERE date = $today'),
      deployment: all(`SELECT u.id, u.name, COUNT(DISTINCT d.day) days FROM (
          SELECT engineer_id e, date day FROM plan_days WHERE date BETWEEN $m0 AND $m1 AND order_id IN (SELECT o.id FROM orders o WHERE ${LIVE})
          UNION SELECT engineer_id, visit_date FROM tickets WHERE visit_date BETWEEN $m0 AND $m1
          UNION SELECT engineer_id, COALESCE(done_date, scheduled_date) FROM pm_visits WHERE COALESCE(done_date, scheduled_date) BETWEEN $m0 AND $m1 AND COALESCE(status, '') <> 'Cancelled'
        ) d JOIN users u ON u.id = d.e GROUP BY u.id ORDER BY days DESC, u.name LIMIT 8`),
      progress: all(`SELECT o.id, o.code, o.project_name, o.planned_completion, ${DELAYED} AS delayed,
          ROUND(AVG(CASE WHEN p.status = 'Done' THEN 100 ELSE COALESCE(p.progress, 0) END)) pct
        FROM orders o JOIN plan_days p ON p.order_id = o.id WHERE ${LIVE} AND NOT ${DONE} GROUP BY o.id ORDER BY o.planned_completion LIMIT 8`),
    };
  }

  if (can(user, 'service')) {
    out.service = {
      ...one(`SELECT TOTAL(NOT ${CLOSED}) open, TOTAL(NOT ${CLOSED} AND t.priority IN ('High', 'Critical')) urgent, TOTAL(${CLOSED}) closed,
        TOTAL(t.visit_date BETWEEN $m0 AND $m1) ticket_visits FROM tickets t`),
      ...one(`SELECT TOTAL(status = 'Scheduled' AND scheduled_date <= $n30) pm_due, TOTAL(status = 'Scheduled' AND scheduled_date < $today) pm_overdue,
        TOTAL(status = 'Completed') pm_done, TOTAL(status = 'Completed' AND done_date BETWEEN $m0 AND $m1) pm_visits FROM pm_visits`),
      customers: all(`SELECT c.id, c.name, COUNT(*) total, TOTAL(x.kind = 't') tickets, TOTAL(x.open) open, TOTAL(x.kind = 'p') pm_done, MAX(x.d) last FROM (
          SELECT customer_id cid, 't' kind, NOT ${CLOSED} open, complaint_date d FROM tickets t
          UNION ALL SELECT customer_id, 'p', 0, done_date FROM pm_visits WHERE status = 'Completed'
        ) x JOIN customers c ON c.id = x.cid GROUP BY c.id ORDER BY total DESC, c.name LIMIT 8`),
    };
    out.service.visits = out.service.ticket_visits + out.service.pm_visits;
  }

  if (can(user, 'accounts')) {
    const months = Array.from({ length: 6 }, (_, i) => addMonths(P.m6, i).slice(0, 7));
    const billedBy = new Map(all(`SELECT substr(i.invoice_date, 1, 7) m, TOTAL(i.total) v FROM invoices i JOIN orders o ON o.id = i.order_id WHERE ${LIVE} AND i.invoice_date >= $m6 GROUP BY m`).map(r => [r.m, r.v]));
    const paidBy = new Map(all(`SELECT substr(p.payment_date, 1, 7) m, TOTAL(p.amount) v FROM payments p JOIN invoices i ON i.id = p.invoice_id JOIN orders o ON o.id = i.order_id WHERE ${LIVE} AND p.payment_date >= $m6 GROUP BY m`).map(r => [r.m, r.v]));
    // Per-month detail for the chart's hover / click list.
    const billedRows = Map.groupBy(all(`SELECT substr(i.invoice_date, 1, 7) m, i.id, i.order_id, i.invoice_number, i.invoice_date date, i.total amount, c.name customer
      FROM invoices i JOIN orders o ON o.id = i.order_id LEFT JOIN customers c ON c.id = o.customer_id WHERE ${LIVE} AND i.invoice_date >= $m6 ORDER BY i.invoice_date`), r => r.m);
    const paidRows = Map.groupBy(all(`SELECT substr(p.payment_date, 1, 7) m, p.id, i.id invoice_id, i.invoice_number, p.payment_date date, p.amount, p.mode, c.name customer
      FROM payments p JOIN invoices i ON i.id = p.invoice_id JOIN orders o ON o.id = i.order_id LEFT JOIN customers c ON c.id = o.customer_id WHERE ${LIVE} AND p.payment_date >= $m6 ORDER BY p.payment_date`), r => r.m);
    const o = ord();
    out.accounts = {
      ...one(`${INV} SELECT TOTAL(CASE WHEN invoice_date BETWEEN $from AND $to THEN total END) total_billing,
          TOTAL(CASE WHEN invoice_date BETWEEN $from AND $to THEN amount END) total_billing_ex,
          TOTAL(bal > 0.5) outstanding_count, TOTAL(CASE WHEN bal > 0.5 THEN bal END) outstanding,
          TOTAL(bal > 0.5 AND due < $today) overdue_count, TOTAL(CASE WHEN bal > 0.5 AND due < $today THEN bal END) overdue,
          TOTAL(bal > 0.5 AND next_fu <= $today) followups_due,
          TOTAL(bal > 0.5 AND expected BETWEEN $today AND $n30) expected_count, TOTAL(CASE WHEN bal > 0.5 AND expected BETWEEN $today AND $n30 THEN bal END) expected
        FROM inv`),
      pending_billing: o.pending_billing, pending_billing_count: o.pending_billing_count,
      monthly: months.map(m => ({ month: m, billed: round2(billedBy.get(m) ?? 0), collected: round2(paidBy.get(m) ?? 0), invoices: billedRows.get(m) ?? [], payments: paidRows.get(m) ?? [] })),
    };
  }

  if (can(user, 'renewals')) {
    const WIN = 'BETWEEN $today AND $n90';
    out.renewals = {
      ...one(`SELECT
          (SELECT COUNT(*) FROM service_contracts WHERE warranty_end ${WIN} AND COALESCE(status, 'Active') = 'Active') warranty_contracts,
          (SELECT COUNT(*) FROM stock WHERE warranty_end ${WIN}) warranty_items,
          (SELECT COUNT(*) FROM service_contracts WHERE amc_end ${WIN} AND COALESCE(status, 'Active') = 'Active')
            + (SELECT COUNT(*) FROM renewals r WHERE ${OPEN_REN} AND r.product_service IN ${AMC_TYPES} AND r.contract_id IS NULL AND r.expiry_date ${WIN}) amc,
          (SELECT COUNT(*) FROM renewals r WHERE ${OPEN_REN} AND r.product_service NOT IN ${AMC_TYPES} AND r.product_service <> 'Warranty Extension' AND r.expiry_date ${WIN}) subscriptions`),
      ...one(`SELECT TOTAL(${OPEN_REN} AND r.expiry_date <= $n90) opportunities, TOTAL(CASE WHEN ${OPEN_REN} AND r.expiry_date <= $n90 THEN r.value END) value,
          TOTAL(r.status = 'Won') renewed, TOTAL(CASE WHEN r.status = 'Won' THEN r.value END) renewed_value,
          TOTAL(r.status = 'Lost') lost, TOTAL(CASE WHEN r.status = 'Lost' THEN r.value END) lost_value FROM renewals r`),
      by_status: all("SELECT COALESCE(status, 'Not Started') status, COUNT(*) n, TOTAL(value) value FROM renewals GROUP BY 1")
        .sort((a, b) => RENEWAL_STATUS.indexOf(a.status) - RENEWAL_STATUS.indexOf(b.status)),
    };
    out.renewals.warranty = out.renewals.warranty_contracts + out.renewals.warranty_items;
  }
  return out;
}

export default {
  id: 'dashboard',
  routes: { 'GET /api/dashboard': dashboard },
};
