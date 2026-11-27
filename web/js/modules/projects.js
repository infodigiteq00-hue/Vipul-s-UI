// Module 12 project plan, 13 engineer daily reports, 14 planned vs actual completion; engineer home (My Work).
import { api } from '../core/api.js';
import { html, on, header, card, table, cols, btn, badge, stat, stats, tabs, progress, sheet, toast, fail, fmtDate, go } from '../core/ui.js';
import { crudPage, editRecord, session, allowed } from '../core/form.js';
import { DELAY_REASONS } from '/shared/entities/sales.js';
import { variance } from '/shared/entities/projects.js';
import { today } from '/shared/format.js';

const isEngineer = () => session.user.role === 'engineer';
const mine = () => (isEngineer() ? { engineer_id: session.user.id } : {});
const pct = v => html`<div class="pj-progress">${progress(v)}<span>${v}%</span></div>`;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** New daily report: today, own engineer, optionally prefilled from a plan day. */
const newReport = (day, onSaved) => editRecord('daily_reports', null, {
  fixed: mine(),
  defaults: { date: today(), ...(day ? { order_id: day.order_id, plan_day_id: day.id, work_assigned: day.planned_work } : {}) },
  onSaved,
});

// ---------- /projects
const LIST = [
  { key: 'code', label: 'No.' },
  { key: 'project_name', label: 'Project', fmt: (v, r) => html`<b>${v}</b><div class="muted">${r.customer ?? ''}${r.project_location ? ` · ${r.project_location}` : ''}</div>` },
  { key: 'planned_completion', label: 'Planned', type: 'date' },
  { key: 'actual_completion', label: 'Actual', type: 'date' },
  { key: 'progress', label: 'Progress', fmt: pct },
  { key: 'engineers', label: 'Engineers', fmt: v => (v.length ? v.join(', ') : '—') },
  { key: 'last_report', label: 'Last Report', type: 'date' },
  { key: 'variance', label: 'Status', fmt: v => badge(v.label, v.tone) },
];

