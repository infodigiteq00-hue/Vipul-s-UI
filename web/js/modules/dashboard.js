// Module 26 — management dashboards: overview + order / purchase / project / service / accounts / renewal.
import { api } from '../core/api.js';
import { html, on, icon, header, card, stat, stats, tabs, progress, empty, badge, money, moneyShort, number, percent, fmtDate, table, cols, loading, errorBox, spring, reducedMotion } from '../core/ui.js';
import { session } from '../core/form.js';
import { today } from '/shared/format.js';

const TABS = [
  ['overview', 'Overview'], ['orders', 'Orders'], ['purchase', 'Purchase'], ['projects', 'Projects'],
  ['service', 'Service'], ['accounts', 'Accounts'], ['renewals', 'Renewals'],
];
const q = (path, params) => `#${path}?${new URLSearchParams(params)}`;
const n = v => number(v ?? 0);
const hot = (v, t) => (v > 0 ? t : '');

const detailBox = html`<div class="dash-detail" hidden aria-live="polite"></div>`;

/**
 * Horizontal bars, one series (accent). rows: [{ label, value, text, key?, href? }].
 * With `drill`, bars are buttons: clicking one opens its summary (DRILL[drill]) right below the chart.
 */
function bars(rows, msg = 'Nothing yet', drill) {
  if (!rows.length) return empty(msg);
  const max = rows[0].max ?? Math.max(...rows.map(r => r.value), 1);
  const tag = r => (drill ? 'button' : r.href ? 'a' : 'div');
  return html`<div class="dash-bars" ${drill ? html`data-drill="${drill}"` : ''}>${rows.map(r => html`
    <${tag(r)} class="bar-row" ${drill ? html`type="button" data-key="${r.key}" aria-expanded="false"` : r.href ? html`href="${r.href}"` : ''} title="${r.label}: ${r.text}${drill ? ' · click for summary' : ''}">
      <span class="dash-label">${r.label}</span>${progress((r.value / max) * 100, r.t ?? '')}<span class="dash-num">${r.text}</span>
    </${tag(r)}>`)}</div>${drill ? detailBox : ''}`;
}

const mon = (m, style = 'short') => new Date(m + '-01T00:00').toLocaleString('en-IN', { month: style, ...(style === 'long' ? { year: 'numeric' } : {}) });
const tipList = (rows, label) => html`<ul>${rows.slice(0, 4).map(x => html`<li><span>${x.invoice_number} · ${x.customer ?? '—'}</span><b>${moneyShort(x.amount)}</b></li>`)}
  ${rows.length > 4 ? html`<li class="muted">+ ${rows.length - 4} more ${label}</li>` : ''}${rows.length ? '' : html`<li class="muted">No ${label}</li>`}</ul>`;

/** Billed vs collected by month: paired columns (billed gray, collected accent); hover = detail list, click = full list below. */
function monthly(rows) {
  const max = Math.max(...rows.flatMap(r => [r.billed, r.collected]), 1);
  const h = v => `height:${Math.max((v / max) * 100, v ? 2 : 0)}%`;
  return html`<div class="dash-legend"><span><i class="sw billed"></i>Billed ${moneyShort(rows.reduce((s, r) => s + r.billed, 0))}</span>
      <span><i class="sw collected"></i>Collected ${moneyShort(rows.reduce((s, r) => s + r.collected, 0))}</span></div>
    <div class="dash-cols" data-drill="month">${rows.map((r, i) => html`<button type="button" class="dash-col" data-key="${i}" aria-expanded="false" aria-label="${mon(r.month, 'long')}: billed ${money(r.billed)}, collected ${money(r.collected)}">
      <div class="dash-pair"><span class="billed" style="${h(r.billed)}"></span><span class="collected" style="${h(r.collected)}"></span></div>
      <small>${mon(r.month)}</small>
      <div class="dash-tip" role="tooltip">
        <b class="tip-title">${mon(r.month, 'long')}</b>
        <div class="tip-sec"><span><i class="sw billed"></i>Billed · ${r.invoices.length} invoice${r.invoices.length === 1 ? '' : 's'}</span><b>${money(r.billed)}</b></div>
        ${tipList(r.invoices, 'invoices')}
        <div class="tip-sec"><span><i class="sw collected"></i>Collected · ${r.payments.length} payment${r.payments.length === 1 ? '' : 's'}</span><b>${money(r.collected)}</b></div>
        ${tipList(r.payments, 'payments')}
        <small class="muted">Click for the full list</small>
      </div></button>`)}</div>${detailBox}`;
}

