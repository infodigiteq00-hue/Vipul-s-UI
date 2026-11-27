// Modules 19–23: service contracts, PM schedule, tickets, warranty tracker, service history.
import { api } from '../core/api.js';
import { html, raw, on, icon, header, card, table, cols, btn, badge, stat, stats, tabs, kv, empty, toast, fail, sheet, go, fmtDate, number, daysUntil } from '../core/ui.js';
import { crudPage, editRecord, allowed } from '../core/form.js';
import { today, addDays, addMonths } from '/shared/format.js';

const left = d => (d == null ? '—' : d < 0 ? 'Expired' : `${number(d)} days`);
const leftTone = d => (d == null ? '' : d < 0 ? 'red' : d <= 90 ? 'orange' : 'green');
const leftCell = d => (d != null && d < 0 ? badge('Expired') : left(d));
const STAGE_TONE = { 'Internal alert': 'gray', 'Sales/Accounts alert': 'blue', 'Renewal follow-up': 'orange', 'High priority renewal': 'red', Expired: 'red' };
const ACTIVE = 'Open,Assigned,In Progress';
const VISIT_KEYS = ['scheduled_date', 'engineer_id', 'done_date', 'status', 'report', 'photos', 'service_report'];
const visitLabel = v => `${v.year_no ? `Year ${v.year_no} · ` : ''}PM Visit ${v.visit_no ?? ''}`;
const visitStatus = v => (v.status === 'Scheduled' && v.scheduled_date < today() ? 'Overdue' : v.status);
const openVisit = (v, onSaved) => editRecord('pm_visits', v.id, { title: `${v._ref?.customer_id ?? v.code} · ${visitLabel(v)}`, keys: VISIT_KEYS, onSaved });

// ---------- Module 22: history table + totals, exactly like the spec
const HISTORY_COLS = [
  { key: 'date', label: 'Date', type: 'date' },
  { key: 'type', label: 'Type' },
  { key: 'engineer', label: 'Engineer' },
  { key: 'activity', label: 'Issue / Activity' },
  { key: 'status', label: 'Status', type: 'enum' },
  { key: 'ref', label: 'Ref' },
];
const summary = t => `Total Visits ${t.visits} · Preventive ${t.pm} · Troubleshooting ${t.troubleshooting} · Engineers: ${t.engineers.join(', ') || '—'}`;
const historyTable = h => table(h.rows, HISTORY_COLS, { href: r => r.href, empty: 'No service visits recorded yet' });

function fromOrder(options) {
  const s = sheet({
    title: 'Create from project',
    body: html`<form class="form"><div class="form-grid"><label class="field full"><span class="lbl">Project</span>
      <select name="order" required>${options.map(o => html`<option value="${o.id}">${o.label} · ${o.code}</option>`)}</select>
      <small>Customer, site, installation date and warranty / AMC periods come from the project. The PM schedule is created automatically.</small></label></div></form>`,
    footer: html`<span class="grow"></span>${btn('Cancel', { act: 'close-sheet' })}${btn('Create', { act: 'create', kind: 'primary', icon: 'check' })}`,
  });
  on(s.el, 'click', '[data-act=create]', async () => {
    const id = s.el.querySelector('select').value;
    if (!id) return;
    try { const c = await api.post(`/api/service/contracts/from-order/${id}`); toast(`${c.code} ready`); s.close(); go(`/service/${c.id}`); } catch (x) { fail(x); }
  });
}

function contracts(el) {
  crudPage(el, 'service_contracts', {
    title: 'Service Contracts',
    subtitle: 'Warranty, AMC and support after the project is completed.',
    keys: ['code', 'customer_id', 'order_id', 'warranty_end', { key: 'warranty_days_left', fmt: leftCell }, 'amc_end', { key: 'amc_days_left', fmt: leftCell }, 'pm_per_year', 'status'],
    href: r => `#/service/${r.id}`,
    actions: allowed('service_contracts') ? btn('Create from project', { act: 'from-order', icon: 'folder' }) : '',
  });
  on(el, 'click', '[data-act=from-order]', async () => { try { fromOrder(await api.options('orders')); } catch (x) { fail(x); } });
}

