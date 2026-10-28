// Modules 15–17 — installation report + mandatory customer sign-off, handover documents, installation invoice request to Accounts.
import { err } from '../http.js';
import { HANDOVER_DOCS, SIGNED_OFF, invoiceMessage } from '../../shared/entities/completion.js';
import { today, addDays } from '../../shared/format.js';

const NEEDS_INVOICE = ['Invoice Number Entered', 'Invoice Submitted to Customer'];
const INSTALL = `COALESCE(o.cancelled, 0) = 0 AND COALESCE(o.status, '') <> 'Cancelled'
  AND (o.installation_required = 1 OR o.project_type IN ('Supply + Installation', 'Installation Only'))`;
const now = db => db.prepare("SELECT datetime('now','localtime') t").get().t;
const latestReport = (db, orderId) => db.prepare('SELECT * FROM installation_reports WHERE order_id = ? ORDER BY id DESC LIMIT 1').get(orderId);
const handoverDocs = (db, orderId) => db.prepare(`SELECT category, COUNT(*) n FROM documents WHERE entity = 'orders' AND record_id = ?
  AND category IN (${Object.keys(HANDOVER_DOCS).map(() => '?').join(',')}) GROUP BY category`).all(orderId, ...Object.keys(HANDOVER_DOCS));

/** True once the customer signed the installation report or management overrode it. Other modules may import this. */
export const signedOff = (db, orderId) => SIGNED_OFF.includes(latestReport(db, orderId)?.status);

function orderId(ctx) {
  const id = +ctx.params.orderId;
  if (!ctx.db.prepare('SELECT 1 FROM orders WHERE id = ?').get(id)) throw err(404, 'Project not found');
  return id;
}

/** Prefill for a new report, straight from project data. */
function draft(ctx, id) {
  const { db } = ctx;
  const o = db.prepare('SELECT o.*, c.name AS customer FROM orders o LEFT JOIN customers c ON c.id = o.customer_id WHERE o.id = ?').get(id);
  if (!o) throw err(404, 'Project not found');
  const items = db.prepare('SELECT id, item, description, qty, unit FROM order_items WHERE order_id = ? ORDER BY id').all(id);
  const serials = db.prepare("SELECT order_item_id, item, serial_number FROM stock WHERE order_id = ? AND COALESCE(serial_number, '') <> '' ORDER BY id").all(id);
  for (const it of items) it.serials = serials.filter(s => s.order_item_id === it.id || (s.order_item_id == null && s.item === it.item)).map(s => s.serial_number);
  const engineers = db.prepare(`SELECT name FROM users WHERE id IN (SELECT engineer_id FROM plan_days WHERE order_id = ? UNION SELECT engineer_id FROM daily_reports WHERE order_id = ?) ORDER BY name`)
    .all(id, id).map(r => r.name);
  const work = db.prepare("SELECT day_no, actual_work FROM plan_days WHERE order_id = ? AND COALESCE(actual_work, '') <> '' ORDER BY day_no").all(id);
  const photos = db.prepare("SELECT id, name, mime, entity, record_id, created_at FROM documents WHERE order_id = ? AND entity IN ('daily_reports', 'plan_days') AND mime LIKE 'image/%' ORDER BY id").all(id);
  return {
    customer: o.customer, project: o.project_name, po_number: o.po_number,
    site: o.project_location, scope: o.description,
    work_completed: work.map(w => `Day ${w.day_no}: ${w.actual_work}`).join('\n') || null,
    material_installed: items.map(i => `${i.item} — ${+i.qty} ${i.unit ?? ''}`.trim() + (i.serials.length ? ` (S/N: ${i.serials.join(', ')})` : '')).join('\n') || null,
    engineers: engineers.join(', ') || null,
    completion_date: o.actual_completion,
    items, engineer_list: engineers, photos,
  };
}

