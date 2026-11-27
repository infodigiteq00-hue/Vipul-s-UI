// App shell: sign-in, sidebar, top bar (search, alerts, theme, account) and the hash router.
import { api } from './core/api.js';
import { html, esc, on, icon, btn, sheet, toast, fail, errorBox, loading, badge, spring, reducedMotion, entities } from './core/ui.js';
import { session, allowed, editRecord } from './core/form.js';
import { modules } from './modules/index.js';
import { can, ROLES } from '/shared/roles.js';

const GROUPS = ['Overview', 'Sales', 'Purchase', 'Logistics', 'Projects', 'Accounts', 'Service', 'Insights', 'Admin'];
const app = document.getElementById('app');
let routes = [];

// ---------- theme (system by default, remembered per browser)
const THEME_KEY = 'theme';
const applyTheme = t => (t ? document.documentElement.setAttribute('data-theme', t) : document.documentElement.removeAttribute('data-theme'));
try { applyTheme(localStorage.getItem(THEME_KEY)); } catch {}
function toggleTheme() {
  const dark = document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  const next = dark ? 'light' : 'dark';
  applyTheme(next);
  try { localStorage.setItem(THEME_KEY, next); } catch {}
}

// ---------- sign-in
function login(message) {
  document.title = 'Sign in';
  app.className = 'login';
  app.innerHTML = esc(html`<form class="login-card" autocomplete="on">
    <div class="logo">${icon('layers', 28)}</div>
    <h1>Business Manager</h1>
    <p class="sub">Sign in to continue</p>
    ${message ? html`<div class="error-box">${message}</div>` : ''}
    <label class="field"><span class="lbl">Username</span><input name="username" autocomplete="username" required autofocus></label>
    <label class="field"><span class="lbl">Password</span><input name="password" type="password" autocomplete="current-password" required></label>
    <button class="btn primary block">Sign in</button>
  </form>`);
  app.querySelector('form').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    try { await api.post('/api/login', { username: f.username.value, password: f.password.value }); boot(); }
    catch (x) { login(x.message); }
  });
}
addEventListener('auth:required', () => login('Your session ended. Please sign in again.'));

// ---------- shell
async function boot() {
  let me;
  try { me = await api.get('/api/me'); } catch { return login(); }
  Object.assign(session, me);
  const mine = modules.filter(m => can(me.user, m.id));
  routes = mine.flatMap(m => Object.entries(m.routes ?? {}).map(([path, view]) => {
    const keys = [];
    const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
    return { re, keys, view };
  }));
  const nav = mine.flatMap(m => m.nav ?? []).sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || (a.order ?? 50) - (b.order ?? 50));
  const groups = GROUPS.map(g => [g, nav.filter(n => n.group === g)]).filter(([, items]) => items.length);

  app.className = 'shell';
  app.innerHTML = esc(html`
    <aside class="sidebar">
      <div class="brand">${icon('layers', 22)}<div><b>${me.company}</b><span>Business Manager</span></div></div>
      <nav>${groups.map(([g, items]) => html`<div class="nav-group"><div class="nav-title">${g}</div>
        ${items.map(n => html`<a href="#${n.path}" data-path="${n.path}">${icon(n.icon ?? 'doc')}<span>${n.label}</span></a>`)}</div>`)}</nav>
    </aside>
    <div class="scrim" data-act="nav-close"></div>
    <div class="main">
      <div class="topbar">
        ${btn('', { act: 'nav-open', icon: 'menu', kind: 'plain', attrs: 'aria-label="Menu"', title: 'Menu' })}
        <form class="global-search" data-global-search><label class="search">${icon('search', 15)}<input type="search" name="q" placeholder="Search projects, POs, customers, serials…"></label></form>
        <span class="grow"></span>
        ${btn('New', { act: 'quick-add', icon: 'plus', kind: 'primary', title: 'Create a new record' })}
        <button class="btn plain bell" data-act="alerts" title="Alerts">${icon('bell')}<span class="dot" hidden></span></button>
        ${btn('', { act: 'theme', icon: 'moon', kind: 'plain', title: 'Light / dark' })}
        <button class="btn plain me" data-act="account"><span class="avatar">${me.user.name.slice(0, 1)}</span><span class="who"><b>${me.user.name}</b><small>${ROLES[me.user.role]}</small></span></button>
      </div>
      <main id="view"></main>
    </div>`);

  on(app, 'click', '[data-act=nav-open]', () => app.classList.add('nav-open'));
  on(app, 'click', '[data-act=nav-close], .sidebar a', () => app.classList.remove('nav-open'));
  on(app, 'click', '[data-act=theme]', toggleTheme);
  on(app, 'click', '[data-act=account]', account);
  on(app, 'click', '[data-act=alerts]', showAlerts);
  on(app, 'click', '[data-act=quick-add]', quickAdd);
  app.querySelector('[data-global-search]').addEventListener('submit', e => {
    e.preventDefault();
    const q = e.target.q.value.trim();
    if (q) location.hash = `/search?q=${encodeURIComponent(q)}`;
  });
  refreshAlerts();
  setInterval(refreshAlerts, 5 * 60e3);
  route();
}

