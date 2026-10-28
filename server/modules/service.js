// Modules 19–23: service contracts (warranty / AMC), auto PM schedule, tickets, service history, warranty alerts.
import { err } from '../http.js';
import { addDays, addMonths, daysUntil, fmtDate, today } from '../../shared/format.js';

export const STAGES = ['Internal alert', 'Sales/Accounts alert', 'Renewal follow-up', 'High priority renewal'];
const RENEWAL_ROLES = ['sales', 'accounts', 'service'];
const PERIOD_KEYS = ['pm_per_year', 'warranty_start', 'warranty_months', 'amc_start', 'amc_months'];

/** Module 20: visits evenly spaced inside each contract year, first one interval after start. 3y × 4 → Year 1..3 · Visit 1..4. */
export function pmSchedule({ start, months, perYear }) {
  const out = [];
  if (!start || !(months > 0) || !(perYear > 0)) return out;
  for (let y = 1; (y - 1) * 12 < months; y++) {
    const yearEnd = addDays(addMonths(start, Math.min(y * 12, months)), -1);
    for (let v = 1; v <= perYear; v++) {
      const m = (y - 1) * 12 + (v * 12) / perYear;
      if (m > months) break;
      const d = addDays(addMonths(start, Math.floor(m)), Math.round((m % 1) * 30.44));
      out.push({ year_no: y, visit_no: v, scheduled_date: d < yearEnd ? d : yearEnd });
    }
  }
  return out;
}

/** Module 23: alert stage for days left. thresholds = setting 'warranty_alert_days' (any order; the smallest is always high priority). */
export function warrantyStage(days, thresholds = [180, 90, 60, 30]) {
  if (days == null) return null;
  if (days < 0) return 'Expired';
  const t = thresholds.map(Number).sort((a, b) => b - a);
  const i = t.findLastIndex(x => days <= x);
  return i < 0 ? null : STAGES[Math.max(0, i + STAGES.length - t.length)];
}

/** Module 22: completed PM visits + attended tickets for a project and/or customer, oldest first. */
export function serviceHistory(db, { order_id, customer_id } = {}) {
  const w = ['1'], p = [];
  if (order_id) { w.push('x.order_id = ?'); p.push(+order_id); }
  if (customer_id) { w.push('x.customer_id = ?'); p.push(+customer_id); }
  const where = w.join(' AND ');
  const pm = db.prepare(`SELECT x.code, x.contract_id, x.done_date AS date, x.year_no, x.visit_no, x.report, x.status, u.name AS engineer
    FROM pm_visits x LEFT JOIN users u ON u.id = x.engineer_id WHERE x.done_date IS NOT NULL AND ${where}`).all(...p)
    .map(r => ({ date: r.date, type: 'Preventive Maintenance', engineer: r.engineer, activity: r.report || `Year ${r.year_no ?? '—'} · PM Visit ${r.visit_no ?? ''}`, status: r.status, ref: r.code, href: `#/service/${r.contract_id}` }));
  const tk = db.prepare(`SELECT x.id, x.code, COALESCE(x.visit_date, x.closure_date) AS date, x.issue, x.status, u.name AS engineer
    FROM tickets x LEFT JOIN users u ON u.id = x.engineer_id WHERE COALESCE(x.visit_date, x.closure_date) IS NOT NULL AND ${where}`).all(...p)
    .map(r => ({ date: r.date, type: 'Troubleshooting', engineer: r.engineer, activity: r.issue, status: r.status, ref: r.code, href: `#/tickets?id=${r.id}` }));
  const rows = [...pm, ...tk].sort((a, b) => a.date.localeCompare(b.date) || a.ref.localeCompare(b.ref));
  return { rows, totals: { visits: rows.length, pm: pm.length, troubleshooting: tk.length, engineers: [...new Set(rows.map(r => r.engineer).filter(Boolean))] } };
}