async function contract(el, { id }) {
  let c, visits;
  async function render() {
    c = await api.one('service_contracts', id);
    const [v, { rows: tix }, hist] = await Promise.all([
      api.list('pm_visits', { contract_id: id, limit: 500 }),
      api.list('tickets', c.order_id ? { order_id: c.order_id, limit: 500 } : { contract_id: id, limit: 500 }),
      api.get('/api/service/history', c.order_id ? { order_id: c.order_id } : { customer_id: c.customer_id }),
    ]);
    visits = v.rows;
    const done = visits.filter(x => x.status === 'Completed').length;
    const next = visits.find(x => x.status === 'Scheduled');
    const years = [...new Set(visits.map(x => x.year_no))];
    el.innerHTML = String(html`
      ${header({
        title: c._ref?.order_id ?? c._ref?.customer_id ?? c.code,
        subtitle: `${c.code} · ${c._ref?.customer_id ?? ''} · ${c.status ?? ''}`,
        back: '#/service',
        actions: html`${c.order_id ? btn('Project', { href: `#/project/${c.order_id}`, icon: 'folder' }) : ''}
          ${allowed('service_contracts') ? btn('Edit', { act: 'edit', icon: 'edit' }) : ''}
          ${allowed('tickets') ? btn('New ticket', { act: 'new-ticket', icon: 'plus', kind: 'primary' }) : ''}`,
      })}
      ${stats([
        stat('Warranty Remaining', left(c.warranty_days_left), { sub: c.warranty_end ? `Ends ${fmtDate(c.warranty_end)}` : 'No warranty period', t: leftTone(c.warranty_days_left) }),
        stat('AMC Remaining', left(c.amc_days_left), { sub: c.amc_end ? `${fmtDate(c.amc_start)} – ${fmtDate(c.amc_end)}` : 'No AMC', t: leftTone(c.amc_days_left) }),
        stat('PM Visits Done', `${done} / ${visits.length}`, { sub: next ? `Next ${fmtDate(next.scheduled_date)}` : 'Nothing scheduled' }),
        stat('Open Tickets', tix.filter(x => !/Resolved|Closed/.test(x.status)).length, { href: '#/tickets' }),
      ])}
      ${card('Contract', kv('service_contracts', c, ['customer_id', 'order_id', 'site', 'installation_date', 'warranty_months', 'warranty_start', 'warranty_end',
        'amc_months', 'amc_start', 'amc_end', 'pm_per_year', 'assigned_team', 'status', 'entitlement']))}
      ${card('Preventive Maintenance', visits.length ? html`<div class="pm-years">${years.map(y => html`<section>
          <h3>${y == null ? 'Additional visits' : `Year ${y}`}</h3>
          <ul class="pm-list">${visits.filter(x => x.year_no === y).map(x => html`<li><button type="button" data-act="visit" data-id="${x.id}">
            <span><b>PM Visit ${x.visit_no ?? ''}</b><small>${fmtDate(x.done_date ?? x.scheduled_date)}${x._ref?.engineer_id ? ` · ${x._ref.engineer_id}` : ''}</small></span>
            ${badge(visitStatus(x))}</button></li>`)}</ul></section>`)}</div>`
        : empty('No PM schedule — set Preventive Visits / Year and a warranty or AMC period.'),
        { actions: allowed('pm_visits') ? btn('Add visit', { act: 'add-visit', icon: 'plus', kind: 'plain' }) : '' })}
      ${card('Service Tickets', table(tix, cols('tickets', ['code', 'complaint_date', 'equipment', 'issue', 'priority', 'engineer_id', 'visit_date', 'status']), { onRow: 'ticket', empty: 'No tickets raised' }))}
      ${card('Service History', html`<p class="muted">${summary(hist.totals)}</p>${historyTable(hist)}`, { actions: btn('Full history', { href: `#/service-history?${c.order_id ? `order_id=${c.order_id}&` : ''}customer_id=${c.customer_id}`, kind: 'plain' }) })}`);
  }
  on(el, 'click', '[data-act=visit]', (e, b) => openVisit(visits.find(v => v.id === +b.dataset.id), render));
  on(el, 'click', '[data-act=add-visit]', () => editRecord('pm_visits', null, { fixed: { contract_id: +id }, defaults: { scheduled_date: today() }, keys: ['year_no', 'visit_no', ...VISIT_KEYS], onSaved: render }));
  on(el, 'click', 'tr[data-act=ticket]', (e, tr) => editRecord('tickets', +tr.dataset.id, { onSaved: render }));
  on(el, 'click', '[data-act=new-ticket]', () => editRecord('tickets', null, {
    fixed: { customer_id: c.customer_id, contract_id: c.id, ...(c.order_id ? { order_id: c.order_id } : {}) },
    defaults: { site: c.site, complaint_date: today() }, onSaved: render,
  }));
  on(el, 'click', '[data-act=edit]', () => editRecord('service_contracts', +id, { onSaved: r => (r ? render() : go('/service')) }));
  await render();
}

async function pmBoard(el) {
  const t = today(), monthEnd = addDays(addMonths(t.slice(0, 8) + '01', 1), -1);
  let rows = [], tab;
  const columns = cols('pm_visits', ['scheduled_date', 'customer_id', 'order_id',
    { key: 'visit_no', label: 'Visit', align: '', fmt: (_, r) => visitLabel(r) }, 'engineer_id',
    { key: 'status', label: 'Due', fmt: (_, r) => { const d = daysUntil(r.scheduled_date); return d < 0 ? badge(`${-d} days overdue`, 'red') : d === 0 ? badge('Today', 'orange') : `in ${d} days`; } }]);
  const draw = () => {
    const g = {
      overdue: rows.filter(v => v.scheduled_date < t),
      month: rows.filter(v => v.scheduled_date >= t && v.scheduled_date <= monthEnd),
      upcoming: rows.filter(v => v.scheduled_date > monthEnd),
    };
    tab ??= g.overdue.length ? 'overdue' : 'month';
    el.innerHTML = String(html`${header({ title: 'PM Schedule', subtitle: 'Preventive maintenance visits across every service contract. Open a visit to record it as done.',
      actions: allowed('pm_visits') ? btn('Add PM visit', { act: 'new-visit', icon: 'plus', kind: 'primary' }) : '' })}
      ${tabs([{ id: 'overdue', label: 'Overdue', count: g.overdue.length }, { id: 'month', label: 'Due this month', count: g.month.length }, { id: 'upcoming', label: 'Upcoming', count: g.upcoming.length }], tab)}
      ${table(g[tab], columns, { onRow: 'visit', empty: tab === 'overdue' ? 'No overdue visits' : 'No visits in this period' })}`);
  };
  const load = async () => { rows = (await api.list('pm_visits', { status: 'Scheduled', limit: 2000 })).rows; draw(); };
  on(el, 'click', '[data-tab]', (e, b) => { tab = b.dataset.tab; draw(); });
  on(el, 'click', 'tr[data-act=visit]', (e, tr) => openVisit(rows.find(v => v.id === +tr.dataset.id), load));
  on(el, 'click', '[data-act=new-visit]', () => editRecord('pm_visits', null, { defaults: { scheduled_date: today() }, onSaved: load }));
  await load();
}

async function ticketList(el, _, query) {
  let status = query.status ?? ACTIVE, priority = query.priority ?? '', q = '', timer;
  el.innerHTML = String(html`${header({ title: 'Service Tickets', subtitle: 'Troubleshooting and service requests — unlimited per customer.',
    actions: allowed('tickets') ? btn('New Ticket', { act: 'new', icon: 'plus', kind: 'primary' }) : '' })}
    ${tabs([{ id: ACTIVE, label: 'Active' }, { id: 'Resolved', label: 'Resolved' }, { id: 'Closed', label: 'Closed' }, { id: '', label: 'All' }], status)}
    <div class="toolbar"><label class="search">${icon('search', 15)}<input type="search" placeholder="Search tickets" data-search></label>
      <select data-priority class="svc-filter"><option value="">All priorities</option>${['Critical', 'High', 'Medium', 'Low'].map(p => html`<option ${raw(p === priority ? 'selected' : '')}>${p}</option>`)}</select>
      <span class="grow"></span><span class="muted" data-count></span></div>
    <div data-list></div>`);
  const list = el.querySelector('[data-list]');
  async function reload() {
    try {
      const { rows, total } = await api.list('tickets', { status, priority, q, limit: 500 });
      list.innerHTML = String(table(rows, cols('tickets', ['code', 'complaint_date', 'customer_id', 'order_id', 'equipment', 'issue', 'priority', 'engineer_id', 'status']), { onRow: 'edit', empty: q ? 'No matches' : 'No tickets here' }));
      el.querySelector('[data-count]').textContent = `${total} ticket${total === 1 ? '' : 's'}`;
    } catch (x) { fail(x); }
  }
  on(el, 'click', '[data-tab]', (e, b) => { status = b.dataset.tab; el.querySelectorAll('[data-tab]').forEach(x => x.classList.toggle('on', x === b)); reload(); });
  el.querySelector('[data-priority]').addEventListener('change', e => { priority = e.target.value; reload(); });
  el.querySelector('[data-search]').addEventListener('input', e => { clearTimeout(timer); timer = setTimeout(() => { q = e.target.value.trim(); reload(); }, 160); });
  on(el, 'click', '[data-act=new]', () => editRecord('tickets', null, { defaults: { complaint_date: today() }, onSaved: reload }));
  on(el, 'click', 'tr[data-act=edit]', (e, tr) => editRecord('tickets', +tr.dataset.id, { onSaved: reload }));
  await reload();
  if (query.id) editRecord('tickets', +query.id, { onSaved: reload });
}

async function warranty(el) {
  const { rows, thresholds } = await api.get('/api/service/warranty');
  const max = Math.max(...thresholds);
  let tab = 'expiring';
  const pick = { expiring: r => r.days_left >= 0 && r.days_left <= max, active: r => r.days_left >= 0, expired: r => r.days_left < 0 };
  const count = s => rows.filter(r => r.stage === s).length;
  const columns = [
    { key: 'kind', label: 'Type' }, { key: 'item', label: 'Product / Service' }, { key: 'serial', label: 'Serial' },
    { key: 'customer', label: 'Customer' }, { key: 'project', label: 'Project' },
    { key: 'start', label: 'Start', type: 'date' }, { key: 'end', label: 'End', type: 'date' },
    { key: 'days_left', label: 'Remaining', align: 'right', fmt: leftCell },
    { key: 'stage', label: 'Alert', fmt: v => (v ? badge(v, STAGE_TONE[v]) : '') },
  ];
  const draw = () => {
    el.innerHTML = String(html`${header({ title: 'Warranty', subtitle: `Remaining warranty and AMC for every product and project. Alerts at ${thresholds.join(' · ')} days (Admin → Settings).` })}
      ${stats(['Internal alert', 'Sales/Accounts alert', 'Renewal follow-up', 'High priority renewal', 'Expired'].map(s => stat(s, count(s), { t: s === 'Expired' || s.startsWith('High') ? (count(s) ? 'red' : '') : '' })))}
      ${tabs([{ id: 'expiring', label: `Next ${max} days`, count: rows.filter(pick.expiring).length }, { id: 'active', label: 'In warranty', count: rows.filter(pick.active).length }, { id: 'expired', label: 'Expired', count: rows.filter(pick.expired).length }], tab)}
      ${table(rows.filter(pick[tab]), columns, { href: r => r.href, empty: 'Nothing here' })}`);
  };
  on(el, 'click', '[data-tab]', (e, b) => { tab = b.dataset.tab; draw(); });
  draw();
}

async function history(el, _, query) {
  const { customer_id = '', order_id = '' } = query;
  const [customers, orders] = await Promise.all([api.options('customers'), customer_id ? api.options('orders', { customer_id }) : api.options('orders')]);
  const h = customer_id || order_id ? await api.get('/api/service/history', { customer_id, order_id }) : null;
  const name = (order_id && orders.find(o => String(o.id) === order_id)?.label) || (customer_id && customers.find(o => String(o.id) === customer_id)?.label);
  el.innerHTML = String(html`${header({ title: name ? `${name} — Service History` : 'Service History',
    subtitle: 'Every preventive and troubleshooting visit, and the engineers deployed.', actions: h ? btn('Print', { act: 'print', icon: 'print' }) : '' })}
    <div class="toolbar no-print">
      <select data-pick="customer_id" class="svc-filter"><option value="">Choose customer…</option>${customers.map(o => html`<option value="${o.id}" ${raw(String(o.id) === customer_id ? 'selected' : '')}>${o.label}</option>`)}</select>
      <select data-pick="order_id" class="svc-filter"><option value="">All projects</option>${orders.map(o => html`<option value="${o.id}" ${raw(String(o.id) === order_id ? 'selected' : '')}>${o.label} · ${o.code}</option>`)}</select>
    </div>
    ${h ? html`${stats([
        stat('Total Visits', h.totals.visits),
        stat('Preventive Maintenance', h.totals.pm),
        stat('Troubleshooting', h.totals.troubleshooting),
        stat('Engineers Deployed', h.totals.engineers.length, { sub: h.totals.engineers.join(', ') || '—' }),
      ])}${card('', historyTable(h))}<p class="muted">${summary(h.totals)}</p>`
    : empty('Choose a customer or project to see its complete service history.')}`);
  on(el, 'change', '[data-pick]', (e, s) => {
    const next = { customer_id, order_id, [s.dataset.pick]: s.value };
    if (s.dataset.pick === 'customer_id') next.order_id = '';
    go(`/service-history?${new URLSearchParams(Object.entries(next).filter(([, v]) => v))}`);
  });
  on(el, 'click', '[data-act=print]', () => print());
}

export default {
  id: 'service',
  nav: [
    { path: '/service', label: 'Service Contracts', icon: 'shield', group: 'Service', order: 10 },
    { path: '/pm', label: 'PM Schedule', icon: 'calendar', group: 'Service', order: 20 },
    { path: '/tickets', label: 'Service Tickets', icon: 'wrench', group: 'Service', order: 30 },
    { path: '/warranty', label: 'Warranty', icon: 'clock', group: 'Service', order: 40 },
    { path: '/service-history', label: 'Service History', icon: 'history', group: 'Service', order: 50 },
  ],
  routes: {
    '/service': contracts,
    '/service/:id': contract,
    '/pm': pmBoard,
    '/tickets': ticketList,
    '/warranty': warranty,
    '/service-history': history,
  },
};
