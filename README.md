# Business Management Software

Tracks every customer order from **PO received → purchase → stock → billing → dispatch → POD → GRN → installation → sign-off → handover → invoice → payment → warranty / AMC / service → renewal**, with one connected record per project. Built from `docs/requirements.txt` (30 modules).

**One optional dependency** (`@anthropic-ai/sdk`, for document autofill). Otherwise Node ≥ 22.13 standard library only (`node:http`, `node:sqlite`, `node:crypto`, `node:test`) and a no-build ES-module browser UI.

```bash
npm start          # http://localhost:3000   (PORT, DB_PATH, ADMIN_PASSWORD env vars)
npm run seed       # demo data (7 POs across every stage); add -- --reset to wipe first
                   # demo users: rohan/priya (sales), vikram (purchase), amit (PM), pratik/nandan/karan (engineers),
                   # sneha (accounts), rahul (service) — password demo123
npm test           # node:test suites in tests/
npm run check      # syntax-check every browser/shared file
```

**Autofill from documents.** Every form has an "Autofill from document" box: drop a photo, scan, PDF, Word (.docx) or text file and the fields fill in for review — nothing is saved until you press Save, and the file is kept as the record's attachment.
- Best accuracy: Claude reads the document when credentials are set — `ANTHROPIC_API_KEY=sk-ant-… npm start` (needs internet; each document is sent to Anthropic). Uses `claude-opus-5-5` with server-side refusal fallback.
- Offline fallback (no key / no internet): Tesseract OCR + `pdftotext` with label matching (`sudo apt install tesseract-ocr poppler-utils`). Works well on clearly labelled documents.
- `npm install` adds the one dependency, `@anthropic-ai/sdk`; without it the app still runs and autofill uses the offline engine.

**Static demo (no server).** `npm run build:demo` writes `dist-demo/`: the real backend runs inside the page (SQLite compiled to WASM) with seeded sample data, so any static host works — drag the folder onto Netlify Drop / Cloudflare Pages, or `npx wrangler pages deploy dist-demo`. Serve it from a domain root. Data resets on reload; uploads and autofill are off; any password signs in.

First boot creates user `admin` / password `admin` (or `$ADMIN_PASSWORD`). Change it under **Admin → Users & Roles**.

## Layout

```
shared/                 imported by BOTH server and browser (no Node/DOM APIs)
  schema.js             field helpers + entity()
  entities/<module>.js  data model (one file per owning module) → tables, forms, tables
  roles.js              role → module access (Module 30)
  settings.js           configurable values + defaults (alert days, …)
  format.js             ₹ formatting (en-IN), date math
server/
  app.js                router, auth, generic CRUD routes, files, settings, alerts, module wiring
  crud.js               record engine: list/get/save/remove + hooks + orderChanged
  db.js  auth.js  files.js  http.js
  modules/<module>.js   business logic per module
web/
  index.html  app.css   design system (tokens, light/dark, components)
  css/<module>.css      module-only styles (rarely needed)
  js/main.js            shell, sign-in, sidebar, router
  js/core/              html.js (safe templates) · api.js · ui.js (kit) · form.js (forms, sheets, list page) · icons.js
  js/modules/<module>.js views per module
tests/helper.js         startApp() + role clients;  tests/<module>.test.js
```

## Module map (requirement → code module)

| Code module | Requirement modules | Entities |
| --- | --- | --- |
| `sales` | 1 PO / order, 10 GRN, 11 project type, PO status engine | customers, orders, order_items |
| `purchase` | 3 purchase pending, 4 vendor quotes & comparison, 6 purchase order & invoice | vendors, quotations, purchase_orders, purchase_invoices |
| `margins` | 5 margin (product / PO / project / customer / salesperson / vendor) | — |
| `inventory` | 7 material receiving / stock / serials | stock |
| `billing` | 2 multiple invoices per PO, 8 billing & dispatch, 9 POD | invoices, dispatches |
| `projects` | 12 project plan, 13 engineer daily report, 14 delay / early | plan_days, daily_reports |
| `completion` | 15 installation report & sign-off, 16 handover, 17 installation invoice confirmation | installation_reports, invoice_requests |
| `accounts` | 18 payment follow-up | payments, followups |
| `service` | 19 service record, 20 preventive maintenance, 21 tickets, 22 service history, 23 warranty | service_contracts, pm_visits, tickets |
| `renewals` | 24 recurring business, 25 renewal follow-up | renewals, renewal_activities |
| `dashboard` | 26 management dashboards | — |
| `project360` | 27 one project = one history, 28 linked IDs, 29 documents, global search | — |
| core (`admin.js`) | 29 uploads, 30 roles, settings | users, documents |

**Module 28:** every record has `id` + human `code` (ORD-0001, INV-0003 …) and links by `*_id` refs. Every downstream record carries `order_id`, so one project shows everything.

## Data model rules

- An **order is the project**: one customer PO = one row in `orders` (Customer ID → PO/Project ID → everything else).
- Add a field = add it to the entity file; the column is created on next boot (`ALTER TABLE ADD COLUMN`). Never rename/remove columns.
- Field helpers: `text textarea int num money pct date datetime bool files choice(label, options) ref(entity, label)`.
  Options: `required readonly hidden default help full show(data) calc(data) where filterBy`.
