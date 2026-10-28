// Module 18 — payment follow-up. Owns the invoice payment status: computed live on every read,
// persisted to invoices.payment_status whenever a payment / follow-up / invoice changes (and once at boot).
import { err } from '../http.js';
import { tx } from '../db.js';
import { SETTINGS } from '../../shared/settings.js';
import { today as todayISO, daysBetween, round2, money } from '../../shared/format.js';

/**
 * Payment status of one invoice — first match wins:
 *   1. Fully Paid         paid ≥ total − ₹0.50 (rounding slack)
 *   2. Partially Paid     any money received (even past due — days pending still shows the lateness)
 *   3. Overdue            today is after the due date
 *   4. Payment Follow-up  a follow-up is logged and it isn't overdue yet
 *   5. Due Soon           due within `dueSoonDays` (setting 'due_soon_days')
 *   6. Not Due
 */
export function paymentStatus({ total, paid, due_date, has_followup }, today, dueSoonDays) {
  const p = +paid || 0, days = due_date ? daysBetween(today, due_date) : null;
  if (p >= (+total || 0) - 0.5) return 'Fully Paid';
  if (p > 0) return 'Partially Paid';
  if (days != null && days < 0) return 'Overdue';
  if (has_followup) return 'Payment Follow-up';
  if (days != null && days <= dueSoonDays) return 'Due Soon';
  return 'Not Due';
}

const setting = (ctx, key) => ctx.setting?.(key) ?? SETTINGS[key].default;

/** Rolling windows by the customer's latest promised date (a missed promise counts as this week). */
const bucket = (d, t) => (!d ? 'unknown' : daysBetween(t, d) <= 7 ? 'this_week' : daysBetween(t, d) <= 30 ? 'this_month' : 'later');

/**
 * One query for any set of invoices: paid, effective due date (blank = invoice date + PO credit days),
 * latest follow-up, latest promised payment date, live status. `tail` = 'WHERE … ORDER BY …'.
 */
function facts(ctx, tail = '', vals = []) {
  const rows = ctx.db.prepare(`SELECT i.id, i.code, i.invoice_number, i.invoice_date, i.order_id, i.payment_status AS stored, COALESCE(i.total, 0) AS total,
      COALESCE(i.due_date, date(i.invoice_date, '+' || COALESCE(o.credit_days, ?) || ' days')) AS due_date,
      o.project_name, o.po_number, o.customer_id, c.name AS customer,
      (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE invoice_id = i.id) AS paid,
      f.id AS followup_id, f.followup_date AS last_followup_date, f.person_contacted AS last_contact, f.customer_response AS last_response, f.next_followup_date,
      (SELECT expected_payment_date FROM followups WHERE invoice_id = i.id AND expected_payment_date IS NOT NULL ORDER BY followup_date DESC, id DESC LIMIT 1) AS expected_payment_date
    FROM invoices i
    LEFT JOIN orders o ON o.id = i.order_id
    LEFT JOIN customers c ON c.id = o.customer_id
    LEFT JOIN followups f ON f.id = (SELECT id FROM followups WHERE invoice_id = i.id ORDER BY followup_date DESC, id DESC LIMIT 1)
    ${tail}`).all(setting(ctx, 'default_credit_days'), ...vals);
  const t = todayISO(), soon = setting(ctx, 'due_soon_days');
  for (const r of rows) {
    r.paid = round2(r.paid);
    r.balance = round2(r.total - r.paid);
    r.payment_status = paymentStatus({ ...r, has_followup: r.followup_id != null }, t, soon);
    r.days_overdue = r.payment_status !== 'Fully Paid' && r.due_date && r.due_date < t ? daysBetween(r.due_date, t) : null;
    r.bucket = bucket(r.expected_payment_date, t);
  }
  return rows;
}
const byIds = (ctx, ids) => facts(ctx, `WHERE i.id IN (${ids.map(() => '?').join(',')})`, ids);

/** Writes the live status into invoices.payment_status so SQL-based reports see it. No ids = every invoice. */
function persist(ctx, ids) {
  const list = ids && [...new Set(ids.filter(Boolean))];
  if (list && !list.length) return;
  const upd = ctx.db.prepare('UPDATE invoices SET payment_status = ? WHERE id = ?');
  tx(ctx.db, () => { for (const r of list ? byIds(ctx, list) : facts(ctx)) if (r.stored !== r.payment_status) upd.run(r.payment_status, r.id); });
}
const sync = (row, ctx) => persist(ctx, [row.invoice_id, ctx.old?.invoice_id]);

/** Payments and follow-ups inherit order_id from their invoice. */
function linkInvoice(data, ctx) {
  const id = data.invoice_id ?? ctx.old?.invoice_id;
  if (id == null) return null; // required check reports it
  const inv = ctx.db.prepare('SELECT id, order_id, total FROM invoices WHERE id = ?').get(id);
  if (!inv) throw err(400, 'Invoice not found');
  data.order_id = inv.order_id;
  return inv;
}

const open = rows => rows.filter(r => r.payment_status !== 'Fully Paid');
const sum = rows => ({ count: rows.length, amount: round2(rows.reduce((a, r) => a + r.balance, 0)) });

