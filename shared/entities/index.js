// Registry of every entity, keyed by name. Order = table creation order.
import * as core from './core.js';
import * as sales from './sales.js';
import * as purchase from './purchase.js';
import * as inventory from './inventory.js';
import * as billing from './billing.js';
import * as projects from './projects.js';
import * as completion from './completion.js';
import * as accounts from './accounts.js';
import * as service from './service.js';
import * as renewals from './renewals.js';

export const entities = Object.fromEntries(
  [core, sales, purchase, inventory, billing, projects, completion, accounts, service, renewals]
    .flatMap(m => Object.values(m))
    .filter(v => v && typeof v === 'object' && v.name && v.fields)
    .map(e => [e.name, e]),
);
