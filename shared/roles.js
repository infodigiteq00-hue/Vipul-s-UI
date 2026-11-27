// Module 30 — role-based access. Admin always has full access.
// Module ids match server/modules/<id>.js and web/js/modules/<id>.js.

export const ROLES = {
  admin: 'Management / Admin',
  sales: 'Sales',
  purchase: 'Purchase',
  pm: 'Project Manager',
  engineer: 'Engineer',
  accounts: 'Accounts',
  service: 'Service Team',
};

/** Roles (besides admin) that may use each module: see its pages, call its routes, write its entities. */
export const ACCESS = {
  core: [],
  sales: ['sales', 'pm'],
  purchase: ['purchase', 'accounts'],
  margins: ['sales', 'purchase'],
  inventory: ['purchase', 'pm', 'service'],
  billing: ['accounts', 'sales'],
  projects: ['pm', 'engineer'],
  completion: ['pm', 'accounts'],
  accounts: ['accounts'],
  service: ['service', 'engineer'],
  renewals: ['sales', 'accounts'],
  dashboard: ['sales', 'purchase', 'pm', 'engineer', 'accounts', 'service'],
  team: ['sales', 'pm'],
  project360: ['sales', 'purchase', 'pm', 'engineer', 'accounts', 'service'],
};

export const can = (user, module) => !!user && (user.role === 'admin' || (ACCESS[module] ?? []).includes(user.role));
