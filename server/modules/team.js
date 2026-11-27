// Team directory: every employee, visible to Sales / PMs, who can also add employees.
// Admin keeps full control (roles, passwords, Users & Roles page). Non-admins can't touch roles or admins.
import { err } from '../http.js';

export default {
  id: 'team',
  hooks: {
    users: {
      beforeSave(d, ctx) {
        const admin = ctx.user.role === 'admin';
        if (!admin) {
          if (d.role === 'admin' || ctx.old?.role === 'admin') throw err(403, 'Only an admin can create or change admin accounts');
          if (ctx.old && 'role' in d && d.role !== ctx.old.role) throw err(403, 'Only an admin can change roles');
        }
        if (d.username) {
          const dup = ctx.db.prepare('SELECT id FROM users WHERE lower(username) = lower(?) AND id <> ?').get(d.username, ctx.old?.id ?? 0);
          if (dup) throw err(409, `Username “${d.username}” is already taken`);
        }
      },
    },
  },
};
