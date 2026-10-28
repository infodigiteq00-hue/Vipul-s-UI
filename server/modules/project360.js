// Modules 27 / 28 / 29 — one project = one history: lifecycle, linked IDs, documents by stage, global search.
import { entities } from '../../shared/entities/index.js';
import { needsInstallation } from '../../shared/entities/sales.js';
import { HANDOVER_DOCS } from '../../shared/entities/completion.js';
import { money, round2, fmtDate, today } from '../../shared/format.js';
import * as service from './service.js';

const ph = a => a.map(() => '?').join(',');
const sum = (rows, k) => round2(rows.reduce((s, r) => s + (+r[k] || 0), 0));
const last = (rows, k) => rows.map(r => r[k]).filter(Boolean).sort().at(-1) ?? null;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// ---------- Module 29: document groups
export const DOC_GROUPS = ['Customer / PO', 'Purchase', 'Logistics', 'Project', 'Service', 'Accounts'];
const BY_ENTITY = {
  orders: 'Customer / PO', customers: 'Customer / PO', renewals: 'Customer / PO', renewal_activities: 'Customer / PO',
  vendors: 'Purchase', quotations: 'Purchase', purchase_orders: 'Purchase', purchase_invoices: 'Purchase', stock: 'Purchase', order_items: 'Purchase',
  dispatches: 'Logistics',
  plan_days: 'Project', daily_reports: 'Project', installation_reports: 'Project',
  pm_visits: 'Service', tickets: 'Service', service_contracts: 'Service',
  invoices: 'Accounts', payments: 'Accounts', followups: 'Accounts', invoice_requests: 'Accounts',
};
export const docGroup = d => (/^ho_/.test(d.category) ? 'Project' : d.entity === 'orders' && /grn/.test(d.category) ? 'Logistics' : BY_ENTITY[d.entity] ?? 'Accounts');
const docMeta = d => ({
  ...d, group: docGroup(d),
  category_label: HANDOVER_DOCS[d.category] ?? entities[d.entity]?.fields[d.category]?.label ?? d.category,
  stage: entities[d.entity]?.label ?? d.entity,
});
const DOC_SQL = `SELECT d.id, d.code, d.entity, d.record_id, d.order_id, d.category, d.name, d.mime, d.size, d.created_at,
    u.name AS uploaded_by, o.code AS order_code, o.project_name, o.po_number, c.name AS customer
  FROM documents d LEFT JOIN users u ON u.id = d.uploaded_by LEFT JOIN orders o ON o.id = d.order_id LEFT JOIN customers c ON c.id = o.customer_id`;

// ---------- service history (owned by the service module; minimal fallback until it exists)
function history(db, { order_id, customer_id, contracts = [] }) {
  if (service.serviceHistory) return service.serviceHistory(db, { order_id, customer_id });
  const ids = contracts.length ? contracts : [-1];
  const where = order_id ? `(order_id = ? OR contract_id IN (${ph(ids)}))` : 'customer_id = ?';
  const args = order_id ? [order_id, ...ids] : [customer_id];
  const rows = [
    ...db.prepare(`SELECT 'PM Visit' AS type, id, code, COALESCE(done_date, scheduled_date) AS date, engineer_id, status, report AS detail FROM pm_visits WHERE ${where}`).all(...args),
    ...db.prepare(`SELECT 'Troubleshooting' AS type, id, code, COALESCE(visit_date, complaint_date) AS date, engineer_id, status, issue AS detail FROM tickets WHERE ${where}`).all(...args),
  ].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const done = rows.filter(r => r.type === 'Troubleshooting' || r.status === 'Completed');
  return {
    rows,
    totals: {
      visits: done.length,
      pm: done.filter(r => r.type === 'PM Visit').length,
      troubleshooting: rows.filter(r => r.type === 'Troubleshooting').length,
      engineers: new Set(done.map(r => r.engineer_id).filter(Boolean)).size,
    },
  };
}

