// Module 5 — margins at product / PO / project / customer / salesperson / vendor level. All values ex-GST.
import { api } from '../core/api.js';
import { html, on, header, card, table, btn, badge, stat, stats, tabs, progress, money, moneyShort, percent, number, errorBox } from '../core/ui.js';

const LEVELS = [['product', 'Product'], ['po', 'PO'], ['project', 'Project'], ['customer', 'Customer'], ['salesperson', 'Salesperson'], ['vendor', 'Vendor']].map(([id, label]) => ({ id, label }));
const BY_ORDER = new Set(['po', 'project', 'customer', 'salesperson']);
const tone = p => (p == null ? 'gray' : p < 5 ? 'red' : p < 10 ? 'orange' : 'green');
const gm = p => badge(percent(p), tone(p));
const cash = v => money(v);
const right = (key, label, fmt = cash) => ({ key, label, align: 'right', fmt });

const summary = (t, n) => stats([
  stat('PO value', moneyShort(t.po_value), { sub: n == null ? money(t.po_value) : `${n} fully costed PO${n === 1 ? '' : 's'}` }),
  stat('Purchase value', moneyShort(t.cost), { sub: `Actual ${moneyShort(t.actual_cost)}` }),
  stat('Gross profit', moneyShort(t.gross_profit), { sub: money(t.gross_profit) }),
  stat('Gross margin', percent(t.gross_margin_pct), { t: tone(t.gross_margin_pct), sub: 'Gross profit ÷ selling' }),
  stat('Final estimated', moneyShort(t.final_estimated), { sub: `After other costs ${moneyShort(t.other_costs)}` }),
  stat('Final actual', moneyShort(t.final_actual), { sub: 'Billed − actual purchase − other costs' }),
]);

function levelTable(level, { rows, totals: t }) {
  const max = Math.max(0, ...rows.map(r => r.gross_profit)) || 1;
  const columns = [
    { key: 'label', label: LEVELS.find(l => l.id === level).label, fmt: (v, r) => html`${v ?? '—'} ${r.uncosted ? badge('No cost yet', 'orange') : ''}` },
    right('count', BY_ORDER.has(level) ? 'POs' : 'Lines', number),
    right('selling', 'Selling'),
    right('cost', 'Purchase'),
    right('gross_profit', 'Gross profit'),
    { key: 'bar', label: '', fmt: (v, r) => progress((r.gross_profit / max) * 100, tone(r.gross_margin_pct)) },
    right('gross_margin_pct', 'GM %', gm),
    ...(BY_ORDER.has(level) ? [right('other_costs', 'Other costs'), right('final_estimated', 'Final est.'), right('final_actual', 'Final actual')] : []),
  ];
  const foot = { label: 'Total', count: number(t.count), gross_margin_pct: gm(t.gross_margin_pct) };
  for (const k of ['selling', 'cost', 'gross_profit', 'other_costs', 'final_estimated', 'final_actual']) foot[k] = money(t[k]);
  const href = level === 'po' ? r => `#/margins?order=${r.key}` : level === 'customer' ? r => `#/customer/${r.key}` : undefined;
  return table(rows, columns, { href, foot, empty: 'No customer POs yet' });
}

/** POs kept out of the totals until every purchasable line has a VPO or finalized quote. */
const awaiting = u => (u?.count ? card(`Awaiting cost · ${u.count} PO${u.count === 1 ? '' : 's'}`, html`
  <p class="muted" style="margin:-4px 0 12px">Not counted in margin above — ${moneyShort(u.po_value)} of PO value still needs a vendor PO or finalized quote.</p>
  ${table(u.orders, [
    { key: 'code', label: 'PO', fmt: (v, r) => html`<b>${v}</b> ${r.project_name}` },
    { key: 'customer', label: 'Customer' },
    right('po_value', 'PO value'),
    { key: 'missing_lines', label: 'Missing', fmt: v => badge(v ? `${v} line${v === 1 ? '' : 's'} without cost` : 'No line items', 'orange') },
  ], { href: r => (r.missing_lines ? `#/purchase/${r.order_id}` : `#/orders/${r.order_id}`) })}`) : '');

async function orderView(el, id) {
  const m = await api.get(`/api/margins/order/${id}`);
  const s = k => m.lines.reduce((a, l) => a + (l[k] ?? 0), 0);
  const sell = s('selling'), cost = s('cost');
  const columns = [
    { key: 'item', label: 'Item' },
    right('qty', 'Qty', (v, r) => `${number(v)} ${r.unit ?? ''}`),
    right('sell_price', 'Unit price'),
    right('selling', 'Selling'),
    { key: 'source', label: 'Cost from', fmt: (v, r) => (!r.requires_purchase ? html`<span class="muted">No purchase</span>` : v === '—' ? '—' : badge(v, v === 'PO' ? 'blue' : 'purple')) },
    { key: 'vendor', label: 'Vendor' },
    right('cost', 'Est. cost', v => (v == null ? badge('No cost yet', 'orange') : money(v))),
    right('actual_cost', 'Actual'),
    right('gross_profit', 'Gross profit'),
    right('gross_margin_pct', 'GM %', gm),
  ];
  const foot = { item: 'Total', selling: money(sell), cost: money(cost), actual_cost: money(s('actual_cost')), gross_profit: money(sell - cost), gross_margin_pct: gm(sell ? ((sell - cost) / sell) * 100 : null) };
  el.innerHTML = String(html`
    ${header({ title: m.project_name, subtitle: `${m.code} · ${m.customer ?? ''} · values without GST`, back: '#/margins', actions: btn('Open PO', { href: `#/orders/${m.order_id}`, icon: 'doc' }) })}
    ${summary({ ...m, cost: m.estimated_cost })}
    ${card('Line breakdown', table(m.lines, columns, { foot, empty: 'No line items on this PO yet' }), { actions: m.costed ? '' : badge('Some lines have no cost yet', 'orange') })}`);
}

async function view(el, params, query) {
  if (query.order) return orderView(el, query.order);
  const po = await api.get('/api/margins', { level: 'po' });
  el.innerHTML = String(html`
    ${header({ title: 'Margins', subtitle: 'Expected and actual margin on every customer PO · values without GST' })}
    ${summary(po.totals, po.costed_count)}
    ${awaiting(po.uncosted)}
    ${tabs(LEVELS, 'po')}
    <div class="margins" data-table>${levelTable('po', po)}</div>`);
  let current = 'po';
  on(el, 'click', '[data-tab]', async (ev, b) => {
    const level = (current = b.dataset.tab);
    el.querySelectorAll('[data-tab]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b); });
    const box = el.querySelector('[data-table]');
    try {
      const data = await api.get('/api/margins', { level });
      if (level === current) box.innerHTML = String(levelTable(level, data));
    } catch (x) { box.innerHTML = String(errorBox(x)); }
  });
}

export default {
  id: 'margins',
  nav: [{ path: '/margins', label: 'Margins', icon: 'percent', group: 'Insights', order: 20 }],
  routes: { '/margins': view },
};
