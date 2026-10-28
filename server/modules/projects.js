// Module 12 project plan (Day 1 … Day N), 13 engineer daily reports, 14 planned vs actual completion.
import { err } from '../http.js';
import { tx } from '../db.js';
import { needsInstallation } from '../../shared/entities/sales.js';
import { variance } from '../../shared/entities/projects.js';
import { addDays, today } from '../../shared/format.js';

export { variance };

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const pmOnly = ctx => { if (ctx.user.role === 'engineer') throw err(403, 'Only the project manager can change the plan'); };
const ins = ids => `IN (${ids.map(() => '?').join(',')})`;

/** Map order_id → { progress, days, done, engineers[], last_report } — batched for many orders. */
function summaries(db, ids) {
  const out = new Map(ids.map(id => [id, { progress: 0, days: 0, done: 0, engineers: [], last_report: null }]));
  if (!ids.length) return out;
  for (const r of db.prepare(`SELECT order_id, COUNT(*) days, SUM(status = 'Done') done,
      AVG(CASE WHEN status = 'Done' THEN 100 ELSE MIN(COALESCE(progress, 0), 100) END) pct
      FROM plan_days WHERE order_id ${ins(ids)} GROUP BY order_id`).all(...ids)) {
    Object.assign(out.get(r.order_id), { days: r.days, done: r.done, progress: Math.round(r.pct) });
  }
  for (const r of db.prepare(`SELECT DISTINCT x.order_id, u.name FROM (
      SELECT order_id, engineer_id FROM plan_days WHERE order_id ${ins(ids)}
      UNION SELECT order_id, engineer_id FROM daily_reports WHERE order_id ${ins(ids)}) x
      JOIN users u ON u.id = x.engineer_id ORDER BY u.name`).all(...ids, ...ids)) out.get(r.order_id).engineers.push(r.name);
  for (const r of db.prepare(`SELECT order_id, MAX(date) last FROM daily_reports WHERE order_id ${ins(ids)} GROUP BY order_id`).all(...ids)) {
    out.get(r.order_id).last_report = r.last;
  }
  return out;
}

function detail(ctx, id) {
  const order = ctx.get('orders', id);
  const plan_days = ctx.list('plan_days', { order_id: id, sort: 'day_no', limit: 2000 }).rows;
  const photos = new Map(ctx.db.prepare(`SELECT record_id, COUNT(*) n FROM documents WHERE entity = 'plan_days' AND category = 'photos' AND order_id = ? GROUP BY record_id`)
    .all(id).map(r => [r.record_id, r.n]));
  for (const d of plan_days) d.photo_count = photos.get(d.id) ?? 0;
  const s = summaries(ctx.db, [id]).get(id);
  return {
    order, plan_days,
    daily_reports: ctx.list('daily_reports', { order_id: id, limit: 2000 }).rows,
    installation: needsInstallation(order),
    ...s, progress: order.actual_completion ? 100 : s.progress,
    variance: variance(order.planned_completion, order.actual_completion),
  };
}