/** Every warranty item: serialised stock + contract warranty / AMC ends, with days left and alert stage. */
function warrantyItems(db, thresholds) {
  const stock = db.prepare(`SELECT s.id, s.code, s.item, s.serial_number AS serial, s.warranty_start AS start, s.warranty_end AS end, s.order_id,
      o.project_name AS project, o.customer_id, c.name AS customer
    FROM stock s LEFT JOIN orders o ON o.id = s.order_id LEFT JOIN customers c ON c.id = o.customer_id WHERE s.warranty_end IS NOT NULL`).all()
    .map(r => ({ ...r, kind: 'Product', href: r.order_id ? `#/project/${r.order_id}` : '#/warranty' }));
  const contracts = db.prepare(`SELECT sc.id, sc.code, sc.warranty_start, sc.warranty_end, sc.amc_start, sc.amc_end, sc.order_id, sc.customer_id,
      o.project_name AS project, c.name AS customer
    FROM service_contracts sc LEFT JOIN orders o ON o.id = sc.order_id LEFT JOIN customers c ON c.id = sc.customer_id
    WHERE COALESCE(sc.status, 'Active') NOT IN ('Cancelled', 'Renewed')`).all()
    .flatMap(r => [['Warranty', r.warranty_start, r.warranty_end], ['AMC', r.amc_start, r.amc_end]].filter(x => x[2]).map(([kind, start, end]) => ({
      id: r.id, code: r.code, kind, item: kind === 'AMC' ? 'AMC / Support' : 'Project warranty', serial: null, start, end,
      order_id: r.order_id, customer_id: r.customer_id, customer: r.customer, project: r.project, href: `#/service/${r.id}`,
    })));
  return [...stock, ...contracts]
    .map(r => { const days_left = daysUntil(r.end); return { ...r, days_left, stage: warrantyStage(days_left, thresholds) }; })
    .sort((a, b) => a.end.localeCompare(b.end));
}

/** Contract from an order: customer, site, installation date (IR completion → actual completion → delivery), periods. */
function orderDefaults(db, orderId) {
  const o = db.prepare(`SELECT o.customer_id, o.project_location, o.warranty_months, o.amc_months,
      COALESCE((SELECT MAX(completion_date) FROM installation_reports WHERE order_id = o.id), o.actual_completion,
        (SELECT MAX(delivery_date) FROM dispatches WHERE order_id = o.id)) AS installed
    FROM orders o WHERE o.id = ?`).get(orderId);
  if (!o) throw err(400, 'Project not found');
  return { customer_id: o.customer_id, site: o.project_location, installation_date: o.installed, warranty_months: o.warranty_months, amc_months: o.amc_months };
}

