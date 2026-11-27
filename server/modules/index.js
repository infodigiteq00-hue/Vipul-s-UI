// One file per module. Each default-exports { id, routes?, hooks?, onOrderChange?, alerts?, init? } — see README.md.
import sales from './sales.js';
import purchase from './purchase.js';
import margins from './margins.js';
import inventory from './inventory.js';
import billing from './billing.js';
import projects from './projects.js';
import completion from './completion.js';
import accounts from './accounts.js';
import service from './service.js';
import renewals from './renewals.js';
import dashboard from './dashboard.js';
import project360 from './project360.js';
import team from './team.js';

export const modules = [sales, purchase, margins, inventory, billing, projects, completion, accounts, service, renewals, dashboard, project360, team];