- `files` fields are not columns: uploads go to `documents` with `category = field key`. `{ signature: true }` renders a signature pad.
- `calc` runs in the browser for live preview **and** on the server on every save (authoritative).
- `computed: {}` declares read-only values that a server `decorate` hook adds (so tables can show them).
- Money is stored ex-GST unless the field says otherwise. Margins are always ex-GST.

## Server module contract — `server/modules/<id>.js`

```js
export default {
  id: 'purchase',                                   // must match ACCESS in shared/roles.js
  routes: {                                         // guarded: only roles with access to this module
    'GET /api/purchase/pending': ctx => ({ rows }),  // return value is sent as JSON
    'POST /api/purchase/:orderId/finalize': ctx => { … },
  },
  hooks: {                                          // any module may hook any entity; all hooks run
    quotations: {
      beforeSave(data, ctx) {},   // mutate `data` (only changed fields) before write; ctx.old = previous row|null, ctx.input = raw body
      afterSave(row, ctx) {},     // row = saved DB row; same transaction
      decorate(rows, ctx) {},     // add computed values to rows on every read — use ONE batched query for all rows (no N+1)
      beforeDelete(row, ctx) {},  // throw err(409, '…') to block
    },
  },
  onOrderChange(orderId, ctx) {},  // runs after ANY save/delete of a record with order_id (and orders itself)
  alerts(ctx) { return [{ level: 'critical'|'warn'|'info', title, detail, href: '#/…', date, roles? }]; },  // bell; roles: ['sales'] targets roles beyond module access
  init({ db, store, setting }) {}, // once at boot
};
```

`ctx` (per request): `db` (node:sqlite DatabaseSync — `db.prepare(sql).all/get/run(...params)`), `user` `{id,name,role}`,
`params`, `query`, `body`, `setting(key)`, and record helpers that run hooks + validation:
`ctx.list(entity, query) → {rows,total}` · `ctx.get(entity, id)` · `ctx.save(entity, data, { id?, trusted? })` (trusted = may set readonly fields) ·
`ctx.remove(entity, id)` · `ctx.orderChanged(orderId)`. Errors: `import { err } from '../http.js'; throw err(400, 'Message')`.
Everything inside one `ctx.save` runs in a transaction. Raw SQL writes inside hooks are fine (they're in the same transaction).

Generic REST (already exists for every entity): `GET/POST /api/e/:entity`, `GET/PUT/DELETE /api/e/:entity/:id`,
list filters `?field=value` (comma = IN for numeric/enum), `q=` text search, `sort=-field`, `limit`, `offset`.
`GET /api/options/:entity?field=value` → `[{id, code, label}]`. Files: `GET /api/files?entity&record_id[&category] | ?order_id`,
`POST /api/files?entity&record_id&category&name` (raw body), `GET /api/files/:id/raw`, `DELETE /api/files/:id`.
Reads are open to every signed-in user (refs must resolve); writes need module access.

## Browser module contract — `web/js/modules/<id>.js`

```js
import { api } from '../core/api.js';
import { html, on, header, card, table, cols, btn, badge, stat, stats, tabs, kv, progress, empty, toast, fail, money, fmtDate } from '../core/ui.js';
import { crudPage, editRecord, attachments, fields, readForm, wire, session, allowed } from '../core/form.js';

export default {
  id: 'purchase',
  nav: [{ path: '/purchase', label: 'Purchase Planning', icon: 'cart', group: 'Purchase', order: 10 }],
  routes: {
    '/purchase': async (el, params, query) => { el.innerHTML = String(html`…`); },
    '/purchase/:orderId': async (el, { orderId }) => { … },
  },
};
```

- Nav groups (in order): Overview, Sales, Purchase, Logistics, Projects, Accounts, Service, Insights, Admin. Icons: see `web/js/core/icons.js`.
- Each visit gets a fresh `el`; attach listeners to `el` (or with `on(el, 'click', '[data-act=x]', fn)`) — they die with the page.
- **Always build markup with `html```** (auto-escapes). Render: `el.innerHTML = String(html`…`)`. Never concatenate user data into strings.
- `crudPage(el, entity, opts)` = standard list (search, New button, table, row → edit sheet). `editRecord(entity, id|null, { fixed, defaults, keys, onSaved })` = form sheet.
- `table(rows, cols(entity, keys), { href: r => '#/x/' + r.id, foot })`, `kv(entity, row, keys)`, `badge(status)` (color auto from text), `stat(label, value, { sub, t, href })`.
- Layout classes: `.card`, `.grid-2`, `.grid-3`, `.stack`, `.toolbar`, `.actions`, `.timeline > li.done|active|warn|bad`, `.bar-row`, `.muted`, `.print-only`, `.no-print`.
- Cross-module links: PO workspace `#/orders/:id`, lifecycle `#/project/:id`, customer `#/customer/:id`.
- `session.user`, `session.modules` (ids the role can use); `allowed(entity)` → can write.

## Conventions

- No dependencies, no build step, no frameworks. Prefer the platform: `<input type=date>`, `<dialog>`, `confirm()`, `window.print()`.
- Performance: list endpoints and decorate hooks use batched SQL (`WHERE x IN (…)` / `GROUP BY`), never a query per row.
- Status values are the exact strings from the requirements (badges color themselves from the text).
- Tests: `node --test tests/<module>.test.js`, using `startApp()` from `tests/helper.js` (in-memory DB, random port).