let alertCache = [];
async function refreshAlerts() {
  try {
    alertCache = await api.get('/api/alerts');
    const dot = app.querySelector('.bell .dot');
    if (dot) { dot.hidden = !alertCache.length; dot.textContent = alertCache.length > 99 ? '99+' : alertCache.length; }
  } catch {}
}
// "+ New" in the top bar: create any record from any page. The current page re-renders afterwards.
const QUICK_ADD = ['orders', 'customers', 'vendors', 'quotations', 'purchase_orders', 'purchase_invoices', 'invoices', 'dispatches', 'payments', 'followups', 'daily_reports', 'tickets', 'renewals'];
function quickAdd() {
  const items = QUICK_ADD.filter(n => entities[n] && allowed(n));
  const s = sheet({
    title: 'Create new',
    body: items.length ? html`<div class="quick-add">${items.map(n => html`<button type="button" class="btn secondary" data-new="${n}">${icon('plus', 16)}<span>${entities[n].label}</span></button>`)}</div>` : html`<p class="muted">Your role can’t create records.</p>`,
  });
  on(s.el, 'click', '[data-new]', async (e, b) => {
    await s.close();
    editRecord(b.dataset.new, null, { onSaved: r => r && dispatchEvent(new HashChangeEvent('hashchange')) });
  });
}

async function showAlerts() {
  await refreshAlerts();
  const s = sheet({
    title: `Alerts · ${alertCache.length}`,
    body: alertCache.length ? html`<div class="alerts">${alertCache.map(a => html`
      <a class="alert ${a.level}" href="${a.href ?? '#/dashboard'}">
        ${icon(a.level === 'critical' ? 'alert' : a.level === 'warn' ? 'clock' : 'bell', 16)}
        <div><b>${a.title}</b>${a.detail ? html`<span>${a.detail}</span>` : ''}</div>
        ${badge(a.module, 'gray')}</a>`)}</div>` : html`<div class="empty">${icon('check', 28)}<p>All clear — nothing needs attention.</p></div>`,
  });
  on(s.el, 'click', 'a.alert', () => s.close());
}

function account() {
  const s = sheet({
    title: session.user.name,
    body: html`<p class="muted">${ROLES[session.user.role]} · ${session.user.username}</p>
      <form class="form" data-pw><div class="form-grid">
        <label class="field full"><span class="lbl">New password</span><input type="password" name="pw" minlength="6" autocomplete="new-password" required></label></div>
        <button class="btn secondary">Change password</button></form>`,
    footer: html`<span class="grow"></span>${btn('Sign out', { act: 'logout', icon: 'logout', kind: 'danger' })}`,
  });
  s.el.querySelector('[data-pw]').addEventListener('submit', async e => {
    e.preventDefault();
    try { await api.put(`/api/users/${session.user.id}/password`, { password: e.target.pw.value }); toast('Password changed'); s.close(); } catch (x) { fail(x); }
  });
  on(s.el, 'click', '[data-act=logout]', async () => { await api.post('/api/logout').catch(() => {}); s.close(); login(); });
}

// ---------- router: #/path/:param?query
async function route() {
  const view = document.getElementById('view');
  if (!view) return;
  const [path, qs] = (location.hash.slice(1) || '/dashboard').split('?');
  const query = Object.fromEntries(new URLSearchParams(qs ?? ''));
  let match;
  for (const r of routes) {
    const m = r.re.exec(path);
    if (m) { match = { view: r.view, params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])) }; break; }
  }
  const links = [...app.querySelectorAll('.sidebar a')];
  const best = links.filter(a => path === a.dataset.path || path.startsWith(a.dataset.path + '/')).sort((a, b) => b.dataset.path.length - a.dataset.path.length)[0];
  links.forEach(a => a.classList.toggle('on', a === best));
  const el = document.createElement('div'); // fresh node per visit so old listeners die with it
  el.className = 'view';
  view.replaceChildren(el);
  scrollTo(0, 0);
  if (!reducedMotion()) { const { easing, duration } = spring(0.3); el.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration, easing }); }
  if (!match) {
    if (!location.hash && routes.length) { location.hash = '/dashboard'; return; }
    el.innerHTML = esc(html`<div class="empty">${icon('search', 28)}<p>Page not found, or your role can’t open it.</p></div>`);
    return;
  }
  el.innerHTML = esc(loading());
  try {
    await match.view(el, match.params, query);
    const h1 = el.querySelector('h1');
    document.title = `${h1 ? h1.textContent.trim() + ' · ' : ''}${session.company}`;
  } catch (x) { console.error(x); el.innerHTML = esc(errorBox(x)); }
}
addEventListener('hashchange', route);

boot();