export default {
  id: 'projects',
  routes: {
    'GET /api/projects': ctx => {
      const orders = ctx.db.prepare(`SELECT o.id, o.code, o.project_name, o.project_location, o.project_type, o.installation_required, o.status,
          o.planned_start, o.planned_days, o.planned_completion, o.actual_completion, o.delay_reason, c.name AS customer
        FROM orders o LEFT JOIN customers c ON c.id = o.customer_id
        WHERE COALESCE(o.cancelled, 0) = 0 AND o.status IS NOT 'Cancelled' ORDER BY o.planned_completion IS NULL, o.planned_completion, o.id DESC`)
        .all().filter(needsInstallation);
      const sum = summaries(ctx.db, orders.map(o => o.id));
      const now = today();
      return {
        rows: orders.map(o => {
          const s = sum.get(o.id);
          return { ...o, ...s, progress: o.actual_completion ? 100 : s.progress, variance: variance(o.planned_completion, o.actual_completion, now) };
        }),
      };
    },

    // Declared before /:orderId so it wins the match.
    'GET /api/projects/my-work': ctx => {
      const me = ctx.user.id, now = today();
      const days = ctx.db.prepare(`SELECT p.id, p.order_id, p.day_no, p.date, p.planned_work, p.actual_work, p.progress, p.status,
          o.code AS order_code, o.project_name, o.project_location
        FROM plan_days p JOIN orders o ON o.id = p.order_id
        WHERE p.engineer_id = ? AND o.actual_completion IS NULL AND COALESCE(o.cancelled, 0) = 0 AND (p.status != 'Done' OR p.date = ?)
        ORDER BY p.date IS NULL, p.date, p.day_no`).all(me, now);
      return {
        today: days.filter(d => d.date === now),
        overdue: days.filter(d => d.date && d.date < now),
        upcoming: days.filter(d => !d.date || d.date > now),
        reports: ctx.list('daily_reports', { engineer_id: me, limit: 20 }).rows,
        tickets: ctx.list('tickets', { engineer_id: me, status: 'Open,Assigned,In Progress', limit: 200 }).rows,
        pm_visits: ctx.list('pm_visits', { engineer_id: me, status: 'Scheduled,Missed', sort: 'scheduled_date', limit: 200 }).rows,
      };
    },

    'GET /api/projects/:orderId': ctx => detail(ctx, +ctx.params.orderId),

    'POST /api/projects/:orderId/plan': ctx => {
      pmOnly(ctx);
      const id = +ctx.params.orderId, order = ctx.get('orders', id);
      const { planned_start, engineer_id } = ctx.body, n = Number(ctx.body.planned_days);
      if (!needsInstallation(order)) throw err(400, 'This PO has no installation scope');
      if (!ISO.test(planned_start ?? '')) throw err(400, 'Planned start date is required');
      if (!Number.isInteger(n) || n < 1 || n > 365) throw err(400, 'Planned days must be a whole number from 1 to 365');
      tx(ctx.db, () => {
        ctx.save('orders', { planned_start, planned_days: n, planned_completion: addDays(planned_start, n - 1) }, { id, trusted: true });
        const have = new Map(ctx.db.prepare('SELECT id, day_no, date, engineer_id FROM plan_days WHERE order_id = ?').all(id).map(d => [d.day_no, d]));
        for (let i = 1; i <= n; i++) {
          const d = have.get(i), date = addDays(planned_start, i - 1);
          if (!d) ctx.save('plan_days', { order_id: id, day_no: i, date, engineer_id: engineer_id || null });
          else if (d.date !== date || (engineer_id && !d.engineer_id)) ctx.save('plan_days', { date, engineer_id: d.engineer_id ?? (engineer_id || null) }, { id: d.id });
        }
        // Shortened plan: drop only untouched days beyond N.
        for (const { id: dayId } of ctx.db.prepare(`SELECT id FROM plan_days p WHERE order_id = ? AND day_no > ? AND status = 'Planned'
            AND actual_work IS NULL AND remarks IS NULL AND COALESCE(progress, 0) = 0
            AND NOT EXISTS (SELECT 1 FROM daily_reports r WHERE r.plan_day_id = p.id)
            AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.entity = 'plan_days' AND d.record_id = p.id)`).all(id, n)) ctx.remove('plan_days', dayId);
      });
      return detail(ctx, id);
    },

    'PUT /api/projects/:orderId/completion': ctx => {
      pmOnly(ctx);
      const id = +ctx.params.orderId, order = ctx.get('orders', id);
      const { actual_completion, delay_reason, delay_remark } = ctx.body;
      if (!order.planned_completion) throw err(400, 'Create the project plan first');
      if (!ISO.test(actual_completion ?? '')) throw err(400, 'Actual completion date is required');
      const v = variance(order.planned_completion, actual_completion);
      if (v.days > 0 && !delay_reason) throw err(400, `${v.label}: select a delay reason`);
      if (v.days !== 0 && !String(delay_remark ?? '').trim()) throw err(400, `${v.label}: enter a remark explaining the variance`);
      ctx.save('orders', { actual_completion, delay_reason: delay_reason || null, delay_remark: delay_remark || null }, { id, trusted: true });
      return detail(ctx, id);
    },
  },

  hooks: {
    plan_days: {
      // Engineers may record actuals on their own days; the plan itself is the PM's.
      beforeSave(data, ctx) {
        if (ctx.user?.role !== 'engineer') return;
        if (ctx.old?.engineer_id !== ctx.user.id) throw err(403, 'You can only update days assigned to you');
        for (const k of ['order_id', 'day_no', 'date', 'engineer_id', 'planned_work']) delete data[k];
      },
      beforeDelete(row, ctx) { if (ctx.user?.role === 'engineer') throw err(403, 'Only the project manager can change the plan'); },
    },
    daily_reports: {
      beforeSave(data, ctx) {
        if (ctx.user?.role === 'engineer') {
          if (ctx.old && ctx.old.engineer_id !== ctx.user.id) throw err(403, 'You can only edit your own daily reports');
          data.engineer_id = ctx.user.id;
        }
        const orderId = data.order_id ?? ctx.old?.order_id;
        const dayId = data.plan_day_id ?? ctx.old?.plan_day_id;
        if (dayId && orderId && ctx.db.prepare('SELECT order_id FROM plan_days WHERE id = ?').get(dayId)?.order_id !== orderId) throw err(400, 'Plan day belongs to another project');
        if (!data.location && !ctx.old?.location && orderId) data.location = ctx.db.prepare('SELECT project_location FROM orders WHERE id = ?').get(orderId)?.project_location ?? null;
      },
      beforeDelete(row, ctx) { if (ctx.user?.role === 'engineer' && row.engineer_id !== ctx.user.id) throw err(403, 'You can only delete your own daily reports'); },
    },
  },

  alerts(ctx) {
    const now = today();
    return ctx.db.prepare(`SELECT id, code, project_name, planned_completion FROM orders
      WHERE planned_completion < ? AND actual_completion IS NULL AND COALESCE(cancelled, 0) = 0 AND status IS NOT 'Cancelled'`).all(now)
      .map(o => ({ level: 'critical', title: `${o.project_name}: ${variance(o.planned_completion, null, now).label}`, detail: `${o.code} · planned completion ${o.planned_completion}`, href: `#/projects/${o.id}`, date: o.planned_completion }));
  },
};