export default {
  id: 'service',
  routes: {
    // Module 19: "the system should create a service record linked to Project ABC". Idempotent per order.
    'POST /api/service/contracts/from-order/:orderId': ctx => {
      const id = +ctx.params.orderId;
      const have = ctx.db.prepare('SELECT id FROM service_contracts WHERE order_id = ? ORDER BY id DESC').get(id);
      if (have) return ctx.get('service_contracts', have.id);
      return ctx.save('service_contracts', { ...ctx.body, order_id: id }); // beforeSave fills the rest from the order
    },
    'GET /api/service/history': ctx => serviceHistory(ctx.db, ctx.query),
    'GET /api/service/warranty': ctx => {
      const thresholds = ctx.setting('warranty_alert_days');
      const rows = warrantyItems(ctx.db, thresholds);
      const within = ctx.query.within ? +ctx.query.within : null;
      return { rows: within == null ? rows : rows.filter(r => r.days_left <= within), thresholds };
    },
  },
  hooks: {
    service_contracts: {
      // Unfinished PM visits go with the contract; completed visits are service history and block deletion.
      beforeDelete(row, ctx) {
        const { n } = ctx.db.prepare("SELECT COUNT(*) n FROM pm_visits WHERE contract_id = ? AND status = 'Completed'").get(row.id);
        if (n) throw err(409, `Can’t delete: ${n} completed PM visit${n > 1 ? 's' : ''} recorded — set status Cancelled instead`);
        ctx.db.prepare('DELETE FROM pm_visits WHERE contract_id = ?').run(row.id);
      },
      beforeSave(d, ctx) {
        const m = { ...ctx.old, ...d };
        const set = (k, v) => { d[k] = m[k] = v; };
        if (m.order_id && (!ctx.old || m.order_id !== ctx.old.order_id)) {
          for (const [k, v] of Object.entries(orderDefaults(ctx.db, m.order_id))) if (m[k] == null && v != null) set(k, v);
        }
        if (!ctx.old && m.pm_per_year == null) set('pm_per_year', ctx.setting('pm_visits_per_year'));
        // Derived dates: filled when empty, recomputed when their inputs change (unless the user edited them too).
        const changed = k => !!ctx.old && m[k] != ctx.old[k];
        const derive = (k, deps, v) => { if (v != null && (m[k] == null || (deps.some(changed) && !changed(k)))) set(k, v); };
        derive('warranty_start', ['installation_date'], m.installation_date);
        derive('warranty_end', ['warranty_start', 'warranty_months'], m.warranty_start && m.warranty_months ? addDays(addMonths(m.warranty_start, m.warranty_months), -1) : null);
        derive('amc_start', ['warranty_end', 'amc_months'], m.amc_months ? (m.warranty_end ? addDays(m.warranty_end, 1) : m.installation_date) : null);
        derive('amc_end', ['amc_start', 'amc_months'], m.amc_start && m.amc_months ? addDays(addMonths(m.amc_start, m.amc_months), -1) : null);
      },
      afterSave(row, ctx) {
        const { db } = ctx;
        if (row.status === 'Cancelled') db.prepare("UPDATE pm_visits SET status = 'Cancelled' WHERE contract_id = ? AND status = 'Scheduled'").run(row.id);
        db.prepare('UPDATE pm_visits SET customer_id = ?, order_id = ? WHERE contract_id = ?').run(row.customer_id, row.order_id, row.id);
        const visits = db.prepare('SELECT id, status FROM pm_visits WHERE contract_id = ?').all(row.id);
        const periodsChanged = ctx.old && PERIOD_KEYS.some(k => row[k] != ctx.old[k]);
        if (visits.length && !(periodsChanged && !visits.some(v => v.status === 'Completed'))) return;
        if (visits.length) {
          const ids = visits.map(v => v.id), qs = ids.map(() => '?').join(',');
          db.prepare(`DELETE FROM documents WHERE entity = 'pm_visits' AND record_id IN (${qs})`).run(...ids);
          db.prepare(`DELETE FROM pm_visits WHERE id IN (${qs})`).run(...ids);
        }
        // Coverage for PM = warranty + AMC span.
        const months = (row.warranty_start ? +row.warranty_months || 0 : 0) + (+row.amc_months || 0);
        const ins = db.prepare("INSERT INTO pm_visits (contract_id, customer_id, order_id, year_no, visit_no, scheduled_date, status, created_by) VALUES (?, ?, ?, ?, ?, ?, 'Scheduled', ?)");
        for (const v of pmSchedule({ start: row.warranty_start || row.amc_start, months, perYear: +row.pm_per_year })) {
          ins.run(row.id, row.customer_id, row.order_id, v.year_no, v.visit_no, v.scheduled_date, ctx.user?.id ?? null);
        }
        db.prepare("UPDATE pm_visits SET code = 'PM-' || printf('%04d', id) WHERE code IS NULL").run();
      },
      decorate(rows) {
        for (const r of rows) { r.warranty_days_left = daysUntil(r.warranty_end); r.amc_days_left = daysUntil(r.amc_end); }
      },
    },
    pm_visits: {
      beforeSave(d, ctx) {
        const m = { ...ctx.old, ...d };
        if (m.done_date) d.status = 'Completed';
        else if (m.status === 'Completed') d.status = 'Scheduled';
        if (m.contract_id && (!ctx.old || m.contract_id !== ctx.old.contract_id)) {
          const c = ctx.db.prepare('SELECT customer_id, order_id FROM service_contracts WHERE id = ?').get(m.contract_id);
          if (c) Object.assign(d, c);
        }
      },
    },
    tickets: {
      beforeSave(d, ctx) {
        const m = { ...ctx.old, ...d };
        const fill = (k, v) => { if (m[k] == null && v != null) d[k] = m[k] = v; };
        if (m.contract_id) {
          const c = ctx.db.prepare('SELECT customer_id, order_id, site FROM service_contracts WHERE id = ?').get(m.contract_id);
          if (c) for (const k of ['customer_id', 'order_id', 'site']) fill(k, c[k]);
        }
        if (m.order_id) {
          const o = ctx.db.prepare('SELECT customer_id, project_location FROM orders WHERE id = ?').get(m.order_id);
          fill('customer_id', o?.customer_id); fill('site', o?.project_location);
          fill('contract_id', ctx.db.prepare('SELECT id FROM service_contracts WHERE order_id = ? ORDER BY id DESC').get(m.order_id)?.id);
        }
        fill('complaint_date', today());
        if (m.closure_date) d.status = 'Closed';
        else if (+m.resolved) d.status = 'Resolved';
        else if (m.engineer_id && (m.status ?? 'Open') === 'Open') d.status = 'Assigned';
      },
    },
  },
  alerts(ctx) {
    const { db } = ctx, t = today(), out = [];
    for (const v of db.prepare(`SELECT v.scheduled_date, v.year_no, v.visit_no, v.code, c.name AS customer, o.project_name AS project
        FROM pm_visits v LEFT JOIN customers c ON c.id = v.customer_id LEFT JOIN orders o ON o.id = v.order_id
        WHERE v.status = 'Scheduled' AND v.scheduled_date <= ?`).all(addDays(t, 7))) {
      out.push({
        level: 'warn', title: `${v.scheduled_date < t ? 'PM visit overdue' : 'PM visit due'} · ${v.customer ?? v.code}`,
        detail: [v.project, `Year ${v.year_no ?? '—'} · PM Visit ${v.visit_no ?? ''}`, fmtDate(v.scheduled_date)].filter(Boolean).join(' · '),
        href: '#/pm', date: v.scheduled_date,
      });
    }
    for (const k of db.prepare(`SELECT k.id, k.code, k.issue, k.priority, k.complaint_date, c.name AS customer
        FROM tickets k LEFT JOIN customers c ON c.id = k.customer_id
        WHERE k.priority IN ('Critical', 'High') AND COALESCE(k.status, 'Open') NOT IN ('Resolved', 'Closed')`).all()) {
      out.push({ level: k.priority === 'Critical' ? 'critical' : 'warn', title: `${k.priority} ticket ${k.code} · ${k.customer ?? ''}`, detail: k.issue, href: `#/tickets?id=${k.id}`, date: k.complaint_date });
    }
    // Warranty / AMC stages. Products only alert for projects without a service contract (the contract covers them); grouped per project + end date.
    const items = warrantyItems(db, ctx.setting('warranty_alert_days'));
    const contracted = new Set(items.filter(r => r.kind !== 'Product').map(r => r.order_id));
    const groups = new Map();
    for (const r of items) {
      if (!r.stage || r.stage === 'Expired' || (r.kind === 'Product' && (!r.order_id || contracted.has(r.order_id)))) continue;
      const key = r.kind === 'Product' ? `p${r.order_id}|${r.end}` : `${r.kind}${r.id}`;
      if (groups.has(key)) groups.get(key).items.add(r.item); else groups.set(key, { ...r, items: new Set([r.item]) });
    }
    for (const g of groups.values()) {
      const i = STAGES.indexOf(g.stage);
      out.push({
        level: i === 3 ? 'critical' : i === 2 ? 'warn' : 'info',
        ...(i > 0 ? { roles: i === 1 ? ['sales', 'accounts'] : RENEWAL_ROLES } : {}),
        title: `${g.kind === 'AMC' ? 'AMC' : 'Warranty'} ends in ${g.days_left} days · ${g.customer ?? '—'}`,
        detail: [g.stage, g.project, g.kind === 'Product' ? [...g.items].join(', ') : null, fmtDate(g.end)].filter(Boolean).join(' · '),
        href: g.href, date: g.end,
      });
    }
    return out;
  },
};
