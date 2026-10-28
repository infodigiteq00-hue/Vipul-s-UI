// Module 18 — payment follow-up (Accounts): open invoices, follow-up log, payments, expected collections.
import { api } from '../core/api.js';
import { html, esc, on, header, card, table, cols, btn, badge, stat, stats, tabs, kv, empty, loading, errorBox, money, moneyShort, fmtDate, daysUntil, icon } from '../core/ui.js';
import { crudPage, editRecord, allowed } from '../core/form.js';
import { PAYMENT_STATUS } from '/shared/entities/billing.js';
import { today } from '/shared/format.js';

const BUCKETS = { this_week: 'Next 7 days', this_month: 'Next 30 days', later: 'Later', unknown: 'No date promised' };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const total = (rows, k) => rows.reduce((a, r) => a + (+r[k] || 0), 0);

/** Date that turns red once passed (orange on the day). */
const dateDue = v => (v ? html`<span class="${v < today() ? 'acc-late' : v === today() ? 'acc-today' : ''}">${fmtDate(v)}</span>` : '—');
const invoiceCell = (v, r) => html`<strong>${v}</strong><div class="muted acc-sub">${r.customer ?? r.project_name ?? ''}</div>`;
const clip = v => (v ? html`<span class="acc-clip" title="${v}">${v}</span>` : '—');

// Spec table: Invoice | Invoice Date | Amount | Due Date | Days Pending | Status (+ balance, last response, next follow-up)
const FOLLOWUP_COLS = cols('invoices', [
  { key: 'invoice_number', label: 'Invoice', fmt: invoiceCell },
  'invoice_date',
  { key: 'total', label: 'Amount' },
  'balance',
  'due_date',
  { key: 'days_overdue', fmt: v => (v ? html`<span class="acc-late">${v}</span>` : '—') },
  { key: 'payment_status', label: 'Status' },
  { key: 'last_response', label: 'Last Response', fmt: clip },
  { key: 'next_followup_date', label: 'Next Follow-up', fmt: dateDue },
]);
const COLLECTION_COLS = cols('invoices', [
  { key: 'invoice_number', label: 'Invoice', fmt: invoiceCell },
  { key: 'expected_payment_date', label: 'Expected Payment', fmt: dateDue },
  'balance',
  'due_date',
  { key: 'payment_status', label: 'Status' },
  { key: 'last_response', label: 'Last Response', fmt: clip },
]);
const toInvoice = r => `#/accounts/invoice/${r.id}`;

async function followupList(el, _, query) {
  let status = query.status ?? '', q = '', timer;
  const s = await api.get('/api/accounts/summary');
  el.innerHTML = String(html`
    ${header({ title: 'Payment Follow-up', subtitle: 'Every raised invoice lands here and stays until it’s fully paid.' })}
    ${stats([
      stat('Outstanding', moneyShort(s.outstanding.amount), { sub: plural(s.outstanding.count, 'open invoice') }),
      stat('Overdue', moneyShort(s.overdue.amount), { sub: `${plural(s.overdue.count, 'invoice')} past due`, t: s.overdue.count ? 'red' : '' }),
      stat('Due this week', moneyShort(s.due_this_week.amount), { sub: plural(s.due_this_week.count, 'invoice'), t: s.due_this_week.count ? 'orange' : '' }),
      stat('Expected this week', moneyShort(s.expected.this_week), { sub: 'Promised by customers', t: 'green', href: '#/collections' }),
    ])}
    <div data-tabs></div>
    <div class="toolbar"><label class="search">${icon('search', 15)}<input type="search" placeholder="Search invoice, customer, project" data-search></label>
      <span class="grow"></span><span class="muted" data-count></span></div>
    <div data-list>${loading()}</div>`);
  const list = el.querySelector('[data-list]');

  async function load() {
    try {
      const { rows, counts } = await api.get('/api/accounts/followup', { status, q });
      const open = PAYMENT_STATUS.reduce((a, k) => a + (k === 'Fully Paid' ? 0 : counts[k] ?? 0), 0);
      el.querySelector('[data-tabs]').innerHTML = esc(tabs([{ id: '', label: 'All open', count: open }, ...PAYMENT_STATUS.map(k => ({ id: k, label: k, count: counts[k] ?? 0 }))], status));
      el.querySelector('[data-count]').textContent = plural(rows.length, 'invoice');
      list.innerHTML = esc(table(rows, FOLLOWUP_COLS, {
        href: toInvoice,
        empty: q ? 'No matches' : status ? `No “${status}” invoices` : 'No open invoices — everything is paid',
        foot: { invoice_number: 'Total', total: money(total(rows, 'total')), balance: money(total(rows, 'balance')) },
      }));
    } catch (x) { list.innerHTML = esc(errorBox(x)); }
  }
  on(el, 'click', '[data-tab]', (e, t) => {
    status = t.dataset.tab;
    history.replaceState(null, '', `#/accounts${status ? `?status=${encodeURIComponent(status)}` : ''}`);
    load();
  });
  el.querySelector('[data-search]').addEventListener('input', ev => { clearTimeout(timer); timer = setTimeout(() => { q = ev.target.value.trim(); load(); }, 160); });
  await load();
}

