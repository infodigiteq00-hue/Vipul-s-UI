// Module 30 admin side: users + roles, configurable settings. Admin only (module 'core').
import { api } from '../core/api.js';
import { html, esc, on, header, card, btn, toast, fail, sheet } from '../core/ui.js';
import { crudPage } from '../core/form.js';
import { ROLES, ACCESS } from '/shared/roles.js';
import { SETTINGS } from '/shared/settings.js';

function users(el) {
  const page = crudPage(el, 'users', { rowButtons: true,
    title: 'Users & Roles',
    subtitle: 'Each user signs in with a role; the role decides which modules they can open and change.',
    actions: btn('Set password', { act: 'pw', icon: 'shield' }),
  });
  on(el, 'click', '[data-act=pw]', async () => {
    const { rows } = await api.list('users', { limit: 1000 });
    const s = sheet({
      title: 'Set password',
      body: html`<form class="form"><div class="form-grid">
        <label class="field full"><span class="lbl">User</span><select name="u">${rows.map(u => html`<option value="${u.id}">${u.name} · ${u.username}</option>`)}</select></label>
        <label class="field full"><span class="lbl">New password</span><input type="password" name="pw" minlength="6" required autocomplete="new-password"></label>
      </div></form>`,
      footer: html`<span class="grow"></span>${btn('Save', { act: 'save', kind: 'primary' })}`,
    });
    on(s.el, 'click', '[data-act=save]', async () => {
      const f = s.el.querySelector('form');
      if (!f.reportValidity()) return;
      try { await api.put(`/api/users/${f.u.value}/password`, { password: f.pw.value }); toast('Password set'); s.close(); } catch (x) { fail(x); }
    });
  });
  const roles = document.createElement('div');
  roles.innerHTML = esc(card('Role access', html`<div class="table-wrap"><table class="table"><thead><tr><th>Role</th><th>Modules</th></tr></thead><tbody>
    <tr><td>${ROLES.admin}</td><td>Full access</td></tr>
    ${Object.entries(ROLES).filter(([r]) => r !== 'admin').map(([r, label]) => html`<tr><td>${label}</td><td>${Object.keys(ACCESS).filter(m => ACCESS[m].includes(r)).join(', ')}</td></tr>`)}
  </tbody></table></div>`));
  el.append(roles);
  return page;
}

async function settings(el) {
  const all = await api.get('/api/settings');
  el.innerHTML = esc(html`${header({ title: 'Settings', subtitle: 'Alert timing and defaults. Changes apply immediately.' })}
    ${card('', html`<form class="form" data-settings><div class="form-grid">${Object.entries(all).map(([k, s]) => html`
      <label class="field ${Array.isArray(s.default) ? 'full' : ''}"><span class="lbl">${s.label}</span>
        <input name="${k}" value="${Array.isArray(s.value) ? s.value.join(', ') : s.value}" ${typeof s.default === 'number' ? 'type=number' : ''}>
        ${s.help ? html`<small>${s.help}</small>` : Array.isArray(s.default) ? html`<small>Comma-separated days</small>` : ''}</label>`)}
    </div><div class="actions" style="margin-top:16px">${btn('Save settings', { act: 'save', kind: 'primary', icon: 'check' })}</div></form>`)}`);
  on(el, 'click', '[data-act=save]', async () => {
    const f = el.querySelector('[data-settings]');
    const body = {};
    for (const [k, d] of Object.entries(SETTINGS)) {
      const v = f.elements[k].value;
      body[k] = Array.isArray(d.default) ? v.split(',').map(x => +x.trim()).filter(Number.isFinite).sort((a, b) => b - a) : typeof d.default === 'number' ? +v : v;
    }
    try { await api.put('/api/settings', body); toast('Settings saved'); } catch (x) { fail(x); }
  });
}

export default {
  id: 'core',
  nav: [
    { path: '/admin/users', label: 'Users & Roles', icon: 'users', group: 'Admin', order: 10 },
    { path: '/admin/settings', label: 'Settings', icon: 'gear', group: 'Admin', order: 20 },
  ],
  routes: {
    '/admin/users': users,
    '/admin/settings': settings,
  },
};