export default {
  id: 'completion',
  routes: {
    // Board: installation projects with something left to do, and what.
    'GET /api/completion': ctx => {
      const rows = ctx.db.prepare(`SELECT o.id, o.code, o.project_name, o.po_number, o.project_location, o.status, o.handover_status, o.actual_completion, o.planned_completion,
          c.name AS customer, r.id AS report_id, r.code AS report_code, r.status AS report_status, q.id AS request_id, q.status AS request_status
        FROM orders o LEFT JOIN customers c ON c.id = o.customer_id
        LEFT JOIN installation_reports r ON r.id = (SELECT MAX(id) FROM installation_reports WHERE order_id = o.id)
        LEFT JOIN invoice_requests q ON q.id = (SELECT MAX(id) FROM invoice_requests WHERE order_id = o.id)
        WHERE ${INSTALL} ORDER BY COALESCE(o.actual_completion, o.planned_completion, '9999'), o.id`).all();
      const out = [];
      for (const r of rows) {
        r.needs = !r.report_id ? ['report'] : !SIGNED_OFF.includes(r.report_status) ? ['signoff']
          : [r.handover_status !== 'Handover Completed' && 'handover', !r.request_id && 'invoice'].filter(Boolean);
        if (r.needs.length) out.push({ ...r, stage: r.needs[0] });
      }
      return { rows: out };
    },
    'GET /api/completion/:orderId': ctx => {
      const id = orderId(ctx);
      const r = latestReport(ctx.db, id);
      const docs = r ? ctx.list('documents', { entity: 'installation_reports', record_id: r.id, limit: 500 }).rows : [];
      return {
        order: ctx.get('orders', id),
        draft: draft(ctx, id),
        report: r ? ctx.get('installation_reports', r.id) : null,
        photos: docs.filter(d => d.category === 'photos'),
        signature: docs.filter(d => d.category === 'signature').at(-1) ?? null,
        handover_docs: Object.fromEntries(handoverDocs(ctx.db, id).map(d => [d.category, d.n])),
        requests: ctx.list('invoice_requests', { order_id: id, sort: '-id' }).rows,
      };
    },
    'GET /api/completion/:orderId/draft': ctx => draft(ctx, orderId(ctx)),
    'POST /api/completion/reports/:id/send': ctx => {
      const r = ctx.get('installation_reports', +ctx.params.id);
      if (SIGNED_OFF.includes(r.status)) throw err(409, `Report is already ${r.status.toLowerCase()}`);
      return ctx.save('installation_reports', { status: 'Sent for Sign-off' }, { id: r.id, trusted: true });
    },
    'PUT /api/completion/:orderId/handover': ctx => {
      const id = orderId(ctx), { status } = ctx.body;
      if (!['Handover Pending', 'Handover Submitted', 'Handover Completed'].includes(status)) throw err(400, 'Unknown handover status');
      if (status !== 'Handover Pending' && !handoverDocs(ctx.db, id).length) throw err(400, 'Upload at least one handover document first');
      if (status === 'Handover Completed' && !signedOff(ctx.db, id)) throw err(409, 'Handover can’t be completed before the customer signs the installation report (or management overrides)');
      return ctx.save('orders', { handover_status: status }, { id, trusted: true });
    },
    'POST /api/completion/:orderId/invoice-request': ctx => ctx.save('invoice_requests', { order_id: orderId(ctx), message: ctx.body.message }),
  },

  hooks: {
    installation_reports: {
      beforeSave(data, ctx) {
        const old = ctx.old ?? {}, m = { ...old, ...data };
        if (!ctx.old && data.order_id && latestReport(ctx.db, data.order_id)) throw err(409, 'This project already has an installation report');
        if ('override' in data && !!+data.override !== !!+old.override && ctx.user?.role !== 'admin') throw err(403, 'Only management (admin) can override customer sign-off');
        if (+m.override) {
          if (!m.override_reason) throw err(400, 'Override reason is required');
          data.status = 'Overridden';
        } else if (+m.signed) {
          if (!m.customer_rep) throw err(400, 'Customer representative is required for sign-off');
          if (!m.signed_at) data.signed_at = today();
          data.status = 'Signed';
        } else data.status = data.status === 'Sent for Sign-off' || old.status === 'Sent for Sign-off' ? 'Sent for Sign-off' : 'Draft';
      },
      afterSave(row, ctx) {
        if (!SIGNED_OFF.includes(row.status)) return;
        const o = ctx.db.prepare('SELECT handover_status FROM orders WHERE id = ?').get(row.order_id);
        if (o && (o.handover_status ?? 'Not Applicable') === 'Not Applicable') ctx.save('orders', { handover_status: 'Handover Pending' }, { id: row.order_id, trusted: true });
      },
      beforeDelete(row, ctx) {
        if (SIGNED_OFF.includes(row.status) && ctx.user?.role !== 'admin') throw err(409, 'A signed-off report can only be deleted by management');
      },
    },
    invoice_requests: {
      beforeSave(data, ctx) {
        const { db } = ctx;
        if (!ctx.old) {
          const o = data.order_id && db.prepare('SELECT project_name FROM orders WHERE id = ?').get(data.order_id);
          if (!o) return; // required / ref check reports it
          const r = latestReport(db, data.order_id);
          if (!SIGNED_OFF.includes(r?.status)) throw err(409, 'Customer sign-off (or management override) is required before requesting the installation invoice');
          if (db.prepare("SELECT 1 FROM invoice_requests WHERE order_id = ? AND status <> 'Invoice Submitted to Customer'").get(data.order_id)) throw err(409, 'An invoice request is already open for this project');
          data.message ||= invoiceMessage(o.project_name, r.status === 'Overridden');
          data.requested_by = ctx.user?.id ?? null;
          data.requested_at = now(db);
          data.status = 'Invoice Request Pending';
        } else {
          delete data.order_id; delete data.requested_by; delete data.requested_at; // audit trail is immutable
        }
        const m = { ...ctx.old, ...data };
        if (NEEDS_INVOICE.includes(m.status) && !m.invoice_id) throw err(400, `Select the invoice before setting “${m.status}”`);
        if (data.invoice_id && db.prepare('SELECT order_id FROM invoices WHERE id = ?').get(data.invoice_id)?.order_id !== m.order_id) throw err(400, 'Invoice belongs to a different project');
        if (!ctx.old || ('status' in data && data.status !== ctx.old.status)) { data.status_by = ctx.user?.id ?? null; data.status_at = now(db); }
      },
      afterSave(row, ctx) {
        if (row.status !== 'Invoice Submitted to Customer' || !row.invoice_id) return;
        const inv = ctx.db.prepare('SELECT submitted_to_customer FROM invoices WHERE id = ?').get(row.invoice_id);
        if (inv && !inv.submitted_to_customer) ctx.save('invoices', { submitted_to_customer: 1 }, { id: row.invoice_id, trusted: true });
      },
    },
  },

  alerts(ctx) {
    const { db } = ctx, out = [];
    for (const o of db.prepare(`SELECT o.id, o.project_name, o.actual_completion FROM orders o
        LEFT JOIN installation_reports r ON r.id = (SELECT MAX(id) FROM installation_reports WHERE order_id = o.id)
        WHERE ${INSTALL} AND o.actual_completion IS NOT NULL AND o.actual_completion <= ? AND COALESCE(r.status, '') NOT IN ('Signed', 'Overridden')`).all(addDays(today(), -3))) {
      out.push({ level: 'warn', title: `Sign-off pending: ${o.project_name}`, detail: `Installation completed ${o.actual_completion}; customer hasn’t signed the report`, href: `#/completion/${o.id}`, date: o.actual_completion, roles: ['pm'] });
    }
    for (const o of db.prepare("SELECT id, project_name, updated_at FROM orders WHERE handover_status = 'Handover Pending' AND COALESCE(cancelled, 0) = 0").all()) {
      out.push({ level: 'info', title: `Handover pending: ${o.project_name}`, detail: 'Upload and submit the handover documents', href: `#/completion/${o.id}`, date: o.updated_at, roles: ['pm'] });
    }
    for (const q of db.prepare(`SELECT q.code, q.status, q.requested_at, o.project_name FROM invoice_requests q JOIN orders o ON o.id = q.order_id
        WHERE q.status IN ('Invoice Request Pending', 'Invoice to be Raised')`).all()) {
      out.push({ level: 'warn', title: `Raise installation invoice: ${q.project_name}`, detail: `${q.code} · ${q.status}`, href: '#/invoice-requests', date: q.requested_at, roles: ['accounts'] });
    }
    return out;
  },
};
