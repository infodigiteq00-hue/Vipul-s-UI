// Modules 15–17 — installation report & customer sign-off, handover documents, installation invoice request (PM → Accounts).
import { api } from '../core/api.js';
import { html, esc, on, header, card, table, cols, btn, badge, tabs, kv, empty, toast, fail, fmtDate, fmtDateTime, icon, entities, go } from '../core/ui.js';
import { crudPage, editRecord, attachments, session, allowed } from '../core/form.js';
import { HANDOVER_DOCS, SIGNED_OFF, INVOICE_REQUEST_STATUS, invoiceMessage } from '/shared/entities/completion.js';

const STAGES = [
  { id: 'report', label: 'Report' },
  { id: 'signoff', label: 'Sign-off' },
  { id: 'handover', label: 'Handover' },
  { id: 'invoice', label: 'Invoice request' },
];
const isAdmin = () => session.user.role === 'admin';
/** Non-admins never see the override switch (server would refuse it anyway). */
const reportKeys = () => Object.keys(entities.installation_reports.fields).filter(k => isAdmin() || !['override', 'override_reason'].includes(k));

async function board(el, _, query) {
  const { rows } = await api.get('/api/completion');
  let tab = query.tab ?? 'report';
  const columns = cols('orders', [
    'code',
    { key: 'project_name', fmt: (v, r) => html`<strong>${v}</strong><div class="muted">${r.customer ?? ''}</div>` },
    'po_number',
    'actual_completion',
    { key: 'report_status', label: 'Report', fmt: v => badge(v ?? 'No report', v ? undefined : 'gray') },
    'handover_status',
    { key: 'request_status', label: 'Invoice Request', fmt: v => badge(v ?? 'Not sent', v ? undefined : 'gray') },
  ]);
  // One next-step button per row, depending on the tab: register it right from the board.
  const NEXT = {
    report: ['Create report', 'plus'], signoff: ['Register sign-off', 'seal'], invoice: ['Send to Accounts', 'bell'],
    handover: ['Handover', 'check'],
  };
  const actionCol = () => ({ key: 'id', label: '', align: 'right', fmt: (id, r) => {
    const [label, ic] = r.handover_status === 'Handover Submitted' && tab === 'handover' ? ['Complete handover', 'check'] : r.handover_status === 'Handover Pending' && tab === 'handover' ? ['Submit handover', 'check'] : NEXT[tab];
    return allowed(tab === 'invoice' ? 'invoice_requests' : tab === 'handover' ? 'orders' : 'installation_reports')
      ? btn(label, { act: 'board', icon: ic, kind: 'secondary', attrs: `data-do="${tab}" data-id="${id}"` }) : ''; } });
  const render = () => {
    el.innerHTML = String(html`
      ${header({ title: 'Sign-off & Handover', subtitle: 'Installation projects waiting on a report, customer sign-off, handover documents or the invoice request to Accounts.' })}
      ${tabs(STAGES.map(s => ({ ...s, count: rows.filter(r => r.needs.includes(s.id)).length })), tab)}
      ${table(rows.filter(r => r.needs.includes(tab)), [...columns, actionCol()], { href: r => `#/completion/${r.id}`, empty: 'Nothing waiting at this stage' })}`);
  };
  on(el, 'click', '[data-tab]', (_, b) => { tab = b.dataset.tab; render(); history.replaceState(null, '', `#/completion?tab=${tab}`); });
  on(el, 'click', '[data-act=board]', async (_, b) => {
    const id = +b.dataset.id, what = b.dataset.do, row = rows.find(r => r.id === id);
    try {
      if (what === 'report' || what === 'signoff') return go(`/completion/${id}?do=${what}`);
      if (what === 'handover') {
        const status = row.handover_status === 'Handover Submitted' ? 'Handover Completed' : 'Handover Submitted';
        try { await api.put(`/api/completion/${id}/handover`, { status }); toast(status); return dispatchEvent(new HashChangeEvent('hashchange')); }
        catch (x) { fail(x); return go(`/completion/${id}`); } // usually “upload a document first”
      }
      await api.post(`/api/completion/${id}/invoice-request`, {}); toast('Accounts notified'); dispatchEvent(new HashChangeEvent('hashchange'));
    } catch (x) { fail(x); }
  });
  render();
}

async function detail(el, { orderId }, query = {}) {
  let d;
  const reload = async () => { d = await api.get(`/api/completion/${orderId}`); render(); };
  const render = () => {
    const { order: o, report: r, draft, requests } = d;
    const done = SIGNED_OFF.includes(r?.status);
    const write = allowed('installation_reports');
    const open = requests.find(q => q.status !== 'Invoice Submitted to Customer');
    const hs = o.handover_status;
    el.innerHTML = String(html`
      ${header({
        title: o.project_name,
        subtitle: `${o.code} · ${draft.customer ?? ''} · PO ${o.po_number}`,
        back: `#/orders/${o.id}`,
        actions: r ? btn('Installation report', { href: `#/completion/${o.id}/report`, icon: 'print' }) : '',
      })}
      ${card(r ? html`Installation Report <span class="muted">${r.code}</span>` : 'Installation Report', r ? html`
        ${done ? '' : html`<p class="muted cmp-note">${icon('alert', 15)} The project isn’t fully completed until the customer signs this report${isAdmin() ? ' or you override it' : ' (or management overrides)'}.</p>`}
        ${kv('installation_reports', r, ['site', 'completion_date', 'customer_rep', 'signed_at', 'engineers', 'scope', 'work_completed', 'material_installed', 'customer_remarks', ...(r.status === 'Overridden' ? ['override_reason'] : [])])}`
        : empty('No installation report yet. Start one from the project data — customer, site, scope, material and engineers are filled in for you.',
          write ? btn('Create report', { act: 'new-report', icon: 'plus', kind: 'primary' }) : ''), {
        actions: r ? html`${badge(r.status)}
          ${write ? btn('Edit', { act: 'edit-report', icon: 'edit', kind: 'plain' }) : ''}
          ${write && r.status === 'Draft' ? btn('Send for sign-off', { act: 'send', icon: 'clock' }) : ''}
          ${write && !done ? btn('Customer sign-off', { act: 'sign', icon: 'seal', kind: 'primary' }) : ''}
          ${isAdmin() && !done ? btn('Override', { act: 'override', icon: 'shield', kind: 'danger' }) : ''}` : '',
      })}
      <div class="grid-2">
        ${card('Handover Documents', html`
          <div class="cmp-docs">${Object.entries(HANDOVER_DOCS).map(([k]) => html`<div data-slot="${k}"></div>`)}</div>
          ${allowed('orders') ? html`<div class="actions cmp-foot">
            ${hs === 'Not Applicable' || !hs ? html`<span class="muted">Handover opens after customer sign-off.</span>` : ''}
            ${hs === 'Handover Pending' ? btn('Submit handover', { act: 'handover', attrs: 'data-status="Handover Submitted"', kind: 'primary', icon: 'check' }) : ''}
            ${hs === 'Handover Submitted' ? html`${btn('Back to pending', { act: 'handover', attrs: 'data-status="Handover Pending"', kind: 'plain' })}
              ${btn('Mark handover completed', { act: 'handover', attrs: 'data-status="Handover Completed"', kind: 'primary', icon: 'check' })}` : ''}
          </div>` : ''}`, { actions: badge(hs ?? 'Not Applicable') })}
        ${card('Installation Invoice', html`
          ${!open && allowed('invoice_requests') ? (done ? html`<form class="form" data-request>
              <label class="field"><span class="lbl">Confirmation to Accounts</span>
                <textarea name="message" rows="3">${invoiceMessage(o.project_name, r.status === 'Overridden')}</textarea></label>
              <div class="actions cmp-foot">${btn('Send to Accounts', { act: 'request', icon: 'bell', kind: 'primary' })}</div></form>`
            : html`<p class="muted">Available once the customer signs the installation report (or management overrides).</p>`) : ''}
          ${requests.length ? html`<ol class="timeline cmp-trail">${requests.map(q => html`
            <li class="${q.status === 'Invoice Submitted to Customer' ? 'done' : 'active'}">
              <div><b>${q.code}</b> ${badge(q.status)}</div>
              <div class="muted">Confirmed by ${q._ref?.requested_by ?? '—'} · ${fmtDateTime(q.requested_at)}</div>
              ${q.message ? html`<p class="cmp-msg">“${q.message}”</p>` : ''}
              ${q.status_at && q.status_at !== q.requested_at ? html`<div class="muted">${q.status} · ${q._ref?.status_by ?? '—'} · ${fmtDateTime(q.status_at)}</div>` : ''}
              ${q.invoice_id ? html`<div class="muted">Invoice ${q._ref.invoice_id}</div>` : ''}
            </li>`)}</ol>` : ''}`, { actions: open ? badge(open.status) : '' })}
      </div>`);
    for (const [k, label] of Object.entries(HANDOVER_DOCS)) attachments(el.querySelector(`[data-slot="${k}"]`), { entity: 'orders', id: o.id, category: k, label });
  };

  const onSaved = () => reload().catch(fail);
  on(el, 'click', '[data-act=new-report]', () => editRecord('installation_reports', null, { fixed: { order_id: +orderId }, defaults: d.draft, keys: reportKeys(), onSaved }));
  on(el, 'click', '[data-act=edit-report]', () => editRecord('installation_reports', d.report.id, { keys: reportKeys(), onSaved }));
  on(el, 'click', '[data-act=sign]', () => editRecord('installation_reports', d.report.id, {
    title: 'Customer sign-off', keys: ['customer_rep', 'customer_remarks', 'signed_at', 'signature'], fixed: { signed: 1 }, onSaved,
  }));
  on(el, 'click', '[data-act=override]', () => editRecord('installation_reports', d.report.id, { title: 'Management override', keys: ['override', 'override_reason'], onSaved }));
  on(el, 'click', '[data-act=send]', async () => {
    try { await api.post(`/api/completion/reports/${d.report.id}/send`); toast('Sent for customer sign-off'); onSaved(); } catch (x) { fail(x); }
  });
  on(el, 'click', '[data-act=handover]', async (_, b) => {
    try { await api.put(`/api/completion/${orderId}/handover`, { status: b.dataset.status }); toast(b.dataset.status); onSaved(); } catch (x) { fail(x); }
  });
  on(el, 'click', '[data-act=request]', async () => {
    try {
      await api.post(`/api/completion/${orderId}/invoice-request`, { message: el.querySelector('[data-request]').message.value.trim() || null });
      toast('Accounts notified'); onSaved();
    } catch (x) { fail(x); }
  });
  await reload();
  // Deep link from the board: ?do=report | signoff opens that sheet straight away.
  if (query.do) {
    history.replaceState(null, '', `#/completion/${orderId}`);
    if (query.do === 'report' && !d.report) el.querySelector('[data-act=new-report]')?.click();
    if (query.do === 'signoff') el.querySelector('[data-act=sign]')?.click();
  }
}