const rec = (r, label, href, status) => ({ code: r.code, label, href, status: status ?? null });

/** Builds the full 360° view of one order/project. */
export function project(ctx, orderId) {
  const { db } = ctx;
  const order = ctx.get('orders', orderId);
  const customer = order.customer_id ? ctx.get('customers', order.customer_id) : null;
  const list = (entity, q = {}) => ctx.list(entity, { order_id: order.id, limit: 2000, sort: 'id', ...q }).rows;
  const items = list('order_items'), quotes = list('quotations'), vpos = list('purchase_orders'), pinvs = list('purchase_invoices');
  const stock = list('stock'), invoices = list('invoices', { sort: 'invoice_date' }), dispatches = list('dispatches');
  const plan = list('plan_days', { sort: 'day_no' }), reports = list('daily_reports', { sort: 'date' });
  const irs = list('installation_reports'), payments = list('payments', { sort: 'payment_date' });
  const contracts = list('service_contracts');
  const cids = contracts.map(c => c.id);
  const merge = (entity, extra) => {
    const rows = list(entity);
    if (cids.length) for (const r of ctx.list(entity, { [extra]: cids.join(','), limit: 2000, sort: 'id' }).rows) if (!rows.some(x => x.id === r.id)) rows.push(r);
    return rows;
  };
  const pms = merge('pm_visits', 'contract_id'), tickets = merge('tickets', 'contract_id'), renewals = merge('renewals', 'contract_id');
  for (const r of ctx.list('renewals', { new_order_id: order.id, limit: 200 }).rows) if (!renewals.some(x => x.id === r.id)) renewals.push(r);

  const ticketIds = tickets.map(t => t.id), pmIds = pms.map(p => p.id);
  const extra = [['service_contracts', cids], ['tickets', ticketIds], ['pm_visits', pmIds]].filter(([, ids]) => ids.length);
  const docs = db.prepare(`${DOC_SQL} WHERE d.order_id = ?${extra.map(([e, ids]) => ` OR (d.entity = '${e}' AND d.record_id IN (${ph(ids)}))`).join('')} ORDER BY d.id`)
    .all(order.id, ...extra.flatMap(([, ids]) => ids)).map(docMeta);
  const service360 = history(db, { order_id: order.id, customer_id: order.customer_id, contracts: cids });

  // ---- stage facts
  const install = needsInstallation(order);
  const buyItems = items.filter(i => i.requires_purchase !== 0);
  const noPurchase = items.length > 0 && !buyItems.length;
  const covered = (rows, need = i => i.qty) => buyItems.filter(i => sum(rows.filter(r => r.order_item_id === i.id), 'qty') >= (+need(i) || 0)).length;
  const ratio = (n, of) => (!of ? 'pending' : n >= of ? 'done' : n > 0 ? 'active' : 'pending');
  const quoted = buyItems.filter(i => quotes.some(q => q.order_item_id === i.id)).length;
  const finalized = quotes.filter(q => q.selected);
  const vendorsChosen = [...new Set(finalized.map(q => q._ref?.vendor_id))].filter(Boolean);
  const ordered = covered(vpos), invoicedP = covered(pinvs), received = covered(stock);
  const billed = sum(invoices, 'amount'), invTotal = sum(invoices, 'total'), paid = sum(payments, 'amount');
  const outstanding = round2(invTotal - paid);
  const shipInvoices = invoices.filter(i => i.dispatch_status !== 'Not Applicable');
  const noDispatch = !dispatches.length && (['Installation Only', 'AMC / Service'].includes(order.project_type) || (invoices.length > 0 && !shipInvoices.length));
  const delivered = dispatches.filter(d => d.status === 'Delivered');
  const pods = dispatches.filter(d => ['POD Uploaded', 'Delivery Completed'].includes(d.pod_status));
  const engineers = [...new Map([...plan, ...reports].filter(r => r.engineer_id).map(r => [r.engineer_id, r._ref?.engineer_id])).values()];
  const photos = docs.filter(d => /^image\//.test(d.mime) && ['plan_days', 'daily_reports', 'installation_reports'].includes(d.entity));
  const ir = irs.at(-1);
  const hoDocs = docs.filter(d => /^ho_/.test(d.category));
  const finals = invoices.filter(i => i.invoice_type === 'Final');
  const overdue = invoices.filter(i => i.payment_status === 'Overdue');
  const now = today();
  const wEnd = last(contracts, 'warranty_end') ?? last(stock, 'warranty_end');
  const pmDone = pms.filter(p => p.status === 'Completed'), pmLate = pms.filter(p => p.status === 'Missed' || (p.status === 'Scheduled' && p.scheduled_date < now));
  const openTickets = tickets.filter(t => !['Resolved', 'Closed'].includes(t.status));
  const won = renewals.filter(r => r.status === 'Won'), lost = renewals.filter(r => r.status === 'Lost');

  const H = {
    order: `#/orders/${order.id}`, purchase: `#/purchase/${order.id}`, billing: `#/billing/${order.id}`,
    projects: `#/projects/${order.id}`, completion: `#/completion/${order.id}`,
  };
  const skip = (yes, why) => (yes ? { state: 'skipped', summary: why } : null);
  const S = (key, label, o) => ({ key, label, date: null, records: [], ...o });
  const stages = [
    S('customer', 'Customer', { state: customer ? 'done' : 'pending', summary: customer ? [customer.name, customer.city].filter(Boolean).join(' · ') : 'No customer',
      records: customer ? [rec(customer, customer.name, `#/customer/${customer.id}`)] : [] }),
    S('po', 'PO', { state: order.cancelled ? 'warn' : 'done', summary: `PO ${order.po_number}${order.po_date ? ` dated ${fmtDate(order.po_date)}` : ''} · ${order.project_type}`,
      date: order.po_received_date ?? order.po_date, records: [rec(order, order.po_number, H.order, order.status)] }),
    S('po_value', 'PO Value', { state: order.po_value ? 'done' : 'pending', summary: `${money(order.po_value)} + GST ${money(order.gst_amount)} = ${money(order.po_value_gst)}` }),
    S('material', 'Material Required', { state: items.length ? 'done' : 'pending', summary: items.length ? `${plural(items.length, 'line')} · ${items.slice(0, 3).map(i => i.item).join(', ')}${items.length > 3 ? '…' : ''}` : 'No material lines yet',
      records: items.length ? [{ code: null, label: 'Purchase workspace', href: H.purchase }] : [] }),
    S('quotations', 'Vendor Quotations', skip(noPurchase, 'No material to purchase') ?? { state: ratio(quoted, buyItems.length), summary: `${plural(quotes.length, 'quote')} · ${quoted}/${buyItems.length} products quoted`,
      date: last(quotes, 'quotation_date'), records: quotes.map(q => rec(q, `${q._ref?.vendor_id ?? ''} · ${money(q.final_cost)}`, H.purchase, q.selected ? 'Finalized' : null)) }),
    S('vendor', 'Finalized Vendor', skip(noPurchase, 'No material to purchase') ?? { state: ratio(buyItems.filter(i => finalized.some(q => q.order_item_id === i.id)).length, buyItems.length),
      summary: vendorsChosen.length ? vendorsChosen.join(', ') : 'Not finalized', records: finalized.map(q => rec(q, q._ref?.vendor_id, H.purchase, 'Finalized')) }),
    S('purchase_order', 'Purchase Order', skip(noPurchase, 'No material to purchase') ?? { state: ratio(ordered, buyItems.length), summary: `${plural(new Set(vpos.map(p => p.vpo_number)).size, 'PO')} · ${ordered}/${buyItems.length} products ordered`,
      date: last(vpos, 'po_date'), records: vpos.map(p => rec(p, `${p.vpo_number} · ${p._ref?.vendor_id ?? ''}`, H.purchase, p.status)) }),
    S('purchase_invoice', 'Purchase Invoice', skip(noPurchase, 'No material to purchase') ?? { state: ratio(invoicedP, buyItems.length), summary: pinvs.length ? `${plural(pinvs.length, 'invoice')} · ${money(sum(pinvs, 'total'))}` : 'None yet',
      date: last(pinvs, 'invoice_date'), records: pinvs.map(p => rec(p, `${p.invoice_number} · ${p._ref?.vendor_id ?? ''}`, H.purchase, p.received_status)) }),
    S('material_received', 'Material Received', skip(noPurchase, 'No material to purchase') ?? { state: ratio(received, buyItems.length), summary: `${received}/${buyItems.length} products received · ${plural(stock.filter(s => s.serial_number).length, 'serial')}`,
      date: last(stock, 'received_date'), records: stock.slice(0, 12).map(s => rec(s, s.serial_number ? `${s.item} · ${s.serial_number}` : s.item, '#/stock', s.status)) }),
    S('invoices', 'Customer Invoices', { state: !invoices.length ? 'pending' : billed >= (order.po_value || 0) ? 'done' : 'active',
      summary: `${plural(invoices.length, 'invoice')} · billed ${money(billed)} of ${money(order.po_value)} · pending ${money(round2((order.po_value || 0) - billed))}`,
      date: last(invoices, 'invoice_date'), records: invoices.map((i, n) => rec(i, `Invoice ${n + 1} · ${i.invoice_number} · ${i.invoice_type}`, H.billing, i.dispatch_status === 'Not Applicable' ? null : i.dispatch_status)) }),
    S('dispatch', 'Dispatch', skip(noDispatch, 'Nothing to ship') ?? { state: !dispatches.length ? 'pending' : delivered.length === dispatches.length && !shipInvoices.some(i => /Pending|Ready/.test(i.dispatch_status)) ? 'done' : 'active',
      summary: dispatches.length ? `${dispatches.length} dispatch${dispatches.length === 1 ? '' : 'es'} · ${delivered.length} delivered` : 'Not dispatched',
      date: last(dispatches, 'dispatch_date'), records: dispatches.map(d => rec(d, [d.courier, d.lr_awb_number].filter(Boolean).join(' · ') || d._ref?.invoice_id, '#/dispatch', d.status)) }),
    S('pod', 'POD', skip(noDispatch, 'Nothing to ship') ?? { state: ratio(pods.length, dispatches.length), summary: dispatches.length ? `${pods.length}/${dispatches.length} PODs on file` : 'Awaiting delivery',
      date: last(dispatches, 'delivery_date'), records: dispatches.filter(d => d.status === 'Delivered').map(d => rec(d, d.received_by ? `Received by ${d.received_by}` : 'Delivered', '#/dispatch', d.pod_status)) }),
    S('grn', 'GRN', skip(!order.grn_required, 'GRN not required') ?? { state: ['GRN Received', 'GRN Completed'].includes(order.grn_status) ? 'done' : order.grn_status === 'GRN Pending' ? 'active' : 'pending',
      summary: order.grn_number ? `GRN ${order.grn_number}` : order.grn_status, date: order.grn_date, records: [rec(order, order.grn_number ?? 'GRN', H.order, order.grn_status)] }),
    S('engineers', 'Engineers Deployed', skip(!install, `${order.project_type} — no installation`) ?? { state: engineers.length ? 'done' : 'pending', summary: engineers.length ? engineers.join(', ') : 'No engineers assigned',
      date: order.planned_start, records: plan.length ? [{ code: null, label: `Plan · ${plural(plan.length, 'day')}`, href: H.projects }] : [] }),
    S('daily_reports', 'Daily Project Reports', skip(!install, `${order.project_type} — no installation`) ?? { state: !reports.length ? 'pending' : reports.some(r => ['Blocked', 'Delayed'].includes(r.status)) ? 'warn' : order.actual_completion ? 'done' : 'active',
      summary: reports.length ? `${plural(reports.length, 'report')} · latest ${fmtDate(last(reports, 'date'))}` : 'No reports yet',
      date: last(reports, 'date'), records: reports.slice(-8).map(r => rec(r, `${fmtDate(r.date)} · ${r._ref?.engineer_id ?? ''}`, H.projects, r.status)) }),
    S('photos', 'Installation Photos', skip(!install, `${order.project_type} — no installation`) ?? { state: photos.length ? 'done' : 'pending', summary: plural(photos.length, 'photo') }),
    S('installation_report', 'Installation Report', skip(!install, `${order.project_type} — no installation`) ?? { state: !ir ? 'pending' : ['Signed', 'Overridden'].includes(ir.status) ? 'done' : 'active',
      summary: ir ? `${ir.code} · ${ir.status}` : 'Not created', date: ir?.completion_date, records: irs.map(r => rec(r, r.customer_rep ?? 'Report', H.completion, r.status)) }),
    S('signoff', 'Customer Sign-off', skip(!install, `${order.project_type} — no installation`) ?? { state: ir?.signed ? 'done' : ir?.override ? 'warn' : ir ? 'active' : 'pending',
      summary: ir?.signed ? `Signed${ir.customer_rep ? ` by ${ir.customer_rep}` : ''}` : ir?.override ? `Management override: ${ir.override_reason ?? ''}` : 'Awaiting sign-off', date: ir?.signed_at }),
    S('handover', 'Handover Documents', skip(!install, `${order.project_type} — no handover`) ?? { state: order.handover_status === 'Handover Completed' ? 'done' : hoDocs.length || order.handover_status === 'Handover Submitted' ? 'active' : 'pending',
      summary: `${plural(hoDocs.length, 'document')} · ${order.handover_status ?? 'Handover Pending'}`, records: [{ code: null, label: 'Completion', href: H.completion, status: order.handover_status }] }),
    S('final_invoice', 'Final Invoice', { state: finals.length || (invoices.length && billed >= (order.po_value || 0)) ? 'done' : 'pending',
      summary: finals.length ? finals.map(i => i.invoice_number).join(', ') : billed >= (order.po_value || 0) && invoices.length ? 'Fully billed' : 'Not raised',
      date: last(finals, 'invoice_date'), records: finals.map(i => rec(i, i.invoice_number, `#/accounts/invoice/${i.id}`, i.payment_status)) }),
    S('payment', 'Payment', { state: !invoices.length ? 'pending' : overdue.length ? 'warn' : outstanding <= 0.5 ? 'done' : paid ? 'active' : 'pending',
      summary: `Received ${money(paid)} of ${money(invTotal)} · outstanding ${money(outstanding)}${overdue.length ? ` · ${overdue.length} overdue` : ''}`,
      date: last(payments, 'payment_date'), records: invoices.map(i => rec(i, `${i.invoice_number} · ${money(i.balance ?? i.total)} due`, `#/accounts/invoice/${i.id}`, i.payment_status)) }),
    S('warranty', 'Warranty', { state: !wEnd ? 'pending' : wEnd >= now ? 'done' : 'warn', summary: !wEnd ? (order.warranty_months ? `${order.warranty_months} months, not started` : 'No warranty recorded') : `${wEnd >= now ? 'Under warranty until' : 'Expired on'} ${fmtDate(wEnd)}`,
      date: wEnd, records: contracts.map(c => rec(c, c.amc_end ? `AMC till ${fmtDate(c.amc_end)}` : `Warranty till ${fmtDate(c.warranty_end)}`, `#/service/${c.id}`, c.status)) }),
    S('pm', 'Preventive Maintenance', { state: !pms.length ? 'pending' : pmLate.length ? 'warn' : pmDone.length === pms.length ? 'done' : 'active',
      summary: pms.length ? `${pmDone.length}/${pms.length} visits done${pmLate.length ? ` · ${pmLate.length} missed / late` : ''}` : 'No PM schedule',
      date: last(pmDone, 'done_date'), records: pms.slice(0, 12).map(p => rec(p, `Year ${p.year_no ?? '—'} · Visit ${p.visit_no ?? '—'} · ${fmtDate(p.done_date ?? p.scheduled_date)}`, `#/service/${p.contract_id}`, p.status)) }),
    S('troubleshooting', 'Troubleshooting Visits', { state: !tickets.length ? 'pending' : openTickets.length ? 'active' : 'done',
      summary: tickets.length ? `${plural(tickets.length, 'ticket')} · ${openTickets.length} open` : 'No tickets',
      date: last(tickets, 'complaint_date'), records: tickets.map(t => rec(t, String(t.issue ?? '').slice(0, 60), '#/tickets', t.status)) }),
    S('service_history', 'Service History', { state: service360.totals.visits ? 'done' : 'pending',
      summary: `${plural(service360.totals.visits, 'visit')} · ${service360.totals.pm} PM · ${service360.totals.troubleshooting} troubleshooting · ${plural(service360.totals.engineers, 'engineer')}` }),
    S('renewal', 'Renewal', { state: !renewals.length ? 'pending' : won.length ? 'done' : lost.length === renewals.length ? 'warn' : 'active',
      summary: renewals.length ? `${plural(renewals.length, 'renewal')} · ${money(sum(renewals, 'value'))}` : 'No renewals',
      date: last(renewals, 'expiry_date'), records: renewals.map(r => rec(r, `${r.product_service} · expires ${fmtDate(r.expiry_date)}`, `#/renewals/${r.id}`, r.status)) }),
  ];

  const chip = (r, label, href) => ({ id: r.id, code: r.code, label, href });
  const vpoSeen = new Set();
  return {
    customer, order,
    totals: { po_value: order.po_value || 0, billed, pending_billing: round2((order.po_value || 0) - billed), invoiced: invTotal, received: paid, outstanding },
    ids: {
      customer: customer && chip(customer, customer.name, `#/customer/${customer.id}`),
      po: chip(order, order.po_number, H.order),
      project: chip(order, order.project_name, `#/project/${order.id}`),
      purchase: vpos.filter(p => !vpoSeen.has(p.vpo_number) && vpoSeen.add(p.vpo_number)).map(p => chip(p, p.vpo_number, H.purchase)),
      invoice: invoices.map(i => chip(i, i.invoice_number, `#/accounts/invoice/${i.id}`)),
      dispatch: dispatches.map(d => chip(d, d.lr_awb_number ?? d.code, '#/dispatch')),
      contract: contracts.map(c => chip(c, c.site ?? c.code, `#/service/${c.id}`)),
      ticket: tickets.map(t => chip(t, String(t.issue ?? '').slice(0, 40), '#/tickets')),
      renewal: renewals.map(r => chip(r, r.product_service, `#/renewals/${r.id}`)),
    },
    stages,
    documents: Object.fromEntries(DOC_GROUPS.map(g => [g, docs.filter(d => d.group === g)])),
    service: service360,
  };
}

/** Customer 360: every order with billing / outstanding, plus service and renewals. */
export function customer360(ctx, id) {
  const { db } = ctx;
  const customer = ctx.get('customers', id);
  const orders = ctx.list('orders', { customer_id: id, limit: 2000 }).rows;
  const ids = orders.map(o => o.id).concat(-1);
  const inv = new Map(db.prepare(`SELECT order_id, SUM(total) t FROM invoices WHERE order_id IN (${ph(ids)}) GROUP BY order_id`).all(...ids).map(r => [r.order_id, r.t]));
  const pay = new Map(db.prepare(`SELECT i.order_id, SUM(p.amount) s FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.order_id IN (${ph(ids)}) GROUP BY i.order_id`).all(...ids).map(r => [r.order_id, r.s]));
  for (const o of orders) {
    o.received = round2(pay.get(o.id) ?? 0);
    o.outstanding = round2((inv.get(o.id) ?? 0) - o.received);
    o.billed ??= 0; o.pending_billing ??= round2((o.po_value || 0) - o.billed);
  }
  const contracts = ctx.list('service_contracts', { customer_id: id, limit: 2000 }).rows;
  const tickets = ctx.list('tickets', { customer_id: id, limit: 2000 }).rows;
  const renewals = ctx.list('renewals', { customer_id: id, limit: 2000 }).rows;
  const live = orders.filter(o => !o.cancelled);
  return {
    customer, orders, contracts, renewals,
    tickets: tickets.filter(t => !['Resolved', 'Closed'].includes(t.status)),
    totals: {
      orders: live.length, po_value: sum(live, 'po_value'), billed: sum(live, 'billed'), pending_billing: sum(live, 'pending_billing'),
      received: sum(live, 'received'), outstanding: sum(live, 'outstanding'),
      open_tickets: tickets.filter(t => !['Resolved', 'Closed'].includes(t.status)).length, tickets: tickets.length,
      renewal_value: sum(renewals.filter(r => !['Won', 'Lost'].includes(r.status)), 'value'),
    },
    service: history(db, { customer_id: id }),
  };
}

/** Global search: grouped hits; `exact` = href when one record matches the query exactly. */
export function search(db, raw) {
  const q = String(raw ?? '').trim();
  if (q.length < 2) return { q, results: {}, exact: null };
  const like = `%${q}%`, L = 8;
  const many = (sql, n) => db.prepare(sql).all(...Array(n).fill(like), L);
  const results = {
    orders: many(`SELECT o.id, o.code, o.po_number, o.project_name, o.status, c.name AS customer FROM orders o LEFT JOIN customers c ON c.id = o.customer_id
      WHERE o.po_number LIKE ? OR o.project_name LIKE ? OR o.code LIKE ? OR o.project_location LIKE ? ORDER BY o.id DESC LIMIT ?`, 4)
      .map(r => ({ type: 'Project', code: r.code, label: r.project_name, sub: `PO ${r.po_number} · ${r.customer ?? ''}`, status: r.status, href: `#/project/${r.id}`, exact: [r.po_number, r.code, r.project_name] })),
    customers: many('SELECT id, code, name, city FROM customers WHERE name LIKE ? OR code LIKE ? OR gstin LIKE ? ORDER BY name LIMIT ?', 3)
      .map(r => ({ type: 'Customer', code: r.code, label: r.name, sub: r.city ?? '', href: `#/customer/${r.id}`, exact: [r.code, r.name] })),
    invoices: many(`SELECT i.id, i.code, i.invoice_number, i.order_id, i.total, i.payment_status, o.project_name FROM invoices i LEFT JOIN orders o ON o.id = i.order_id
      WHERE i.invoice_number LIKE ? OR i.code LIKE ? OR i.tally_ref LIKE ? ORDER BY i.id DESC LIMIT ?`, 3)
      .map(r => ({ type: 'Invoice', code: r.code, label: r.invoice_number, sub: `${r.project_name ?? ''} · ${money(r.total)}`, status: r.payment_status, href: `#/project/${r.order_id}`, exact: [r.code, r.invoice_number] })),
    purchase: many(`SELECT p.id, p.code, p.vpo_number, p.order_id, o.project_name, v.name AS vendor FROM purchase_orders p LEFT JOIN orders o ON o.id = p.order_id LEFT JOIN vendors v ON v.id = p.vendor_id
      WHERE p.vpo_number LIKE ? OR p.code LIKE ? ORDER BY p.id DESC LIMIT ?`, 2)
      .map(r => ({ type: 'Purchase Order', code: r.code, label: r.vpo_number, sub: `${r.vendor ?? ''} · ${r.project_name ?? ''}`, href: `#/project/${r.order_id}`, exact: [r.code, r.vpo_number] })),
    serials: many(`SELECT s.id, s.code, s.item, s.serial_number, s.order_id, s.status, o.project_name FROM stock s LEFT JOIN orders o ON o.id = s.order_id
      WHERE s.serial_number LIKE ? OR s.batch_number LIKE ? ORDER BY s.id DESC LIMIT ?`, 2)
      .map(r => ({ type: 'Serial', code: r.code, label: r.serial_number ?? r.item, sub: `${r.item}${r.project_name ? ` · ${r.project_name}` : ' · unallocated'}`, status: r.status, href: r.order_id ? `#/project/${r.order_id}` : '#/stock', exact: [r.serial_number] })),
    tickets: many(`SELECT t.id, t.code, t.issue, t.serial_number, t.order_id, t.status, c.name AS customer FROM tickets t LEFT JOIN customers c ON c.id = t.customer_id
      WHERE t.code LIKE ? OR t.issue LIKE ? OR t.serial_number LIKE ? OR t.equipment LIKE ? ORDER BY t.id DESC LIMIT ?`, 4)
      .map(r => ({ type: 'Ticket', code: r.code, label: String(r.issue ?? '').slice(0, 80), sub: [r.customer, r.serial_number].filter(Boolean).join(' · '), status: r.status, href: r.order_id ? `#/project/${r.order_id}` : '#/tickets', exact: [r.code] })),
    vendors: many('SELECT id, code, name, gstin FROM vendors WHERE name LIKE ? OR code LIKE ? ORDER BY name LIMIT ?', 2)
      .map(r => ({ type: 'Vendor', code: r.code, label: r.name, sub: r.gstin ?? '', href: '#/vendors', exact: [r.code] })),
    renewals: many(`SELECT r.id, r.code, r.product_service, r.description, r.expiry_date, r.status, c.name AS customer FROM renewals r LEFT JOIN customers c ON c.id = r.customer_id
      WHERE r.code LIKE ? OR r.description LIKE ? OR r.product_service LIKE ? OR r.quotation_ref LIKE ? ORDER BY r.expiry_date LIMIT ?`, 4)
      .map(r => ({ type: 'Renewal', code: r.code, label: r.description ?? r.product_service, sub: `${r.customer ?? ''} · expires ${fmtDate(r.expiry_date)}`, status: r.status, href: `#/renewals/${r.id}`, exact: [r.code] })),
  };
  const lc = q.toLowerCase();
  const hits = Object.values(results).flat().filter(r => r.exact.some(v => v && String(v).toLowerCase() === lc));
  for (const rows of Object.values(results)) for (const r of rows) delete r.exact;
  for (const k of Object.keys(results)) if (!results[k].length) delete results[k];
  return { q, results, exact: new Set(hits.map(h => h.href)).size === 1 ? hits[0].href : null };
}

export default {
  id: 'project360',
  routes: {
    'GET /api/project/:orderId': ctx => project(ctx, +ctx.params.orderId),
    'GET /api/customer/:id': ctx => customer360(ctx, +ctx.params.id),
    'GET /api/search': ctx => search(ctx.db, ctx.query.q),
    'GET /api/documents': ctx => {
      const q = String(ctx.query.q ?? '').trim(), like = `%${q}%`;
      const rows = ctx.db.prepare(`${DOC_SQL}${q ? ' WHERE d.name LIKE ? OR d.category LIKE ? OR o.project_name LIKE ? OR o.po_number LIKE ? OR c.name LIKE ? OR d.code LIKE ?' : ''}
        ORDER BY d.id DESC LIMIT 2000`).all(...(q ? Array(6).fill(like) : [])).map(docMeta);
      const counts = Object.fromEntries(DOC_GROUPS.map(g => [g, rows.filter(r => r.group === g).length]));
      return { groups: DOC_GROUPS, counts, rows: ctx.query.group ? rows.filter(r => r.group === ctx.query.group) : rows };
    },
  },
};
