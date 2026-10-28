// Modules 24 + 25 — recurring business: renewal list, follow-up workspace, won → next term with history kept.
import { api } from '../core/api.js';
import { html, esc, on, header, card, table, cols, btn, badge, stat, stats, tabs, kv, empty, toast, fail, money, moneyShort, fmtDate, sheet, go } from '../core/ui.js';
import { editRecord, attachments, allowed } from '../core/form.js';
import { RENEWAL_TYPES, nextTerm } from '/shared/entities/renewals.js';

const CLOSED = ['Won', 'Lost'];
const open = r => !CLOSED.includes(r.status);
const sum = rs => rs.reduce((s, r) => s + (+r.value || 0), 0);
/** Days remaining: red ≤ 30, orange ≤ 90; closed renewals show —. */
const left = (n, r, unit = '') => (n == null || !open(r) ? '—'
  : n < 0 ? badge(`Expired ${-n}d ago`, 'red')
  : n <= 90 ? badge(`${n}${unit}`, n <= 30 ? 'red' : 'orange')
  : unit ? badge(`${n}${unit}`, 'gray') : n);
const link = (key, path) => ({ key, fmt: (v, row) => (v ? html`<a href="#/${path}/${v}">${row._ref?.[key] ?? `#${v}`}</a>` : '—') });

const SEGS = {
  open: ['Open', open],
  due: ['Expiring ≤ 90 days', r => open(r) && r.days_remaining <= 90],
  won: ['Won', r => r.status === 'Won'],
  lost: ['Lost', r => r.status === 'Lost'],
  all: ['All', () => true],
};
const COLS = cols('renewals', [
  'customer_id',
  { key: 'product_service', fmt: (v, r) => html`${v}${r.description ? html`<br><small>${r.description}</small>` : ''}` },
  'start_date', 'expiry_date',
  { key: 'days_remaining', fmt: left },
  'value', 'status',
]);

async function list(el, _, query) {
  let rows = [], seg = SEGS[query.f] ? query.f : 'open', type = query.type ?? '';
  const draw = () => {
    const due = n => rows.filter(r => open(r) && r.days_remaining <= n);
    const typed = rows.filter(r => !type || r.product_service === type);
    const won = rows.filter(r => r.status === 'Won'), lost = rows.filter(r => r.status === 'Lost'), live = rows.filter(open);
    el.innerHTML = String(html`
      ${header({
        title: 'Renewals',
        subtitle: 'Recurring business — AMC, subscriptions, licences, support and warranty extensions.',
        actions: allowed('renewals') ? html`${btn('Sync from contracts', { act: 'sync', icon: 'refresh' })}${btn('New Renewal', { act: 'new', icon: 'plus', kind: 'primary' })}` : '',
      })}
      ${stats([30, 60, 90].map(n => stat(`Expiring in ${n} days`, due(n).length, { sub: moneyShort(sum(due(n))), t: n === 30 && due(n).length ? 'red' : n === 60 && due(n).length ? 'orange' : '' }))
        .concat(stat('Renewal pipeline', moneyShort(sum(live)), { sub: `${live.length} open`, t: 'blue' }),
          stat('Won', won.length, { sub: moneyShort(sum(won)), t: 'green' }),
          stat('Lost', lost.length, { sub: moneyShort(sum(lost)) })))}
      <div class="toolbar renewal-bar">
        ${tabs(Object.entries(SEGS).map(([id, [label, f]]) => ({ id, label, count: typed.filter(f).length })), seg)}
        <span class="grow"></span>
        <select data-type aria-label="Product / service"><option value="">All products / services</option>
          ${RENEWAL_TYPES.map(t => html`<option ${t === type ? 'selected' : ''}>${t}</option>`)}</select>
      </div>
      ${table(typed.filter(SEGS[seg][1]), COLS, { href: r => `#/renewals/${r.id}`, empty: rows.length ? 'No renewals match' : 'No renewals yet — sync from service contracts or add one' })}`);
  };
  const load = async () => { rows = (await api.list('renewals', { limit: 2000 })).rows; draw(); };
  on(el, 'click', '[data-tab]', (e, b) => { seg = b.dataset.tab; draw(); });
  on(el, 'change', '[data-type]', (e, s) => { type = s.value; draw(); });
  on(el, 'click', '[data-act=new]', () => editRecord('renewals', null, { onSaved: r => r && go(`/renewals/${r.id}`) }));
  on(el, 'click', '[data-act=sync]', async () => {
    try {
      const { created } = await api.post('/api/renewals/sync');
      toast(created ? `${created} renewal${created > 1 ? 's' : ''} created from service contracts` : 'Already in sync with service contracts');
      if (created) load();
    } catch (x) { fail(x); }
  });
  await load();
}

async function detail(el, { id }) {
  id = +id;
  let r;
  const load = async () => {
    const { chain, activities } = await api.get(`/api/renewals/${id}/history`);
    r = chain.find(x => x.id === id);
    const c = await api.one('customers', r.customer_id);
    const next = chain.find(x => x.previous_id === id);
    const codes = Object.fromEntries(chain.map(x => [x.id, x.code]));
    const write = allowed('renewals') && open(r);
    el.innerHTML = String(html`
      ${header({
        back: '#/renewals',
        title: r._ref?.customer_id ?? 'Renewal',
        subtitle: html`${r.product_service}${r.description ? ` · ${r.description}` : ''} · ${r.code} &nbsp;${badge(r.status)} ${left(r.days_remaining, r, ' days left')}`,
        actions: html`${next ? btn('Open next term', { href: `#/renewals/${next.id}`, icon: 'chevron' }) : ''}
          ${write ? html`${btn('Mark Lost', { act: 'lost', icon: 'x' })}${btn('Mark Won', { act: 'won', icon: 'check' })}
            ${btn('Quotation', { act: 'quote', icon: 'doc' })}${btn('Record discussion', { act: 'talk', icon: 'phone', kind: 'primary' })}` : ''}`,
      })}
      ${card('Renewal', html`
        ${kv('renewals', r, [link('customer_id', 'customer'), 'product_service', 'start_date', 'expiry_date', 'value', 'salesperson_id',
          'expected_renewal_date', 'quotation_ref', link('order_id', 'orders'), 'contract_id', link('new_order_id', 'orders'), link('previous_id', 'renewals'),
          ...(r.status === 'Lost' ? ['lost_reason'] : [])])}
        <dl class="kv renewal-contact"><div class="full"><dt>Contact</dt><dd>${c.contact_person ?? ''}
          ${c.phone ? html` · <a href="tel:${c.phone}">${c.phone}</a>` : ''}${c.email ? html` · <a href="mailto:${c.email}">${c.email}</a>` : ''}
          ${!c.contact_person && !c.phone && !c.email ? '—' : ''}</dd></div></dl>
        <div data-quotes></div>`, {
        actions: allowed('renewals') ? html`${write ? btn('Expected date', { act: 'expected', icon: 'calendar', kind: 'plain' }) : ''}${btn('Edit', { act: 'edit', icon: 'edit', kind: 'plain' })}` : '',
      })}
      <div class="grid-2">
        ${card('Follow-up', activities.length ? html`<ol class="timeline renewal-log">${activities.map(a => html`
          <li class="${a.type === 'Quotation' ? 'active' : 'done'}" data-activity="${a.id}">
            <b>${a.type}</b> <span class="muted">${fmtDate(a.date)}${a._ref?.user_id ? ` · ${a._ref.user_id}` : ''}</span>
            ${a.renewal_id !== id ? badge(codes[a.renewal_id], 'gray') : ''}
            <p>${a.notes}</p>
            ${a.next_date ? html`<small>Next follow-up ${fmtDate(a.next_date)}</small>` : ''}</li>`)}</ol>`
          : empty('No discussions recorded yet'))}
        ${card('Renewal history', html`<ol class="timeline renewal-log">${chain.map(x => html`
          <li class="${x.id === id ? 'active' : x.status === 'Won' ? 'done' : x.status === 'Lost' ? 'bad' : ''}">
            <a href="#/renewals/${x.id}"><b>${x.code}</b></a> ${badge(x.status)}
            <p class="muted">${fmtDate(x.start_date)} – ${fmtDate(x.expiry_date)} · ${money(x.value)}</p></li>`)}</ol>
          ${chain.length === 1 ? html`<p class="muted">First term — winning it opens the next term here.</p>` : ''}`)}
      </div>`);
    attachments(el.querySelector('[data-quotes]'), { entity: 'renewals', id, category: 'quotation', label: 'Renewal quotation' });
  };

  on(el, 'click', '[data-act=talk]', () => editRecord('renewal_activities', null, { fixed: { renewal_id: id }, title: 'Record discussion', onSaved: load }));
  on(el, 'click', '[data-activity]', (e, li) => allowed('renewal_activities') && editRecord('renewal_activities', +li.dataset.activity, { fixed: { renewal_id: r.id }, onSaved: load }));
  on(el, 'click', '[data-act=quote]', () => editRecord('renewals', id, { keys: ['quotation_ref', 'value', 'quotation'], title: 'Renewal quotation', wide: false, onSaved: load }));
  on(el, 'click', '[data-act=expected]', () => editRecord('renewals', id, { keys: ['expected_renewal_date'], title: 'Expected renewal date', wide: false, onSaved: load }));
  on(el, 'click', '[data-act=edit]', () => editRecord('renewals', id, { onSaved: x => (x ? load() : go('/renewals')) }));
  on(el, 'click', '[data-act=lost]', () => {
    const s = sheet({
      title: 'Mark renewal lost',
      body: html`<form class="form"><div class="form-grid"><label class="field full"><span class="lbl">Lost reason<i>*</i></span>
        <textarea name="lost_reason" rows="4" required></textarea></label></div></form>`,
      footer: html`<span class="grow"></span>${btn('Cancel', { act: 'close-sheet' })}${btn('Mark Lost', { act: 'save', kind: 'danger' })}`,
    });
    on(s.el, 'click', '[data-act=save]', async () => {
      const f = s.el.querySelector('form');
      if (!f.reportValidity()) return;
      try { await api.post(`/api/renewals/${id}/lost`, { lost_reason: f.lost_reason.value }); toast('Marked lost'); s.close(); load(); } catch (x) { fail(x); }
    });
  });
  on(el, 'click', '[data-act=won]', async () => {
    let orders;
    try { orders = (await api.list('orders', { customer_id: r.customer_id, sort: '-id', limit: 500 })).rows; } catch (x) { return fail(x); }
    const t = nextTerm(r);
    const s = sheet({
      title: 'Mark renewal won',
      body: html`<form class="form"><div class="form-grid">
        <label class="field full"><span class="lbl">New PO</span><select name="new_order_id"><option value="">— not received yet —</option>
          ${orders.map(o => html`<option value="${o.id}">${o.code} · ${o.po_number} · ${o.project_name}</option>`)}</select>
          <small>Not listed? <a href="#/orders">Enter the new PO</a> first, then come back.</small></label>
        <label class="field"><span class="lbl">Next term starts</span><input type="date" name="start_date" value="${t.start_date}" required></label>
        <label class="field"><span class="lbl">Next term expires</span><input type="date" name="expiry_date" value="${t.expiry_date}" required></label>
        <label class="field"><span class="lbl">Renewal value</span><div class="adorn"><span>₹</span><input type="number" step="any" name="value" value="${r.value ?? ''}"></div></label>
      </div><p class="muted">This record is kept as history; the next term opens as a new renewal.</p></form>`,
      footer: html`<span class="grow"></span>${btn('Cancel', { act: 'close-sheet' })}${btn('Mark Won', { act: 'save', kind: 'primary', icon: 'check' })}`,
    });
    const f = s.el.querySelector('form');
    f.start_date.addEventListener('input', () => { if (f.start_date.value) f.expiry_date.value = nextTerm(r, f.start_date.value).expiry_date; });
    on(s.el, 'click', 'a[href^="#/"]', () => s.close());
    on(s.el, 'click', '[data-act=save]', async () => {
      if (!f.reportValidity()) return;
      try {
        const { next } = await api.post(`/api/renewals/${id}/won`, {
          new_order_id: +f.new_order_id.value || null, start_date: f.start_date.value, expiry_date: f.expiry_date.value,
          value: f.value.value === '' ? null : +f.value.value,
        });
        toast(`Renewal won · next term ${next.code} opened`); s.close(); load();
      } catch (x) { fail(x); }
    });
  });
  await load();
}

export default {
  id: 'renewals',
  nav: [{ path: '/renewals', label: 'Renewals', icon: 'refresh', group: 'Sales', order: 60 }],
  routes: {
    '/renewals': list,
    '/renewals/:id': detail,
  },
};