async function printable(el, { orderId }) {
  const { order: o, report: r, draft, photos, signature } = await api.get(`/api/completion/${orderId}`);
  const bar = html`<div class="toolbar no-print"><a class="back" href="#/completion/${o.id}">${icon('back', 16)} Back</a><span class="grow"></span>
    ${r ? btn('Print', { act: 'print', icon: 'print', kind: 'primary' }) : ''}</div>`;
  if (!r) { el.innerHTML = String(html`${bar}${empty('No installation report yet')}`); return; }
  const block = (title, body) => (body ? html`<section><h3>${title}</h3><p>${body}</p></section>` : '');
  const engineers = String(r.engineers ?? '').split(',').map(s => s.trim()).filter(Boolean);
  el.innerHTML = String(html`${bar}
    <article class="cmp-doc">
      <header class="cmp-doc-head">
        <div><b>${session.company}</b><h1>Installation Completion Report</h1></div>
        <div class="cmp-doc-ref"><b>${r.code}</b><span>${badge(r.status)}</span></div>
      </header>
      <dl class="cmp-doc-grid">
        <div><dt>Customer</dt><dd>${draft.customer ?? '—'}</dd></div>
        <div><dt>Project</dt><dd>${o.project_name} <span class="muted">${o.code}</span></dd></div>
        <div><dt>Site</dt><dd>${r.site ?? '—'}</dd></div>
        <div><dt>PO Number</dt><dd>${o.po_number}</dd></div>
        <div><dt>Completion Date</dt><dd>${fmtDate(r.completion_date)}</dd></div>
        <div><dt>Engineers</dt><dd>${engineers.length ? html`<ul>${engineers.map(n => html`<li>${n}</li>`)}</ul>` : '—'}</dd></div>
      </dl>
      ${block('Scope', r.scope)}
      ${block('Work Completed', r.work_completed)}
      <section><h3>Material Installed</h3>
        ${draft.items.length ? html`<table class="cmp-table"><thead><tr><th>Item</th><th>Description</th><th class="right">Qty</th><th>Serial Numbers</th></tr></thead>
          <tbody>${draft.items.map(i => html`<tr><td>${i.item}</td><td>${i.description ?? ''}</td><td class="right">${+i.qty} ${i.unit ?? ''}</td><td>${i.serials.join(', ')}</td></tr>`)}</tbody></table>` : ''}
        ${r.material_installed && !draft.items.length ? html`<p>${r.material_installed}</p>` : ''}
      </section>
      ${block('Customer Remarks', r.customer_remarks)}
      ${photos.length ? html`<section><h3>Photos</h3><div class="cmp-photos">${photos.filter(p => /^image\//.test(p.mime)).map(p => html`<img src="${api.fileUrl(p.id)}" alt="${p.name}">`)}</div></section>` : ''}
      <section class="cmp-sign">
        <div><dt>Customer Representative</dt><dd>${r.customer_rep ?? '—'}</dd></div>
        <div><dt>Signature</dt><dd>${signature ? html`<img src="${api.fileUrl(signature.id)}" alt="Customer signature">` : html`<span class="cmp-line"></span>`}</dd></div>
        <div><dt>Signed On</dt><dd>${fmtDate(r.signed_at)}</dd></div>
      </section>
      ${r.status === 'Overridden' ? html`<p class="cmp-override"><b>Management override:</b> ${r.override_reason}</p>` : ''}
    </article>`);
  on(el, 'click', '[data-act=print]', () => window.print());
}

function requestsPage(el) {
  const status = (v, r) => (allowed('invoice_requests')
    ? html`<select data-status="${r.id}">${INVOICE_REQUEST_STATUS.map(s => html`<option ${s === v ? 'selected' : ''}>${s}</option>`)}</select>`
    : badge(v));
  const page = crudPage(el, 'invoice_requests', {
    title: 'Invoice Requests',
    subtitle: 'Installation invoice confirmations from Project Managers. Update the status as the invoice moves; click a row to link the invoice.',
    keys: ['code', 'order_id', 'requested_by', 'requested_at', { key: 'status', fmt: status }, 'invoice_id', 'status_at'],
  });
  // Selects live inside clickable rows: keep the click from opening the sheet.
  el.addEventListener('click', e => { if (e.target.closest('select[data-status]')) e.stopPropagation(); }, true);
  on(el, 'change', 'select[data-status]', async (_, s) => {
    try { await api.save('invoice_requests', { id: +s.dataset.status, status: s.value }); toast(s.value); } catch (x) { fail(x); }
    page.reload();
  });
}

export default {
  id: 'completion',
  nav: [
    { path: '/completion', label: 'Sign-off & Handover', icon: 'seal', group: 'Projects', order: 40 },
    { path: '/invoice-requests', label: 'Invoice Requests', icon: 'bell', group: 'Accounts', order: 5 },
  ],
  routes: {
    '/completion': board,
    '/completion/:orderId': detail,
    '/completion/:orderId/report': printable,
    '/invoice-requests': requestsPage,
  },
};
