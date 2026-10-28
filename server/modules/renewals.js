// Modules 24 + 25 — recurring business: renewal records, sales follow-up, won → successor term (history kept via previous_id).
import { err } from '../http.js';
import { tx } from '../db.js';
import { today, addDays, addMonths, daysUntil, fmtDate } from '../../shared/format.js';
import { nextTerm } from '../../shared/entities/renewals.js';

const PRE_QUOTE = ['Not Started', 'Pending', 'Follow-up'];

/** Renewal for a service contract (AMC when it has an AMC end, else warranty extension). Returns the newest existing one if any. */
function fromContract(ctx, c, product_service) {
  const have = ctx.db.prepare('SELECT id FROM renewals WHERE contract_id = ? ORDER BY id DESC LIMIT 1').get(c.id);
  if (have) return ctx.get('renewals', have.id);
  const amc = !!c.amc_end, end = c.amc_end ?? c.warranty_end;
  if (!end) throw err(400, `${c.code} has no AMC or warranty end date`);
  const o = c.order_id ? ctx.db.prepare('SELECT salesperson_id FROM orders WHERE id = ?').get(c.order_id) : null;
  return ctx.save('renewals', {
    customer_id: c.customer_id, order_id: c.order_id, contract_id: c.id, salesperson_id: o?.salesperson_id,
    product_service: product_service || (amc ? 'AMC' : 'Warranty Extension'),
    start_date: (amc ? c.amc_start : c.warranty_start) ?? c.installation_date ?? addDays(addMonths(end, -12), 1),
    expiry_date: end,
  });
}

export default {
  id: 'renewals',
  routes: {
    // Every live service contract ending within a year that has no renewal yet. Idempotent.
    'POST /api/renewals/sync': ctx => tx(ctx.db, () => {
      const rows = ctx.db.prepare(`SELECT * FROM service_contracts c
        WHERE COALESCE(c.status, 'Active') NOT IN ('Cancelled', 'Renewed') AND COALESCE(c.amc_end, c.warranty_end) <= ?
          AND NOT EXISTS (SELECT 1 FROM renewals r WHERE r.contract_id = c.id)`).all(addDays(today(), 365));
      for (const c of rows) fromContract(ctx, c);
      return { created: rows.length };
    }),
    'POST /api/renewals/from-contract/:contractId': ctx => {
      const c = ctx.db.prepare('SELECT * FROM service_contracts WHERE id = ?').get(+ctx.params.contractId);
      if (!c) throw err(404, 'Service contract not found');
      return fromContract(ctx, c, ctx.body.product_service);
    },
    // Won: link the new PO and open the next term as a new opportunity; the old record stays as history.
    'POST /api/renewals/:id/won': ctx => tx(ctx.db, () => {
      const r = ctx.get('renewals', +ctx.params.id), b = ctx.body;
      if (r.status === 'Won') throw err(409, 'This renewal is already won');
      const term = nextTerm(r, b.start_date || undefined);
      const renewal = ctx.save('renewals', { status: 'Won', new_order_id: b.new_order_id || r.new_order_id }, { id: r.id });
      const next = ctx.save('renewals', {
        customer_id: r.customer_id, product_service: r.product_service, description: r.description, contract_id: r.contract_id,
        order_id: renewal.new_order_id ?? r.order_id, salesperson_id: r.salesperson_id, value: b.value ?? r.value,
        start_date: term.start_date, expiry_date: b.expiry_date || term.expiry_date, previous_id: r.id,
      });
      return { renewal, next };
    }),
    'POST /api/renewals/:id/lost': ctx => ctx.save('renewals', { status: 'Lost', lost_reason: ctx.body.lost_reason ?? null }, { id: +ctx.params.id }),
    'GET /api/renewals/:id/history': ctx => {
      const ids = ctx.db.prepare(`WITH RECURSIVE
        up(id, prev) AS (SELECT id, previous_id FROM renewals WHERE id = ?1 UNION SELECT r.id, r.previous_id FROM renewals r JOIN up ON r.id = up.prev),
        down(id) AS (SELECT id FROM renewals WHERE id = ?1 UNION SELECT r.id FROM renewals r JOIN down ON r.previous_id = down.id)
        SELECT id FROM up UNION SELECT id FROM down`).all(+ctx.params.id).map(r => r.id).join(',');
      if (!ids) throw err(404, 'Renewal not found');
      return {
        chain: ctx.list('renewals', { id: ids, sort: 'start_date', limit: 2000 }).rows,
        activities: ctx.list('renewal_activities', { renewal_id: ids, limit: 2000 }).rows,
      };
    },
  },
  hooks: {
    renewals: {
      beforeSave(data, ctx) {
        const m = { ...ctx.old, ...data };
        if (data.quotation_ref && !ctx.old?.quotation_ref && PRE_QUOTE.includes(m.status ?? 'Not Started')) data.status = 'Quoted';
        if (m.status === 'Lost' && !m.lost_reason) throw err(400, 'Lost reason is required');
      },
      decorate(rows) { for (const r of rows) r.days_remaining = daysUntil(r.expiry_date); },
    },
    renewal_activities: {
      beforeSave(data, ctx) { if (!ctx.old) { data.user_id = ctx.user?.id ?? null; data.date ??= today(); } },
      // A quotation moves the renewal to Quoted; any other contact moves an untouched renewal to Follow-up.
      afterSave(row, ctx) {
        const quote = row.type === 'Quotation', from = quote ? PRE_QUOTE : ['Not Started', 'Pending'];
        ctx.db.prepare(`UPDATE renewals SET status = ?, updated_at = datetime('now','localtime') WHERE id = ? AND status IN (${from.map(() => '?').join(',')})`)
          .run(quote ? 'Quoted' : 'Follow-up', row.renewal_id, ...from);
      },
    },
  },
  // Module 25: "Customer ABC’s Firewall Support expires in 60 days" → sales / accounts.
  alerts(ctx) {
    const t = [].concat(ctx.setting('renewal_alert_days') ?? []).map(Number).filter(Number.isFinite).sort((a, b) => b - a);
    if (!t.length) return [];
    const max = t[0], mid = t[1] ?? t[0], min = t.at(-1);
    return ctx.db.prepare(`SELECT r.id, r.code, r.product_service, r.description, r.expiry_date, r.status, c.name AS customer
      FROM renewals r LEFT JOIN customers c ON c.id = r.customer_id
      WHERE r.status NOT IN ('Won', 'Lost') AND r.expiry_date <= ?`).all(addDays(today(), max)).map(r => {
      const d = daysUntil(r.expiry_date), n = `${Math.abs(d)} day${Math.abs(d) === 1 ? '' : 's'}`;
      return {
        level: d <= min ? 'critical' : d <= mid ? 'warn' : 'info',
        title: `${r.customer}’s ${r.description || r.product_service} ${d < 0 ? `expired ${n} ago` : d === 0 ? 'expires today' : `expires in ${n}`}`,
        detail: `${r.code} · ${r.product_service} · ${r.status} · expiry ${fmtDate(r.expiry_date)}`,
        href: `#/renewals/${r.id}`,
        date: r.expiry_date,
      };
    });
  },
};