async function projects(el, _, query) {
  const { rows } = await api.get('/api/projects');
  const sets = {
    active: rows.filter(r => !r.actual_completion),
    delayed: rows.filter(r => r.variance.days > 0),
    completed: rows.filter(r => r.actual_completion),
    all: rows,
  };
  const week = sets.active.filter(r => r.variance.days != null && r.variance.days <= 0 && r.variance.days >= -7);
  const tab = sets[query.tab] ? query.tab : 'active';
  el.innerHTML = String(html`
    ${header({ title: 'Projects', subtitle: 'Installation projects — day-wise plan, daily progress and planned vs actual completion.',
      actions: allowed('orders') ? btn('New project', { act: 'new-project', icon: 'plus', kind: 'primary' }) : '' })}
    ${stats([
      stat('Active', sets.active.length, { href: '#/projects' }),
      stat('Due this week', week.length, { t: week.length ? 'orange' : '' }),
      stat('Delayed', sets.delayed.length, { t: sets.delayed.length ? 'red' : '', href: '#/projects?tab=delayed' }),
      stat('Completed', sets.completed.length, { t: 'green', href: '#/projects?tab=completed' }),
    ])}
    <div class="toolbar">${tabs(Object.keys(sets).map(id => ({ id, label: id[0].toUpperCase() + id.slice(1), count: sets[id].length })), tab)}</div>
    ${table(sets[tab], LIST, { href: r => `#/projects/${r.id}`, empty: 'No installation projects here' })}`);
  on(el, 'click', '[data-tab]', (e, b) => { location.hash = `/projects?tab=${b.dataset.tab}`; });
  // A project is a customer PO that needs installation — creating one starts that PO, then jumps to its plan.
  on(el, 'click', '[data-act=new-project]', () => editRecord('orders', null, { title: 'New project', defaults: { project_type: 'Supply + Installation' }, onSaved: r => r && go(`/projects/${r.id}`) }));
}

// ---------- /projects/:orderId
const DAYS = cols('plan_days', [
  'date',
  { key: 'day_no', fmt: v => `Day ${v}` },
  'engineer_id', 'planned_work',
  { key: 'actual_work', fmt: (v, r) => html`${v ?? '—'}${r.progress && r.status !== 'Done' ? html` <span class="muted">· ${r.progress}%</span>` : ''}` },
  'status', 'remarks',
  { key: 'photo_count', label: 'Photos', fmt: v => (v ? plural(v, 'photo') : html`<span class="muted">Upload</span>`) },
]);
const REPORTS = cols('daily_reports', ['date', 'engineer_id', 'work_completed', 'status']);

function completionCard(p, canPlan) {
  const o = p.order, v = p.variance;
  return card('Planned vs actual', html`
    <dl class="kv">
      <div><dt>Planned completion</dt><dd>${fmtDate(o.planned_completion)}</dd></div>
      <div><dt>Actual completion</dt><dd>${fmtDate(o.actual_completion)}</dd></div>
      <div><dt>Variance</dt><dd>${badge(v.label, v.tone)}</dd></div>
      ${o.delay_reason ? html`<div><dt>Reason</dt><dd>${o.delay_reason}</dd></div>` : ''}
      ${o.delay_remark ? html`<div class="full"><dt>Remark</dt><dd>${o.delay_remark}</dd></div>` : ''}
    </dl>
    ${canPlan && o.planned_completion ? html`<form class="form pj-complete" data-completion novalidate><div class="form-grid">
      <label class="field"><span class="lbl">Actual completion<i>*</i></span><input type="date" name="actual_completion" value="${o.actual_completion ?? ''}" required></label>
      <label class="field"><span class="lbl">Variance reason</span><select name="delay_reason"><option value="">—</option>
        ${DELAY_REASONS.map(r => html`<option ${r === o.delay_reason ? 'selected' : ''}>${r}</option>`)}</select></label>
      <label class="field full"><span class="lbl">Remark</span><textarea name="delay_remark" rows="3">${o.delay_remark ?? ''}</textarea>
        <small data-hint>Required when the project finishes early or late; reason required when late.</small></label>
    </div><div class="actions">${btn('Save completion', { act: 'complete', kind: 'primary', icon: 'check' })}</div></form>` : ''}`);
}

async function project(el, { orderId }) {
  const canPlan = !isEngineer();
  let p;
  const render = async () => {
    p = await api.get(`/api/projects/${orderId}`);
    const o = p.order;
    el.innerHTML = String(html`
      ${header({
        title: o.project_name, back: `#/orders/${o.id}`,
        subtitle: [o.code, o._ref?.customer_id, o.project_location].filter(Boolean).join(' · '),
        actions: html`${btn('History', { href: `#/project/${o.id}`, icon: 'history' })}
          ${canPlan && p.installation ? btn(p.plan_days.length ? 'Update plan' : 'Create plan', { act: 'plan', icon: 'calendar', kind: 'primary' }) : ''}`,
      })}
      ${p.installation ? '' : html`<div class="error-box">This PO has no installation scope (project type ${o.project_type}).</div>`}
      ${stats([
        stat('Planned start', fmtDate(o.planned_start), { sub: o.planned_days ? plural(o.planned_days, 'day') : 'No plan yet' }),
        stat('Planned completion', fmtDate(o.planned_completion), { sub: o.actual_completion ? `Actual ${fmtDate(o.actual_completion)}` : '' }),
        stat('Progress', `${p.progress}%`, { sub: `${p.done} of ${plural(p.days, 'day')} done`, t: p.progress >= 100 ? 'green' : '' }),
        stat('Status', p.variance.label, { t: { red: 'red', green: 'green', orange: 'orange', blue: 'blue' }[p.variance.tone], sub: p.engineers.length ? `Engineers: ${p.engineers.join(', ')}` : '' }),
      ])}
      ${card('Daily project activity', table(p.plan_days, DAYS, { onRow: 'day', empty: canPlan ? 'No plan yet — create one to generate Day 1 … Day N.' : 'No plan yet.' }))}
      <div class="grid-2">
        ${completionCard(p, canPlan)}
        ${card('Engineer daily reports', table(p.daily_reports, REPORTS, { onRow: 'report', empty: 'No reports filed yet' }), { actions: btn('New report', { act: 'new-report', icon: 'plus' }) })}
      </div>`);
  };
  await render();

  on(el, 'click', 'tr[data-act=day]', (e, tr) => {
    const day = p.plan_days.find(d => d.id === +tr.dataset.id);
    editRecord('plan_days', day.id, { fixed: { order_id: p.order.id }, title: `Day ${day.day_no} · ${fmtDate(day.date)}`, onSaved: render });
  });
  on(el, 'click', 'tr[data-act=report]', (e, tr) => editRecord('daily_reports', +tr.dataset.id, { fixed: { order_id: p.order.id, ...mine() }, onSaved: render }));
  on(el, 'click', '[data-act=new-report]', () => {
    const day = p.plan_days.find(d => d.date === today());
    editRecord('daily_reports', null, {
      fixed: { order_id: p.order.id, ...mine() },
      defaults: { date: today(), plan_day_id: day?.id, work_assigned: day?.planned_work, location: p.order.project_location },
      onSaved: render,
    });
  });

  on(el, 'click', '[data-act=plan]', async () => {
    const o = p.order;
    let engineers;
    try { engineers = await api.options('users', { role: 'engineer', active: 1 }); } catch (x) { return fail(x); }
    const s = sheet({
      title: p.plan_days.length ? 'Update project plan' : 'Create project plan',
      body: html`<form class="form" novalidate><div class="form-grid">
        <label class="field"><span class="lbl">Planned start<i>*</i></span><input type="date" name="planned_start" value="${o.planned_start ?? today()}" required></label>
        <label class="field"><span class="lbl">Planned days<i>*</i></span><input type="number" name="planned_days" min="1" max="365" step="1" value="${o.planned_days ?? ''}" required></label>
        <label class="field full"><span class="lbl">Default engineer</span><select name="engineer_id"><option value="">—</option>
          ${engineers.map(u => html`<option value="${u.id}">${u.label}</option>`)}</select><small>Assigned to every day that has no engineer yet</small></label>
      </div><p class="muted">Creates Day 1 … Day N from the start date. Existing days keep their work; when shortened, only untouched days beyond N are removed.</p></form>`,
      footer: html`<span class="grow"></span>${btn('Cancel', { act: 'close-sheet' })}${btn('Save plan', { act: 'save-plan', kind: 'primary', icon: 'check' })}`,
    });
    on(s.el, 'click', '[data-act=save-plan]', async () => {
      const f = s.el.querySelector('form');
      if (!f.reportValidity()) return;
      try {
        await api.post(`/api/projects/${o.id}/plan`, { planned_start: f.planned_start.value, planned_days: +f.planned_days.value, engineer_id: f.engineer_id.value || null });
        toast('Plan saved'); s.close(); render();
      } catch (x) { fail(x); }
    });
  });

  // Live variance preview while choosing the actual date.
  on(el, 'input', '[data-completion] [name=actual_completion]', (e, input) => {
    const hint = el.querySelector('[data-completion] [data-hint]');
    if (input.value) hint.textContent = `${variance(p.order.planned_completion, input.value).label}${input.value === p.order.planned_completion ? '' : ' — remark required'}`;
  });
  on(el, 'click', '[data-act=complete]', async () => {
    const f = el.querySelector('[data-completion]');
    if (!f.reportValidity()) return;
    try {
      const r = await api.put(`/api/projects/${p.order.id}/completion`, { actual_completion: f.actual_completion.value, delay_reason: f.delay_reason.value || null, delay_remark: f.delay_remark.value });
      toast(r.variance.label); render();
    } catch (x) { fail(x); }
  });
}

// ---------- /daily-reports
function reports(el, _, query) {
  const scope = isEngineer() && query.scope !== 'all' ? 'mine' : 'all';
  const filters = scope === 'mine' ? { engineer_id: session.user.id } : {};
  const page = crudPage(el, 'daily_reports', {
    title: 'Daily Reports', subtitle: 'Engineer daily activity — work done, pending work, issues and photos.',
    filters, fixed: mine(), newLabel: 'New report',
    keys: ['date', 'engineer_id', 'order_id', 'work_completed', 'status'],
    actions: isEngineer() ? tabs([{ id: 'mine', label: 'Mine' }, { id: 'all', label: 'All' }], scope) : '',
  });
  // crudPage's New has no defaults; this one prefills today + own engineer (stops crudPage's handler).
  el.querySelector('.page-head [data-act=new]')?.addEventListener('click', e => { e.stopPropagation(); newReport(null, page.reload); });
  on(el, 'click', '[data-tab]', (e, b) => { location.hash = `/daily-reports?scope=${b.dataset.tab}`; });
}

// ---------- /my-work
const DAY_LIST = cols('plan_days', [
  'date',
  { key: 'project_name', label: 'Project', fmt: (v, r) => html`<a href="#/projects/${r.order_id}">${v}</a><div class="muted">${r.project_location ?? ''}</div>` },
  { key: 'day_no', fmt: v => `Day ${v}` },
  'planned_work', 'status',
]);

async function myWork(el) {
  let w;
  const render = async () => {
    w = await api.get('/api/projects/my-work');
    const dayCard = (title, rows, emptyMsg) => card(title, table(rows, DAY_LIST, { onRow: 'file', empty: emptyMsg }));
    el.innerHTML = String(html`
      ${header({ title: 'My Work', subtitle: `${fmtDate(today())} · ${session.user.name}`, actions: btn('File daily report', { act: 'file-today', icon: 'plus', kind: 'primary' }) })}
      ${stats([
        stat('Today', w.today.length, { t: w.today.length ? 'blue' : '' }),
        stat('Overdue days', w.overdue.length, { t: w.overdue.length ? 'red' : '' }),
        stat('Upcoming', w.upcoming.length),
        stat('Open tickets', w.tickets.length, { t: w.tickets.length ? 'orange' : '' }),
        stat('PM visits', w.pm_visits.length),
      ])}
      ${dayCard('Today', w.today, 'Nothing assigned for today')}
      ${w.overdue.length ? dayCard('Overdue', w.overdue) : ''}
      ${dayCard('Upcoming', w.upcoming, 'No upcoming assignments')}
      <div class="grid-2">
        ${card('Open tickets', table(w.tickets, cols('tickets', ['code', 'customer_id', 'issue', 'priority', 'status']), { onRow: 'ticket', empty: 'No open tickets' }))}
        ${card('Preventive maintenance', table(w.pm_visits, cols('pm_visits', ['scheduled_date', 'customer_id', 'visit_no', 'status']), { onRow: 'visit', empty: 'No visits scheduled' }))}
      </div>
      ${card('My recent reports', table(w.reports, cols('daily_reports', ['date', 'order_id', 'work_completed', 'status']), { onRow: 'report', empty: 'No reports yet' }))}`);
  };
  await render();
  const day = id => [...w.today, ...w.overdue, ...w.upcoming].find(d => d.id === id);
  on(el, 'click', 'tr[data-act=file]', (e, tr) => newReport(day(+tr.dataset.id), render));
  on(el, 'click', '[data-act=file-today]', () => newReport(w.today.length === 1 ? w.today[0] : null, render));
  on(el, 'click', 'tr[data-act=report]', (e, tr) => editRecord('daily_reports', +tr.dataset.id, { fixed: mine(), onSaved: render }));
  on(el, 'click', 'tr[data-act=ticket]', (e, tr) => editRecord('tickets', +tr.dataset.id, { onSaved: render }));
  on(el, 'click', 'tr[data-act=visit]', (e, tr) => editRecord('pm_visits', +tr.dataset.id, { onSaved: render }));
}

export default {
  id: 'projects',
  nav: [
    { path: '/projects', label: 'Projects', icon: 'hammer', group: 'Projects', order: 10 },
    { path: '/my-work', label: 'My Work', icon: 'clipboard', group: 'Projects', order: 20 },
    { path: '/daily-reports', label: 'Daily Reports', icon: 'calendar', group: 'Projects', order: 30 },
  ],
  routes: {
    '/projects': projects,
    '/projects/:orderId': project,
    '/daily-reports': reports,
    '/my-work': myWork,
  },
};