const statusBars = (rows, drill) => bars(rows.map(r => ({ key: r.status ?? '', label: r.status ?? '—', value: r.n, text: n(r.n) })), 'Nothing yet', drill);

// ---------- drill-down summaries (shown below the clicked chart)
const sumOf = (rows, k) => rows.reduce((t, r) => t + (+r[k] || 0), 0);
const mini = items => html`<div class="dash-mini">${items.filter(Boolean).map(([l, v, t]) => html`<div><small>${l}</small><b class="${t ?? ''}">${v}</b></div>`)}</div>`;
const panel = (title, sub, link, body) => html`<div class="dash-detail-head"><div><b>${title}</b>${sub ? html`<small class="muted">${sub}</small>` : ''}</div>
  ${link ? html`<a class="btn sm secondary" href="${link[0]}">${link[1]} ${icon('chevron', 14)}</a>` : ''}</div>${body}`;
const thisMonth = () => today().slice(0, 7);

const DRILL = {
  async status(key) {
    const { rows, total } = await api.list('orders', { status: key, limit: 500, sort: '-po_value' });
    return panel(key || 'No status', `${total} PO${total === 1 ? '' : 's'}`, [q('/orders', { status: key }), 'Open list'], html`
      ${mini([['PO value', moneyShort(sumOf(rows, 'po_value'))], ['Billed', moneyShort(sumOf(rows, 'billed'))], ['Pending billing', moneyShort(sumOf(rows, 'pending_billing')), 'orange'], ['Outstanding', moneyShort(sumOf(rows, 'outstanding')), sumOf(rows, 'outstanding') > 0 ? 'red' : '']])}
      ${table(rows.slice(0, 6), cols('orders', ['code', 'project_name', 'customer_id', 'po_value', 'pending_billing']), { href: r => `#/orders/${r.id}` })}`);
  },
  async renewal(key) {
    const { rows, total } = await api.list('renewals', { status: key, limit: 500 });
    const soon = rows.filter(r => r.days_remaining != null && r.days_remaining <= 90).length;
    return panel(`Renewals · ${key}`, `${total} record${total === 1 ? '' : 's'}`, ['#/renewals', 'Open renewals'], html`
      ${mini([['Value', moneyShort(sumOf(rows, 'value'))], ['Expiring ≤ 90 days', n(soon), soon ? 'orange' : ''], ['Customers', n(new Set(rows.map(r => r.customer_id)).size)]])}
      ${table(rows.slice(0, 6), cols('renewals', ['customer_id', 'product_service', 'expiry_date', 'days_remaining', 'value']), { href: r => `#/renewals/${r.id}` })}`);
  },
  async vendor(key) {
    const [v, { rows }] = await Promise.all([api.one('vendors', key), api.list('purchase_orders', { vendor_id: key, limit: 500, sort: '-po_date' })]);
    const live = rows.filter(r => r.status !== 'Cancelled');
    return panel(v.name, [v.contact_person, v.phone, v.gstin && `GSTIN ${v.gstin}`].filter(Boolean).join(' · '), ['#/purchase-orders', 'Purchase orders'], html`
      ${mini([['Purchase value', moneyShort(live.reduce((t, r) => t + r.qty * r.price, 0))], ['With GST', moneyShort(sumOf(live, 'total'))],
        ['Vendor POs', n(new Set(live.map(r => r.vpo_number)).size)], ['Open', n(live.filter(r => r.status !== 'Received').length), 'orange'], ['Projects', n(new Set(live.map(r => r.order_id)).size)]])}
      ${table(rows.slice(0, 6), cols('purchase_orders', ['vpo_number', 'order_id', 'order_item_id', 'qty', 'total', 'status']), { href: r => `#/purchase/${r.order_id}` })}`);
  },
  async engineer(key) {
    const [u, days, tk] = await Promise.all([api.one('users', key), api.list('plan_days', { engineer_id: key, limit: 1000, sort: '-date' }), api.list('tickets', { engineer_id: key, limit: 500 })]);
    const month = days.rows.filter(d => String(d.date ?? '').startsWith(thisMonth()));
    const open = tk.rows.filter(t => !['Resolved', 'Closed'].includes(t.status));
    return panel(u.name, [u.phone, u.email].filter(Boolean).join(' · ') || 'Engineer', null, html`
      ${mini([['Plan days this month', n(month.length)], ['Projects', n(new Set(month.map(d => d.order_id)).size)], ['Done', n(month.filter(d => d.status === 'Done').length), 'green'],
        ['Open tickets', n(open.length), open.length ? 'orange' : ''], ['Tickets handled', n(tk.total)]])}
      ${table(month.slice(0, 6), cols('plan_days', ['date', 'order_id', 'planned_work', 'progress', 'status']), { href: r => `#/projects/${r.order_id}`, empty: 'No plan days this month' })}`);
  },
  async project(key) {
    const [o, { rows: days }] = await Promise.all([api.one('orders', key), api.list('plan_days', { order_id: key, limit: 500 })]);
    const done = days.filter(d => d.status === 'Done').length;
    const next = days.filter(d => d.status !== 'Done');
    return panel(o.project_name, `${o._ref?.customer_id ?? ''} · ${o.code} · PO ${o.po_number}`, [`#/project/${key}`, 'Open project'], html`
      ${mini([['Status', badge(o.status)], ['Days done', `${done} / ${days.length}`], ['Planned completion', fmtDate(o.planned_completion)],
        ['Project manager', o._ref?.pm_id ?? '—'], ['PO value', moneyShort(o.po_value)]])}
      ${table(next.slice(0, 5), cols('plan_days', ['day_no', 'date', 'engineer_id', 'planned_work', 'status']), { href: () => `#/projects/${key}`, empty: 'All plan days done' })}`);
  },
  async customer(key) {
    const c = await api.get(`/api/customer/${key}`);
    const t = c.totals, cu = c.customer, sv = c.service?.totals ?? {};
    return panel(cu.name, [cu.contact_person, cu.phone, cu.city].filter(Boolean).join(' · '), [`#/customer/${key}`, 'Open customer'], html`
      ${mini([['Projects', n(t.orders)], ['PO value', moneyShort(t.po_value)], ['Received', moneyShort(t.received), 'green'], ['Outstanding', moneyShort(t.outstanding), t.outstanding > 0.5 ? 'red' : ''],
        ['Open tickets', n(t.open_tickets), t.open_tickets ? 'orange' : ''], ['Service visits', n(sv.visits)], ['Renewal pipeline', moneyShort(t.renewal_value)]])}
      ${table(c.orders.slice(0, 5), cols('orders', ['code', 'project_name', 'po_value', 'outstanding', 'status']), { href: r => `#/project/${r.id}`, empty: 'No POs yet' })}`);
  },
  month(key, data) {
    const r = data.accounts.monthly[+key];
    const rate = r.billed ? (r.collected / r.billed) * 100 : null;
    return panel(mon(r.month, 'long'), 'Billed vs collected', ['#/accounts', 'Payment follow-up'], html`
      ${mini([['Billed (incl. GST)', money(r.billed)], ['Collected', money(r.collected), 'green'], ['Collected vs billed', percent(rate), rate != null && rate < 50 ? 'orange' : ''],
        ['Invoices', n(r.invoices.length)], ['Payments', n(r.payments.length)]])}
      <div class="grid-2 dash-split">
        <div><h3>Invoices raised</h3>${table(r.invoices, [{ key: 'invoice_number', label: 'Invoice' }, { key: 'customer', label: 'Customer' }, { key: 'date', label: 'Date', type: 'date' }, { key: 'amount', label: 'Amount', type: 'money', align: 'right' }], { href: x => `#/accounts/invoice/${x.id}`, empty: 'No invoices this month' })}</div>
        <div><h3>Payments received</h3>${table(r.payments, [{ key: 'customer', label: 'Customer' }, { key: 'invoice_number', label: 'Invoice' }, { key: 'date', label: 'Date', type: 'date' }, { key: 'amount', label: 'Amount', type: 'money', align: 'right' }], { href: x => `#/accounts/invoice/${x.invoice_id}`, empty: 'No payments this month' })}</div>
      </div>`);
  },
};

const VIEWS = {
  orders: o => html`${stats([
    stat('Total PO value', moneyShort(o.po_value), { sub: `${n(o.po_count)} POs · ex-GST`, href: '#/orders' }),
    stat('New POs', n(o.new_count), { sub: `${moneyShort(o.new_value)} · last 30 days`, href: '#/orders' }),
    stat('Pending billing', moneyShort(o.pending_billing), { sub: `${n(o.pending_billing_count)} POs`, t: hot(o.pending_billing_count, 'orange'), href: '#/billing' }),
    stat('Billed', moneyShort(o.billed), { sub: 'ex-GST', href: '#/invoices' }),
    stat('Pending dispatch', n(o.pending_dispatch), { sub: `${moneyShort(o.pending_dispatch_value)} invoiced`, t: hot(o.pending_dispatch, 'orange'), href: '#/dispatch' }),
    stat('Delivered', n(o.delivered), { sub: 'All dispatches delivered', href: '#/dispatch' }),
    stat('GRN pending', n(o.grn_pending), { sub: 'After delivery', t: hot(o.grn_pending, 'orange'), href: q('/orders', { status: 'Delivery Completed' }) }),
    stat('Installation pending', n(o.installation_pending), { href: q('/orders', { status: 'Installation Pending' }) }),
    stat('Installation in progress', n(o.installation_in_progress), { href: q('/orders', { status: 'Installation In Progress' }) }),
    stat('Projects delayed', n(o.delayed), { t: hot(o.delayed, 'red'), href: '#/projects' }),
    stat('Projects completed', n(o.completed), { href: '#/projects' }),
  ])}
  ${card('PO status', statusBars(o.by_status, 'status'))}`,

  purchase: p => html`${stats([
    stat('Purchase pending', n(p.pending_lines), { sub: `lines · ${n(p.pending_qty)} units · ${moneyShort(p.pending_value)} sell value`, t: hot(p.pending_lines, 'orange'), href: '#/purchase' }),
    stat('Material received', n(p.received_qty), { sub: `units · ${n(p.received_lines)} lines complete`, href: '#/stock' }),
    stat('Material pending', n(p.material_pending_qty), { sub: `units ordered, not received · ${n(p.material_pending_lines)} lines`, t: hot(p.material_pending_qty, 'orange'), href: '#/stock/pending' }),
    stat('Purchase value', moneyShort(p.value), { sub: `${n(p.vpo_count)} vendor POs · ex-GST`, href: '#/purchase-orders' }),
    stat('Vendor comparison', n(p.compared_lines), { sub: `lines with 2+ quotes · ${moneyShort(p.saving)} saved vs highest`, href: '#/quotations' }),
    p.margin ? stat('Expected margin', moneyShort(p.margin.gross_profit), { sub: `${percent(p.margin.gross_margin_pct)} on ${p.margin.costed_count ?? 0} costed POs${p.margin.uncosted?.count ? ` · ${p.margin.uncosted.count} awaiting cost` : ''}`, t: p.margin.gross_profit < 0 ? 'red' : '', href: session.modules?.includes('margins') ? '#/margins' : undefined }) : '',
    p.margin?.uncosted?.count ? stat('Awaiting cost', n(p.margin.uncosted.count), { sub: `${moneyShort(p.margin.uncosted.po_value)} PO value not in margin`, t: 'orange', href: session.modules?.includes('margins') ? '#/margins' : '#/purchase' }) : '',
  ])}
  ${card('Vendor-wise purchases', bars(p.vendors.map(v => ({ key: v.id, label: v.name, value: v.value, text: moneyShort(v.value) })), 'No purchase orders yet', 'vendor'))}`,

  projects: p => html`${stats([
    stat('Active projects', n(p.active), { sub: 'Installation not completed', href: '#/projects' }),
    stat('Due this week', n(p.due_week), { t: hot(p.due_week, 'orange'), href: '#/projects' }),
    stat('Delayed', n(p.delayed), { t: hot(p.delayed, 'red'), href: '#/projects' }),
    stat('Completed', n(p.completed), { href: '#/projects' }),
    stat('Reports today', n(p.reports_today), { sub: `${n(p.engineers_today)} engineers reporting`, href: '#/projects' }),
  ])}
  <div class="grid-2">
    ${card('Engineer deployment', html`<p class="muted dash-note">Days assigned this month · plans and visits</p>
      ${bars(p.deployment.map(e => ({ key: e.id, label: e.name, value: e.days, text: `${e.days} d` })), 'No engineers assigned this month', 'engineer')}`)}
    ${card('Project progress', bars(p.progress.map(r => ({ key: r.id, label: r.project_name ?? r.code, value: r.pct || 0, max: 100, t: r.delayed ? 'red' : '', text: `${r.pct}%` })), 'No planned projects in progress', 'project'))}
  </div>`,

  service: s => html`${stats([
    stat('Open tickets', n(s.open), { sub: `${n(s.urgent)} high priority`, t: hot(s.urgent, 'red'), href: '#/tickets' }),
    stat('Closed tickets', n(s.closed), { href: '#/tickets' }),
    stat('PM due', n(s.pm_due), { sub: `next 30 days · ${n(s.pm_overdue)} overdue`, t: hot(s.pm_overdue, 'orange'), href: '#/pm' }),
    stat('PM completed', n(s.pm_done), { href: '#/pm' }),
    stat('Engineer visits', n(s.visits), { sub: 'This month · tickets + PM', href: '#/tickets' }),
  ])}
  ${card('Customer-wise service history', s.customers.length ? html`<div class="table-wrap" data-drill="customer"><table class="table">
    <thead><tr><th>Customer</th><th class="right">Tickets</th><th class="right">Open</th><th class="right">PM visits</th><th>Last activity</th></tr></thead>
    <tbody>${s.customers.map(c => html`<tr class="link" data-key="${c.id}" aria-expanded="false" title="Click for client summary"><td>${c.name}</td><td class="right">${n(c.tickets)}</td>
      <td class="right">${c.open ? badge(n(c.open), 'orange') : '0'}</td><td class="right">${n(c.pm_done)}</td><td>${fmtDate(c.last)}</td></tr>`)}</tbody></table></div>${detailBox}` : empty('No service activity yet'))}`,

  accounts: a => html`${stats([
    stat('Total billing', moneyShort(a.total_billing), { sub: `incl. GST · ${moneyShort(a.total_billing_ex)} ex-GST`, href: '#/invoices' }),
    stat('Pending billing', moneyShort(a.pending_billing), { sub: `${n(a.pending_billing_count)} POs · ex-GST`, href: '#/billing' }),
    stat('Outstanding', moneyShort(a.outstanding), { sub: `${n(a.outstanding_count)} invoices`, href: '#/collections' }),
    stat('Overdue invoices', n(a.overdue_count), { sub: moneyShort(a.overdue), t: hot(a.overdue_count, 'red'), href: '#/accounts' }),
    stat('Payment follow-ups', n(a.followups_due), { sub: 'Due today or earlier', t: hot(a.followups_due, 'orange'), href: '#/accounts' }),
    stat('Expected collections', moneyShort(a.expected), { sub: `${n(a.expected_count)} invoices · next 30 days`, href: '#/collections' }),
  ])}
  ${card('Billed vs collected · last 6 months', monthly(a.monthly))}`,

  renewals: r => html`${stats([
    stat('Warranty expiring', n(r.warranty), { sub: `${n(r.warranty_contracts)} contracts · ${n(r.warranty_items)} items · 90 days`, t: hot(r.warranty, 'orange'), href: '#/renewals' }),
    stat('AMC expiring', n(r.amc), { sub: '90 days', t: hot(r.amc, 'orange'), href: '#/renewals' }),
    stat('Subscriptions expiring', n(r.subscriptions), { sub: '90 days', t: hot(r.subscriptions, 'orange'), href: '#/renewals' }),
    stat('Renewal opportunities', n(r.opportunities), { sub: 'Open, expiring within 90 days', href: '#/renewals' }),
    stat('Renewal value', moneyShort(r.value), { sub: 'Open opportunities', href: '#/renewals' }),
    stat('Renewed', n(r.renewed), { sub: moneyShort(r.renewed_value), href: q('/renewals', { f: 'won' }) }),
    stat('Lost', n(r.lost), { sub: moneyShort(r.lost_value), href: q('/renewals', { f: 'lost' }) }),
  ])}
  ${card('Renewals by status', statusBars(r.by_status, 'renewal'))}`,
};

function overview(d, alerts) {
  const { orders: o, purchase: p, projects: pr, service: s, accounts: a, renewals: r } = d;
  const tiles = [
    o && stat('Total PO value', moneyShort(o.po_value), { sub: `${n(o.po_count)} POs`, href: '?tab=orders' }),
    (o || a) && stat('Pending billing', moneyShort((o ?? a).pending_billing), { sub: `${n((o ?? a).pending_billing_count)} POs`, href: '#/billing' }),
    a && stat('Outstanding', moneyShort(a.outstanding), { sub: `${n(a.overdue_count)} overdue · ${moneyShort(a.overdue)}`, t: hot(a.overdue_count, 'red'), href: '?tab=accounts' }),
    p && stat('Purchase pending', n(p.pending_lines), { sub: 'PO lines to buy', href: '?tab=purchase' }),
    p?.margin && stat('Expected margin', moneyShort(p.margin.gross_profit), { sub: `${percent(p.margin.gross_margin_pct)}${p.margin.uncosted?.count ? ` · ${p.margin.uncosted.count} POs awaiting cost` : ''}`, href: '?tab=purchase' }),
    pr && stat('Active projects', n(pr.active), { sub: `${n(pr.delayed)} delayed`, t: hot(pr.delayed, 'red'), href: '?tab=projects' }),
    s && stat('Open tickets', n(s.open), { sub: `${n(s.pm_due)} PM due`, href: '?tab=service' }),
    r && stat('Renewals', n(r.opportunities), { sub: `${moneyShort(r.value)} in 90 days`, href: '?tab=renewals' }),
  ].filter(Boolean);
  return html`${stats(tiles)}
  <div class="grid-2">
    ${card('Needs attention', alerts.length ? html`<div class="alerts">${alerts.slice(0, 6).map(x => html`
      <a class="alert ${x.level}" href="${x.href ?? '#/dashboard'}">${icon(x.level === 'critical' ? 'alert' : x.level === 'warn' ? 'clock' : 'bell', 16)}
        <div><b>${x.title}</b>${x.detail ? html`<span>${x.detail}</span>` : ''}</div></a>`)}</div>` : html`<div class="empty">${icon('check', 28)}<p>All clear — nothing needs attention.</p></div>`)}
    ${a ? card('Billed vs collected', monthly(a.monthly)) : o ? card('PO status', statusBars(o.by_status, 'status')) : pr ? card('Engineer deployment', bars(pr.deployment.map(e => ({ key: e.id, label: e.name, value: e.days, text: `${e.days} d` })), 'No engineers assigned this month', 'engineer')) : ''}
  </div>`;
}

function greeting() {
  const h = new Date().getHours();
  return `Good ${h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening'}, ${session.user?.name?.split(' ')[0] ?? ''}`;
}

async function dashboard(el, _, query) {
  const period = { from: query.from ?? '', to: query.to ?? '' };
  const [data, alerts] = await Promise.all([api.get('/api/dashboard', period), api.get('/api/alerts').catch(() => [])]);
  const list = TABS.filter(([id]) => id === 'overview' || data[id]).map(([id, label]) => ({ id, label }));
  let tab = list.some(t => t.id === query.tab) ? query.tab : 'overview';
  const url = () => `#/dashboard?${new URLSearchParams(Object.entries({ tab, ...period }).filter(([, v]) => v))}`;

  el.innerHTML = String(html`
    ${header({
      title: greeting(),
      subtitle: `${session.company ?? ''} · ${fmtDate(today())}`,
      actions: html`<label class="dash-period"><span class="muted">From</span><input type="date" name="from" value="${period.from}"></label>
        <label class="dash-period"><span class="muted">To</span><input type="date" name="to" value="${period.to}"></label>`,
    })}
    <div data-tabs></div><div data-body class="dash"></div>`);
  const render = () => {
    el.querySelector('[data-tabs]').innerHTML = String(tabs(list, tab));
    el.querySelector('[data-body]').innerHTML = String(tab === 'overview' ? overview(data, alerts) : VIEWS[tab](data[tab]));
  };
  render();
  on(el, 'click', '[data-tab]', (e, b) => { tab = b.dataset.tab; history.replaceState(null, '', url()); render(); });
  on(el, 'click', 'a[href^="?tab="]', (e, a) => { e.preventDefault(); tab = a.getAttribute('href').slice(5); history.replaceState(null, '', url()); render(); scrollTo(0, 0); });
  on(el, 'change', '.dash-period input', (e, i) => { period[i.name] = i.value; location.hash = url().slice(1); });
  // Click a bar / month / customer → its summary opens right below that chart; click again to close.
  on(el, 'click', '[data-drill] [data-key]', async (e, item) => {
    if (e.target.closest('a')) return;
    const chart = item.closest('[data-drill]'), box = chart.nextElementSibling;
    const wasOpen = item.classList.contains('on');
    chart.querySelectorAll('.on').forEach(x => { x.classList.remove('on'); x.setAttribute('aria-expanded', 'false'); });
    if (wasOpen) { box.hidden = true; return; }
    item.classList.add('on'); item.setAttribute('aria-expanded', 'true');
    box.hidden = false; box.innerHTML = String(loading());
    const token = (box.dataset.token = Math.random());
    try {
      const out = await DRILL[chart.dataset.drill](item.dataset.key, data);
      if (box.dataset.token != token) return; // a newer click won
      box.innerHTML = String(out);
      if (!reducedMotion()) { const { easing, duration } = spring(0.35); box.animate([{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], { duration, easing }); }
      if (box.getBoundingClientRect().bottom > innerHeight) box.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
    } catch (x) { box.innerHTML = String(errorBox(x)); }
  });
}

export default {
  id: 'dashboard',
  nav: [{ path: '/dashboard', label: 'Dashboard', icon: 'home', group: 'Overview', order: 0 }],
  routes: { '/dashboard': dashboard },
};