export default {
  id: 'accounts',
  routes: {
    // Every invoice not fully paid (or exactly ?status=…), most overdue first. counts = per status, ignoring filters.
    'GET /api/accounts/followup': ctx => {
      const { status, q } = ctx.query;
      const all = facts(ctx, 'ORDER BY due_date, i.id');
      const counts = {};
      for (const r of all) counts[r.payment_status] = (counts[r.payment_status] ?? 0) + 1;
      const needle = q?.trim().toLowerCase();
      const rows = all.filter(r => (status ? r.payment_status === status : r.payment_status !== 'Fully Paid')
        && (!needle || [r.invoice_number, r.code, r.customer, r.project_name, r.po_number].some(v => v?.toLowerCase().includes(needle))));
      return { rows, counts };
    },

    'GET /api/accounts/invoice/:id': ctx => {
      const invoice = ctx.get('invoices', +ctx.params.id);
      const [f] = byIds(ctx, [invoice.id]);
      Object.assign(invoice, { due_date: invoice.due_date ?? f.due_date, expected_payment_date: f.expected_payment_date, next_followup_date: f.next_followup_date });
      const order = invoice.order_id ? ctx.get('orders', invoice.order_id) : null;
      return {
        invoice, order,
        customer: order?.customer_id ? ctx.get('customers', order.customer_id) : null,
        payments: ctx.list('payments', { invoice_id: invoice.id, sort: '-payment_date', limit: 2000 }).rows,
        followups: ctx.list('followups', { invoice_id: invoice.id, sort: '-followup_date', limit: 2000 }).rows,
      };
    },

    'GET /api/accounts/summary': ctx => {
      const t = todayISO(), all = facts(ctx), rows = open(all);
      const expected = { this_week: 0, this_month: 0, later: 0, unknown: 0 };
      for (const r of rows) expected[r.bucket] = round2(expected[r.bucket] + r.balance);
      return {
        total_billing: round2(all.reduce((a, r) => a + r.total, 0)),
        received: round2(all.reduce((a, r) => a + r.paid, 0)),
        outstanding: sum(rows),
        overdue: sum(rows.filter(r => r.days_overdue > 0)),
        due_this_week: sum(rows.filter(r => r.due_date >= t && daysBetween(t, r.due_date) <= 7)),
        expected,
        followups_due: {
          today: rows.filter(r => r.next_followup_date === t).length,
          overdue: rows.filter(r => r.next_followup_date && r.next_followup_date < t).length,
        },
      };
    },
  },

  hooks: {
    invoices: {
      decorate(rows, ctx) {
        if (!rows.length) return;
        const by = new Map(byIds(ctx, rows.map(r => r.id)).map(f => [f.id, f]));
        for (const r of rows) {
          const f = by.get(r.id);
          if (f) Object.assign(r, { paid: f.paid, balance: f.balance, days_overdue: f.days_overdue, payment_status: f.payment_status });
        }
      },
      afterSave: (row, ctx) => persist(ctx, [row.id]), // total / due date changed
    },
    payments: {
      beforeSave(data, ctx) {
        const inv = linkInvoice(data, ctx);
        const amount = data.amount ?? ctx.old?.amount;
        if (!inv || amount == null) return;
        if (amount <= 0) throw err(400, 'Amount must be more than zero');
        const { s } = ctx.db.prepare('SELECT COALESCE(SUM(amount), 0) s FROM payments WHERE invoice_id = ? AND id IS NOT ?').get(inv.id, ctx.old?.id ?? null);
        const balance = round2((inv.total || 0) - s);
        if (amount > balance + 0.5 && !ctx.input?.allow_overpayment) throw err(400, `Amount is more than the balance of ${money(balance, true)}`);
      },
      afterSave: sync,
      afterDelete: sync,
    },
    followups: { beforeSave: linkInvoice, afterSave: sync, afterDelete: sync },
  },

  alerts(ctx) {
    const t = todayISO();
    return open(facts(ctx)).flatMap(r => {
      const out = [], href = `#/accounts/invoice/${r.id}`, who = r.customer ?? r.project_name ?? '';
      if (r.days_overdue > 0) out.push({
        level: r.days_overdue > 30 ? 'critical' : 'warn', href, date: r.due_date,
        title: `${r.invoice_number} overdue by ${r.days_overdue} day${r.days_overdue === 1 ? '' : 's'}`,
        detail: `${who} · ${money(r.balance)} pending`,
      });
      if (r.next_followup_date && r.next_followup_date <= t) out.push({
        level: 'warn', href, date: r.next_followup_date,
        title: `Payment follow-up ${r.next_followup_date === t ? 'due today' : 'overdue'} · ${r.invoice_number}`,
        detail: `${who}${r.last_response ? ` · last: ${r.last_response}` : ''}`,
      });
      return out;
    });
  },

  // Statuses drift with the calendar (Not Due → Due Soon → Overdue); refresh the stored copy once per boot.
  init({ db, setting: s }) { persist({ db, setting: s }); },
};
