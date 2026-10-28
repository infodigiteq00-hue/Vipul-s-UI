import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApp } from './helper.js';
import { toDate, toNumber } from '../server/extract.js';

process.env.ANTHROPIC_API_KEY = ''; // force the offline engine so the test needs no network
const app = await startApp();
after(() => app.close());

const hasOcr = (() => { try { execFileSync('tesseract', ['--version']); execFileSync('convert', ['-version']); return true; } catch { return false; } })();

test('date and amount clean-up (Indian formats)', () => {
  assert.equal(toDate('14/10/2026'), '2026-10-14');
  assert.equal(toDate('10 Sep 2026'), '2026-09-10');
  assert.equal(toDate('Sept 10, 2026'), '2026-09-10');
  assert.equal(toDate('2026-01-31'), '2026-01-31');
  assert.equal(toNumber('Rs. 3,68,160.50/-'), 368160.5);
  assert.equal(toNumber('₹ 4,54,300'), 454300);
});

test('text document fills customer form; nothing is saved', async () => {
  const sales = await app.as('sales');
  const before = (await sales.list('customers')).total;
  const doc = 'Customer: Zenith Traders\nContact Person: Kavita Menon\nPhone: +91 98220 11223\nEmail: accounts@zenith.in\nGSTIN: 27AABCZ1234F1Z5\nCity: Pune';
  const res = await fetch(`${app.base}/api/extract?entity=customers&name=card.txt`, { method: 'POST', headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'text/plain', cookie: await cookieOf(sales) }, body: doc });
  const out = await res.json();
  assert.equal(res.status, 200, JSON.stringify(out));
  assert.equal(out.engine, 'local');
  assert.equal(out.values.gstin, '27AABCZ1234F1Z5');
  assert.equal(out.values.email, 'accounts@zenith.in');
  assert.equal(out.values.contact_person, 'Kavita Menon');
  assert.equal((await sales.list('customers')).total, before);
});

test('scanned PO image fills the PO form (OCR)', { skip: !hasOcr && 'tesseract/convert not installed' }, async () => {
  const sales = await app.as('sales');
  const cust = await sales.create('customers', { name: 'Apex Pharma Ltd' });
  const dir = mkdtempSync(join(tmpdir(), 'bms-po-'));
  const png = join(dir, 'po.png');
  execFileSync('convert', ['-size', '1200x700', 'xc:white', '-font', 'DejaVu-Sans', '-pointsize', '28', '-fill', 'black', '-annotate', '+60+80',
    'PURCHASE ORDER\nApex Pharma Ltd\nPO No: APX/IT/2026/201\nPO Date: 14/10/2026\nDelivery Date: 15/11/2026\nPayment Terms: 30 days from invoice\nSub Total: 3,12,000\nTotal GST: 56,160', png]);
  const res = await fetch(`${app.base}/api/extract?entity=orders&name=po.png`, { method: 'POST', headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'image/png', cookie: await cookieOf(sales) }, body: readFileSync(png) });
  const out = await res.json();
  assert.equal(res.status, 200, JSON.stringify(out));
  assert.deepEqual(out.values.customer_id, { id: cust.id, label: 'Apex Pharma Ltd' });
  assert.equal(out.values.po_number, 'APX/IT/2026/201');
  assert.equal(out.values.po_date, '2026-10-14');
  assert.equal(out.values.po_value, 312000);
  assert.equal(out.values.gst_amount, 56160);
});

test('write access required; unsupported types rejected', async () => {
  const eng = await app.as('engineer');
  const r1 = await fetch(`${app.base}/api/extract?entity=customers&name=a.txt`, { method: 'POST', headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'text/plain', cookie: await cookieOf(eng) }, body: 'x' });
  assert.equal(r1.status, 403);
  const sales = await app.as('sales');
  const r2 = await fetch(`${app.base}/api/extract?entity=customers&name=a.zip`, { method: 'POST', headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/zip', cookie: await cookieOf(sales) }, body: 'PK' });
  assert.equal(r2.status, 415);
});

// The helper's clients hide their cookie; log in a throwaway session for raw-body requests.
async function cookieOf(client) {
  const u = app.db.prepare('SELECT username FROM users WHERE id = ?').get(client.id);
  const r = await fetch(`${app.base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ username: u.username, password: 'pw-test' }) });
  return r.headers.get('set-cookie').split(';')[0];
}
