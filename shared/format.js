// Formatting + date math shared by server and browser. Dates are ISO 'YYYY-MM-DD' strings.

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const inr2 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
const plain = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });

/** ₹10,00,000 */
export const money = (n, cents = false) => (n == null || n === '' ? '—' : (cents ? inr2 : inr).format(+n));
/** ₹5.2L / ₹1.35Cr / ₹45K — for dashboards */
export function moneyShort(n) {
  if (n == null || n === '') return '—';
  const a = Math.abs(+n), s = n < 0 ? '-' : '';
  if (a >= 1e7) return `${s}₹${+(a / 1e7).toFixed(2)}Cr`;
  if (a >= 1e5) return `${s}₹${+(a / 1e5).toFixed(2)}L`;
  if (a >= 1e3) return `${s}₹${+(a / 1e3).toFixed(1)}K`;
  return `${s}₹${a.toFixed(0)}`;
}
export const number = n => (n == null || n === '' ? '—' : plain.format(+n));
export const percent = n => (n == null || n === '' || !isFinite(n) ? '—' : `${(+n).toFixed(1)}%`);
export const round2 = n => Math.round((+n || 0) * 100) / 100;

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** '2026-09-10' → '10 Sep 2026' */
export function fmtDate(d) {
  if (!d) return '—';
  const [y, m, day] = String(d).slice(0, 10).split('-');
  return y && m ? `${+day} ${MON[m - 1]} ${y}` : String(d);
}
export const fmtDateTime = d => (d ? `${fmtDate(d)} ${String(d).slice(11, 16)}` : '—');

export const today = () => toISO(new Date());
export function toISO(dt) {
  const d = new Date(dt);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const parse = d => { const [y, m, day] = String(d).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, day); };
export const addDays = (d, n) => { const x = parse(d); x.setDate(x.getDate() + +n); return toISO(x); };
/** Calendar months; clamps to month end (31 Jan + 1 → 28/29 Feb). */
export function addMonths(d, n) {
  const x = parse(d), day = x.getDate();
  x.setDate(1); x.setMonth(x.getMonth() + +n);
  x.setDate(Math.min(day, new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate()));
  return toISO(x);
}
/** b − a in whole days (positive when b is later). */
export const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / 864e5);
/** Days from today until d (negative = past). */
export const daysUntil = d => (d ? daysBetween(today(), d) : null);