async function invoicePage(el, { id }) {
  let d;
  const render = async () => {
    d = await api.get(`/api/accounts/invoice/${id}`);
    const { invoice: inv, order, customer, payments, followups } = d;
    const left = daysUntil(inv.due_date);
    el.innerHTML = String(html`
      ${header({
        title: inv.invoice_number,
        back: '#/accounts',
        subtitle: html`${badge(inv.payment_status)}
          ${customer ? html` <a href="#/customer/${customer.id}">${customer.name}</a> ·` : ''}
          <a href="#/orders/${inv.order_id}">${order?.project_name ?? inv._ref?.order_id ?? 'Project'}</a>`,
        actions: html`${allowed('followups') ? btn('Log follow-up', { act: 'fu', icon: 'phone' }) : ''}
          ${allowed('payments') && inv.balance > 0.5 ? btn('Record payment', { act: 'pay', icon: 'wallet', kind: 'primary' }) : ''}`,
      })}
      ${stats([
        stat('Invoice amount', money(inv.total), { sub: `Invoiced ${fmtDate(inv.invoice_date)}` }),
        stat('Received', money(inv.paid), { sub: plural(payments.length, 'payment'), t: inv.paid > 0 ? 'green' : '' }),
        stat('Balance', money(inv.balance), {
          sub: inv.balance > 0.5 ? (inv.expected_payment_date ? `Expected ${fmtDate(inv.expected_payment_date)}` : 'No payment date promised') : 'Settled',
          t: inv.balance <= 0.5 ? 'green' : inv.days_overdue ? 'red' : 'orange',
        }),
        stat('Due date', fmtDate(inv.due_date), {
          sub: inv.days_overdue ? `${plural(inv.days_overdue, 'day')} overdue` : inv.balance <= 0.5 ? 'Paid' : left == null ? '' : left === 0 ? 'Due today' : `In ${plural(left, 'day')}`,
          t: inv.days_overdue ? 'red' : '',
        }),
      ])}
      <div class="grid-2">
        ${card('Follow-ups', followups.length ? html`<ol class="timeline">${followups.map((f, i) => html`
          <li class="${i ? '' : 'active'} acc-fu" data-act="edit-fu" data-id="${f.id}">
            <div><strong>${fmtDate(f.followup_date)}</strong>${f.person_contacted ? html`<span class="muted"> · ${f.person_contacted}</span>` : ''}</div>
            ${f.customer_response ? html`<p>${f.customer_response}</p>` : ''}
            <small>${[f.expected_payment_date && `Expected payment ${fmtDate(f.expected_payment_date)}`, f.next_followup_date && `Next follow-up ${fmtDate(f.next_followup_date)}`].filter(Boolean).join(' · ')}</small>
            ${f.remarks ? html`<p class="muted">${f.remarks}</p>` : ''}
          </li>`)}</ol>` : empty('No follow-ups yet'))}
        ${card('Payments', table(payments, cols('payments', ['payment_date', 'amount', 'mode', 'reference']), {
          onRow: 'edit-pay', empty: 'No payments received yet',
          foot: payments.length > 1 ? { payment_date: 'Total', amount: money(inv.paid) } : undefined,
        }))}
      </div>
      ${card('Invoice', kv('invoices', inv, ['invoice_type', 'invoice_date', 'amount', 'gst_amount', 'total', 'due_date', 'dispatch_status', 'submitted_to_customer', 'tally_ref', 'remarks']))}`);
  };
  const reload = () => render().catch(x => { el.innerHTML = esc(errorBox(x)); });
  const fixed = () => ({ invoice_id: d.invoice.id, order_id: d.invoice.order_id });
  on(el, 'click', '[data-act=fu]', () => editRecord('followups', null, { fixed: fixed(), defaults: { followup_date: today(), person_contacted: d.customer?.contact_person }, onSaved: reload }));
  on(el, 'click', '[data-act=pay]', () => editRecord('payments', null, { fixed: fixed(), defaults: { amount: d.invoice.balance, payment_date: today() }, onSaved: reload }));
  on(el, 'click', '[data-act=edit-fu]', (e, li) => editRecord('followups', +li.dataset.id, { fixed: fixed(), onSaved: reload }));
  on(el, 'click', 'tr[data-act=edit-pay]', (e, tr) => editRecord('payments', +tr.dataset.id, { fixed: fixed(), onSaved: reload }));
  await render();
}

async function collections(el) {
  const { rows } = await api.get('/api/accounts/followup');
  const groups = Object.entries(BUCKETS).map(([k, label]) => [k, label, rows.filter(r => r.bucket === k)
    .sort((a, b) => String(a.expected_payment_date ?? a.due_date).localeCompare(String(b.expected_payment_date ?? b.due_date)))]);
  el.innerHTML = String(html`
    ${header({ title: 'Collections', subtitle: `${moneyShort(total(rows, 'balance'))} outstanding, grouped by when customers said they’ll pay.` })}
    ${stats(groups.map(([k, label, list]) => stat(label, moneyShort(total(list, 'balance')), { sub: plural(list.length, 'invoice'), t: k === 'this_week' && list.length ? 'green' : '' })))}
    ${rows.length ? groups.filter(([, , list]) => list.length).map(([k, label, list]) => card(label, table(list, COLLECTION_COLS, {
      href: toInvoice, foot: { invoice_number: 'Total', balance: money(total(list, 'balance')) },
    }), { actions: k === 'unknown' ? html`<span class="muted">Log a follow-up to record a promised date</span>` : '' }))
    : empty('Nothing outstanding — every invoice is paid')}`);
}

export default {
  id: 'accounts',
  nav: [
    { path: '/accounts', label: 'Payment Follow-up', icon: 'wallet', group: 'Accounts', order: 10 },
    { path: '/payments', label: 'Payments', icon: 'receipt', group: 'Accounts', order: 20 },
    { path: '/collections', label: 'Collections', icon: 'chart', group: 'Accounts', order: 30 },
  ],
  routes: {
    '/accounts': followupList,
    '/accounts/invoice/:id': invoicePage,
    '/payments': el => crudPage(el, 'payments', { title: 'Payments', subtitle: 'Money received against customer invoices.' }),
    '/collections': collections,
  },
};
