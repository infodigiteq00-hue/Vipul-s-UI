// Team directory — every employee, searchable; Sales / PMs can add employees (no login until an admin sets a password).
import { crudPage } from '../core/form.js';

export default {
  id: 'team',
  nav: [{ path: '/team', label: 'Team', icon: 'users', group: 'Sales', order: 15 }],
  routes: {
    '/team': el => crudPage(el, 'users', { rowButtons: true,
      title: 'Team',
      subtitle: 'Everyone who works here. New employees can’t sign in until an admin sets their password.',
      noun: 'Employee',
      newLabel: 'Add employee',
      keys: ['code', 'name', 'role', 'phone', 'email', 'active'],
    }),
  },
};
