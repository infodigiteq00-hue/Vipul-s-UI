// Demo data across the whole lifecycle. `npm run seed` (empty DB) or `npm run seed -- --reset`.
// Demo users all sign in with password "demo123"; admin keeps its own password.
import { rmSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { hashPassword } from './auth.js';
import { today, addDays } from '../shared/format.js';
import { SETTINGS } from '../shared/settings.js';

const DB = process.env.DB_PATH || fileURLToPath(new URL('../data/app.db', import.meta.url));
if (process.argv.includes('--reset')) for (const f of [DB, DB + '-wal', DB + '-shm']) if (existsSync(f)) rmSync(f);
const { db, store } = createApp({ dbPath: DB });
if (db.prepare('SELECT COUNT(*) n FROM orders').get().n) {
  console.log('Database already has orders — run `npm run seed -- --reset` to start over.');
  process.exit(0);
}

const admin = db.prepare("SELECT id, name, role FROM users WHERE role = 'admin'").get();
const setting = k => { const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(k); return r ? JSON.parse(r.value) : SETTINGS[k]?.default; };
const ctx = { db, store, user: admin, setting };
Object.assign(ctx, {
  list: (n, q) => store.list(ctx, n, q), get: (n, id) => store.get(ctx, n, id),
  save: (n, d, o) => store.save(ctx, n, d, o), remove: (n, id) => store.remove(ctx, n, id), orderChanged: id => store.orderChanged(ctx, id),
});

const d = n => addDays(today(), n);
const save = (entity, data, opts) => store.save(ctx, entity, data, opts);
const upd = (entity, id, data) => store.save(ctx, entity, data, { id, trusted: true });

// ---- people
const pw = hashPassword('demo123');
const user = (name, username, role) => {
  const u = save('users', { name, username, role, active: 1, phone: '+91 98' + String(Math.random()).slice(2, 10) });
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(pw, u.id);
  return u.id;
};
const rohan = user('Rohan Mehta', 'rohan', 'sales');
const priya = user('Priya Shah', 'priya', 'sales');
const vikram = user('Vikram Joshi', 'vikram', 'purchase');
const amit = user('Amit Desai', 'amit', 'pm');
const pratik = user('Pratik', 'pratik', 'engineer');
const nandan = user('Nandan', 'nandan', 'engineer');
const karan = user('Karan', 'karan', 'engineer');
user('Sneha Kulkarni', 'sneha', 'accounts');
user('Rahul Patil', 'rahul', 'service');
// more of the factory floor, so the Team list isn't thin
const ravi = user('Ravi Kumar', 'ravi', 'engineer');
const sunita = user('Sunita Rao', 'sunita', 'service');
user('Deepak Nair', 'deepak', 'purchase');
user('Anjali Verma', 'anjali', 'accounts');
user('Imran Shaikh', 'imran', 'engineer');
user('Neha Joshi', 'neha', 'sales');

const cust = (name, city, contact) => save('customers', { name, city, contact_person: contact, phone: '+91 20 4' + String(Math.random()).slice(2, 9), email: `${contact.split(' ')[0].toLowerCase()}@${name.split(' ')[0].toLowerCase()}.in` }).id;
const apex = cust('Apex Pharma Ltd', 'Pune', 'Meera Iyer');
const nova = cust('Nova Textiles', 'Surat', 'Harsh Patel');
const orion = cust('Orion Co-operative Bank', 'Mumbai', 'Sanjay Rao');
const sunrise = cust('Sunrise Hospitals', 'Nashik', 'Dr. Anjali Kulkarni');
const zenith = cust('Zenith International School', 'Pune', 'Kavita Menon');
const blue = cust('BlueRiver Logistics', 'Bhiwandi', 'Farhan Shaikh');

const ven = name => save('vendors', { name, contact_person: 'Sales Desk', gstin: '27AAB' + String(Math.random()).slice(2, 12).toUpperCase() }).id;
const abc = ven('ABC Distributors'), xyz = ven('XYZ Networks'), pqr = ven('PQR Technologies');
const vA = ven('Vendor A Infotech'), vB = ven('Vendor B Systems'), vC = ven('Vendor C Solutions');

const order = o => save('orders', { gst_amount: Math.round(o.po_value * 0.18), credit_days: 30, ...o });
const item = (order_id, item, qty, sell_price, extra = {}) => save('order_items', { order_id, item, qty, sell_price, gst_pct: 18, ...extra });
const quote = q => save('quotations', { gst_pct: 18, quotation_date: d(-40), ...q });
const vpo = p => save('purchase_orders', { gst_pct: 18, ...p });

// ---- 1. Project ABC — complete lifecycle, now in service
const o1 = order({ customer_id: apex, po_number: 'APX/IT/2026/118', po_date: d(-120), po_received_date: d(-119), project_name: 'Project ABC — Plant CCTV & Network', project_location: 'Chakan MIDC, Pune', project_type: 'Supply + Installation', salesperson_id: rohan, pm_id: amit, description: '32 IP cameras, NVR, core switch and structured cabling for the Chakan plant.', po_value: 1000000, payment_terms: '70% on delivery, 30% on installation', delivery_date: d(-90), grn_required: 1, warranty_months: 36, amc_months: 0 });
const i1a = item(o1.id, 'IP Camera 4MP', 32, 14000, { serial_tracked: 1 });
const i1b = item(o1.id, 'NVR 64-ch', 1, 95000, { serial_tracked: 1 });
const i1c = item(o1.id, 'Core Switch 24-port', 2, 62500, { serial_tracked: 1 });
const i1d = item(o1.id, 'Installation & cabling', 1, 232000, { requires_purchase: 0 });
const q1 = quote({ order_id: o1.id, order_item_id: i1a.id, vendor_id: abc, qty: 32, price: 11200, selected: 1, quotation_number: 'ABC/Q/551' });
quote({ order_id: o1.id, order_item_id: i1a.id, vendor_id: xyz, qty: 32, price: 11650, quotation_number: 'XYZ/Q/88' });
quote({ order_id: o1.id, order_item_id: i1b.id, vendor_id: abc, qty: 1, price: 76000, selected: 1 });
quote({ order_id: o1.id, order_item_id: i1c.id, vendor_id: xyz, qty: 2, price: 48500, selected: 1 });
const p1a = vpo({ order_id: o1.id, order_item_id: i1a.id, vendor_id: abc, quotation_id: q1.id, vpo_number: 'VPO-26-0101', po_date: d(-112), qty: 32, price: 11200, delivery_date: d(-100) });
const p1b = vpo({ order_id: o1.id, order_item_id: i1b.id, vendor_id: abc, vpo_number: 'VPO-26-0101', po_date: d(-112), qty: 1, price: 76000 });
const p1c = vpo({ order_id: o1.id, order_item_id: i1c.id, vendor_id: xyz, vpo_number: 'VPO-26-0102', po_date: d(-111), qty: 2, price: 48500 });
const pinv = (po, item, vendor, number, qty, price, serials) => save('purchase_invoices', { order_id: po.order_id, purchase_order_id: po.id, order_item_id: item.id, vendor_id: vendor, invoice_number: number, invoice_date: d(-101), qty, value: qty * price, gst_amount: Math.round(qty * price * 0.18), serial_numbers: serials?.join('\n') });
const cams = Array.from({ length: 32 }, (_, k) => `CAM4M-${String(7001 + k)}`);
const pi1a = pinv(p1a, i1a, abc, 'ABC/INV/9921', 32, 11200, cams);
const pi1b = pinv(p1b, i1b, abc, 'ABC/INV/9922', 1, 76000, ['NVR64-A55102']);
const pi1c = pinv(p1c, i1c, xyz, 'XYZ/INV/3310', 2, 48500, ['SW24-88121', 'SW24-88122']);
const receive = (pi, it, serials, start) => serials.forEach(sn => save('stock', { order_id: pi.order_id, order_item_id: it.id, purchase_invoice_id: pi.id, item: it.item, qty: 1, serial_number: sn, warehouse: 'Pune HQ', received_date: d(-99), warranty_start: start, status: 'Installed' }));
receive(pi1a, i1a, cams, d(-62)); receive(pi1b, i1b, ['NVR64-A55102'], d(-62)); receive(pi1c, i1c, ['SW24-88121', 'SW24-88122'], d(-62));
const inv1 = save('invoices', { order_id: o1.id, invoice_type: 'Material', invoice_number: 'INV-2026-0412', invoice_date: d(-96), amount: 700000, gst_amount: 126000, material_covered: 'Cameras, NVR, switches', dispatch_status: 'Dispatched', submitted_to_customer: 1 });
save('dispatches', { order_id: o1.id, invoice_id: inv1.id, dispatch_date: d(-95), courier: 'Safexpress', lr_awb_number: 'SFX88231907', expected_delivery: d(-93), status: 'Delivered', delivery_date: d(-93), delivered_by: 'Safexpress', received_by: 'Stores — Ganesh', customer_rep: 'Meera Iyer', pod_status: 'Delivery Completed' });
upd('orders', o1.id, { grn_status: 'GRN Completed', grn_number: 'APX-GRN-7781', grn_date: d(-90) });
upd('orders', o1.id, { planned_start: d(-80), planned_days: 10, planned_completion: d(-71), actual_completion: d(-73), delay_reason: null, delay_remark: 'Extra engineer on day 3; site ready early.' });
const work1 = ['Rack installation', 'Core switch & UPS', 'CCTV cabling — Block A', 'CCTV cabling — Block B', 'Camera installation — Block A', 'Camera installation — Block B', 'NVR configuration', 'Network testing'];
work1.forEach((w, k) => {
  const eng = [pratik, nandan, karan][k % 3];
  save('plan_days', { order_id: o1.id, day_no: k + 1, date: d(-80 + k), engineer_id: eng, planned_work: w, actual_work: w, progress: 100, status: 'Done' });
  save('daily_reports', { order_id: o1.id, engineer_id: eng, date: d(-80 + k), location: 'Chakan MIDC, Pune', work_assigned: w, work_completed: w, status: 'Completed', time_in: '09:30', time_out: '18:15' });
});
const ir1 = save('installation_reports', { order_id: o1.id, site: 'Chakan MIDC, Pune', scope: '32 cameras, NVR, 2 core switches, cabling', work_completed: 'All cameras live, 30-day recording verified, VLANs configured.', material_installed: '32 × IP Camera 4MP, 1 × NVR 64-ch, 2 × Core Switch', engineers: 'Pratik, Nandan, Karan', completion_date: d(-73), customer_rep: 'Meera Iyer', customer_remarks: 'Good work, clean cabling.', signed: 1, signed_at: d(-72) });
upd('orders', o1.id, { handover_status: 'Handover Completed' });
const inv1b = save('invoices', { order_id: o1.id, invoice_type: 'Installation', invoice_number: 'INV-2026-0533', invoice_date: d(-70), amount: 300000, gst_amount: 54000, material_covered: 'Installation & commissioning', dispatch_status: 'Not Applicable', submitted_to_customer: 1 });
save('invoice_requests', { order_id: o1.id, message: 'Project ABC installation completed. Customer sign-off received. Please raise installation invoice.', status: 'Invoice Submitted to Customer', invoice_id: inv1b.id });
db.prepare('UPDATE invoice_requests SET requested_by = ?, requested_at = ? WHERE order_id = ?').run(amit, d(-72) + ' 17:40', o1.id);
save('payments', { invoice_id: inv1.id, payment_date: d(-60), amount: 826000, mode: 'NEFT / RTGS', reference: 'UTR HDFC0098812' });
save('payments', { invoice_id: inv1b.id, payment_date: d(-20), amount: 200000, mode: 'NEFT / RTGS', reference: 'UTR HDFC0101276' });
save('followups', { invoice_id: inv1b.id, followup_date: d(-5), person_contacted: 'Meera Iyer', customer_response: 'Balance in next payment run.', expected_payment_date: d(4), next_followup_date: d(3) });
const sc1 = save('service_contracts', { customer_id: apex, order_id: o1.id, site: 'Chakan MIDC, Pune', installation_date: d(-73), warranty_months: 36, warranty_start: d(-73), pm_per_year: 4, entitlement: '3 years support · 4 preventive visits per year · next-business-day response', assigned_team: 'Pune service team' });
for (const v of db.prepare('SELECT id, scheduled_date FROM pm_visits WHERE contract_id = ? ORDER BY scheduled_date LIMIT 1').all(sc1.id)) save('pm_visits', { done_date: v.scheduled_date, engineer_id: pratik, status: 'Completed', report: 'Quarterly PM — cleaned cameras, checked recordings.' }, { id: v.id });
save('tickets', { customer_id: apex, order_id: o1.id, contract_id: sc1.id, site: 'Chakan MIDC', equipment: 'IP Camera 4MP', serial_number: cams[4], issue: 'Camera 5 shows no video at night.', complaint_date: d(-40), priority: 'High', engineer_id: nandan, visit_date: d(-39), action_taken: 'Replaced IR board under warranty.', resolved: 1, closure_date: d(-39) });
save('tickets', { customer_id: apex, order_id: o1.id, contract_id: sc1.id, site: 'Chakan MIDC', equipment: 'Core Switch 24-port', serial_number: 'SW24-88121', issue: 'Intermittent network drops in Block B.', complaint_date: d(-12), priority: 'Medium', engineer_id: karan, visit_date: d(-11), action_taken: 'Loose patch cord; re-terminated.', resolved: 1, closure_date: d(-11) });
save('tickets', { customer_id: apex, order_id: o1.id, contract_id: sc1.id, site: 'Chakan MIDC', equipment: 'NVR 64-ch', issue: 'Request: add 4 more cameras to NVR licence.', complaint_date: d(-1), priority: 'Low' });

// ---- 2. Laptop refresh — supply only, purchase partially done (spec Module 3 example)
const o2 = order({ customer_id: nova, po_number: 'NT/PUR/4471', po_date: d(-21), po_received_date: d(-20), project_name: 'Laptop Refresh 2026', project_location: 'Surat HO', project_type: 'Supply Only', salesperson_id: priya, po_value: 1530000, delivery_date: d(5), warranty_months: 36 });
const i2a = item(o2.id, 'HP Laptop', 20, 68000, { serial_tracked: 1 });
const i2b = item(o2.id, 'Switch', 5, 18000);
const i2c = item(o2.id, 'Firewall', 2, 45000, { serial_tracked: 1 });
quote({ order_id: o2.id, order_item_id: i2a.id, vendor_id: abc, qty: 20, price: 59500, selected: 1 });
quote({ order_id: o2.id, order_item_id: i2b.id, vendor_id: xyz, qty: 5, price: 14800, selected: 1 });
quote({ order_id: o2.id, order_item_id: i2c.id, vendor_id: pqr, qty: 2, price: 38000, selected: 1 });
const p2a = vpo({ order_id: o2.id, order_item_id: i2a.id, vendor_id: abc, vpo_number: 'VPO-26-0140', po_date: d(-18), qty: 15, price: 59500, delivery_date: d(-6) });
vpo({ order_id: o2.id, order_item_id: i2b.id, vendor_id: xyz, vpo_number: 'VPO-26-0141', po_date: d(-18), qty: 5, price: 14800 });
vpo({ order_id: o2.id, order_item_id: i2c.id, vendor_id: pqr, vpo_number: 'VPO-26-0142', po_date: d(-17), qty: 1, price: 38000 });
const lap = Array.from({ length: 15 }, (_, k) => `5CD${4120 + k}XQ`);
const pi2 = pinv(p2a, i2a, abc, 'ABC/INV/10112', 15, 59500, lap);
lap.forEach(sn => save('stock', { order_id: o2.id, order_item_id: i2a.id, purchase_invoice_id: pi2.id, item: 'HP Laptop', qty: 1, serial_number: sn, warehouse: 'Surat godown', received_date: d(-5), status: 'Allocated' }));
const inv2 = save('invoices', { order_id: o2.id, invoice_type: 'Material', invoice_number: 'INV-2026-0611', invoice_date: d(-4), amount: 1020000, gst_amount: 183600, material_covered: '15 × HP Laptop', dispatch_status: 'Ready for Dispatch' });
save('dispatches', { order_id: o2.id, invoice_id: inv2.id, dispatch_date: d(-3), courier: 'Blue Dart', lr_awb_number: '90881234567', tracking_number: '90881234567', expected_delivery: d(1), status: 'In Transit' });

// ---- 3. Firewall upgrade — 3 vendor quotes (spec Module 4), installation running late
const o3 = order({ customer_id: orion, po_number: 'OCB/IT/FW/22', po_date: d(-45), po_received_date: d(-44), project_name: 'Firewall Upgrade — DC & DR', project_location: 'Fort, Mumbai', project_type: 'Supply + Installation', salesperson_id: rohan, pm_id: amit, po_value: 560000, delivery_date: d(-20), warranty_months: 36, amc_months: 24, other_costs: 15000 });
const i3a = item(o3.id, 'Firewall', 2, 240000, { serial_tracked: 1 });
const i3b = item(o3.id, 'Configuration & migration', 1, 80000, { requires_purchase: 0 });
quote({ order_id: o3.id, order_item_id: i3a.id, vendor_id: vA, qty: 2, price: 200000, quotation_number: 'VA/771' });
const q3 = quote({ order_id: o3.id, order_item_id: i3a.id, vendor_id: vB, qty: 2, price: 192500, quotation_number: 'VB/1290', selected: 1 });
quote({ order_id: o3.id, order_item_id: i3a.id, vendor_id: vC, qty: 2, price: 197500, quotation_number: 'VC/045' });
const p3 = vpo({ order_id: o3.id, order_item_id: i3a.id, vendor_id: vB, quotation_id: q3.id, vpo_number: 'VPO-26-0120', po_date: d(-40), qty: 2, price: 192500 });
const pi3 = pinv(p3, i3a, vB, 'VB/INV/5521', 2, 192500, ['FGT-1KF-0091', 'FGT-1KF-0092']);
['FGT-1KF-0091', 'FGT-1KF-0092'].forEach(sn => save('stock', { order_id: o3.id, order_item_id: i3a.id, purchase_invoice_id: pi3.id, item: 'Firewall', qty: 1, serial_number: sn, warehouse: 'Mumbai', received_date: d(-30), status: 'Dispatched' }));
const inv3 = save('invoices', { order_id: o3.id, invoice_type: 'Material', invoice_number: 'INV-2026-0570', invoice_date: d(-28), amount: 480000, gst_amount: 86400, dispatch_status: 'Delivered' });
save('dispatches', { order_id: o3.id, invoice_id: inv3.id, dispatch_date: d(-27), courier: 'Own vehicle', expected_delivery: d(-27), status: 'Delivered', delivery_date: d(-27), received_by: 'IT Dept', customer_rep: 'Sanjay Rao', pod_status: 'Delivery Completed' });
upd('orders', o3.id, { planned_start: d(-14), planned_days: 10, planned_completion: d(-5) });
['Rack & power', 'HA cabling', 'Policy migration — DC', 'Policy migration — DR', 'VPN tunnels', 'Failover testing', 'User acceptance', 'Documentation', 'Go-live support', 'Handover'].forEach((w, k) =>
  save('plan_days', { order_id: o3.id, day_no: k + 1, date: d(-14 + k), engineer_id: k < 5 ? karan : nandan, planned_work: w, actual_work: k < 6 ? w : null, progress: k < 6 ? 100 : k === 6 ? 40 : 0, status: k < 6 ? 'Done' : k === 6 ? 'In Progress' : 'Planned', remarks: k === 6 ? 'Bank change-window pending approval' : null }));
save('daily_reports', { order_id: o3.id, engineer_id: nandan, date: d(-1), location: 'Fort, Mumbai', work_assigned: 'User acceptance', work_completed: 'Tested 40% of branch VPNs', pending_work: 'Remaining branches', issues: 'Change window not approved', status: 'Pending Customer' });
save('payments', { invoice_id: inv3.id, payment_date: d(-2), amount: 300000, mode: 'Cheque', reference: 'CHQ 004512' });

// ---- 4. Hospital Wi-Fi — purchase planning
const o4 = order({ customer_id: sunrise, po_number: 'SH/NSK/IT/090', po_date: d(-6), po_received_date: d(-5), project_name: 'Hospital Wi-Fi Rollout', project_location: 'Nashik Road', project_type: 'Supply + Installation', salesperson_id: priya, pm_id: amit, po_value: 1240000, delivery_date: d(20), warranty_months: 12 });
const i4a = item(o4.id, 'Wi-Fi 6 Access Point', 40, 21000, { serial_tracked: 1 });
const i4b = item(o4.id, 'PoE Switch 48-port', 3, 85000, { serial_tracked: 1 });
item(o4.id, 'Survey, cabling & installation', 1, 145000, { requires_purchase: 0 });
quote({ order_id: o4.id, order_item_id: i4a.id, vendor_id: xyz, qty: 40, price: 17600 });
quote({ order_id: o4.id, order_item_id: i4a.id, vendor_id: abc, qty: 40, price: 17950, discount: 5000 });
quote({ order_id: o4.id, order_item_id: i4b.id, vendor_id: pqr, qty: 3, price: 70500 });

// ---- 5. School AMC — service only, renewal coming up
const o5 = order({ customer_id: zenith, po_number: 'ZIS/AMC/2025', po_date: d(-305), po_received_date: d(-304), project_name: 'Campus Network AMC', project_location: 'Baner, Pune', project_type: 'AMC / Service', salesperson_id: rohan, po_value: 180000, amc_months: 12 });
item(o5.id, 'Annual maintenance — network & CCTV', 1, 180000, { requires_purchase: 0 });
const inv5 = save('invoices', { order_id: o5.id, invoice_type: 'Service', invoice_number: 'INV-2025-1190', invoice_date: d(-300), amount: 180000, gst_amount: 32400, dispatch_status: 'Not Applicable', submitted_to_customer: 1 });
save('payments', { invoice_id: inv5.id, payment_date: d(-270), amount: 212400, mode: 'NEFT / RTGS', reference: 'UTR ICIC5512' });
const sc5 = save('service_contracts', { customer_id: zenith, order_id: o5.id, site: 'Baner, Pune', installation_date: d(-304), amc_months: 12, amc_start: d(-304), amc_end: d(60), pm_per_year: 3, entitlement: 'Comprehensive AMC, 3 PM visits', assigned_team: 'Pune service team' });
for (const v of db.prepare('SELECT id, scheduled_date FROM pm_visits WHERE contract_id = ? AND scheduled_date < ? ORDER BY scheduled_date').all(sc5.id, today()))
  save('pm_visits', { done_date: v.scheduled_date, engineer_id: pratik, status: 'Completed', report: 'PM visit — switches, UPS, CCTV health check.' }, { id: v.id });

// ---- 6. Warehouse CCTV — delivered, GRN pending
const o6 = order({ customer_id: blue, po_number: 'BRL/WH/0315', po_date: d(-35), po_received_date: d(-34), project_name: 'Warehouse CCTV', project_location: 'Bhiwandi WH-3', project_type: 'Supply + Installation', salesperson_id: priya, pm_id: amit, po_value: 420000, grn_required: 1, warranty_months: 24 });
const i6 = item(o6.id, 'IP Camera 2MP', 24, 12500, { serial_tracked: 1 });
item(o6.id, 'Installation', 1, 120000, { requires_purchase: 0 });
const q6 = quote({ order_id: o6.id, order_item_id: i6.id, vendor_id: abc, qty: 24, price: 9800, selected: 1 });
const p6 = vpo({ order_id: o6.id, order_item_id: i6.id, vendor_id: abc, quotation_id: q6.id, vpo_number: 'VPO-26-0131', po_date: d(-30), qty: 24, price: 9800 });
const cams6 = Array.from({ length: 24 }, (_, k) => `CAM2M-${3301 + k}`);
const pi6 = pinv(p6, i6, abc, 'ABC/INV/10044', 24, 9800, cams6);
cams6.forEach(sn => save('stock', { order_id: o6.id, order_item_id: i6.id, purchase_invoice_id: pi6.id, item: 'IP Camera 2MP', qty: 1, serial_number: sn, warehouse: 'Bhiwandi', received_date: d(-22), status: 'Dispatched' }));
const inv6 = save('invoices', { order_id: o6.id, invoice_type: 'Material', invoice_number: 'INV-2026-0598', invoice_date: d(-18), amount: 300000, gst_amount: 54000, dispatch_status: 'Delivered' });
save('dispatches', { order_id: o6.id, invoice_id: inv6.id, dispatch_date: d(-17), courier: 'VRL Logistics', lr_awb_number: 'VRL-55102', status: 'Delivered', delivery_date: d(-15), received_by: 'Security desk', customer_rep: 'Farhan Shaikh', pod_status: 'Delivery Completed' });
upd('orders', o6.id, { grn_status: 'GRN Pending' });
save('followups', { invoice_id: inv6.id, followup_date: d(-1), person_contacted: 'Accounts — Imran', customer_response: 'Waiting for GRN before release.', expected_payment_date: d(12), next_followup_date: d(5) });

// ---- 7. Fresh PO
const o7 = order({ customer_id: apex, po_number: 'APX/IT/2026/162', po_date: d(-1), po_received_date: d(0), project_name: 'Admin Block Access Control', project_location: 'Chakan MIDC, Pune', project_type: 'Supply + Installation', salesperson_id: rohan, pm_id: amit, po_value: 365000, delivery_date: d(25), warranty_months: 12 });
item(o7.id, 'Biometric reader', 8, 18500, { serial_tracked: 1 });
item(o7.id, 'Access controller', 2, 42000, { serial_tracked: 1 });
item(o7.id, 'Installation', 1, 133000, { requires_purchase: 0 });

// ---- PM schedule: contracts started at different times so visits land in every state
const pmContract = (c, order, start, perYear, site, months = 24) => save('service_contracts', { customer_id: c, order_id: order?.id ?? null, site, installation_date: d(start), warranty_months: months, warranty_start: d(start), pm_per_year: perYear, entitlement: `${perYear} preventive visits per year`, assigned_team: 'Service team' });
const sc3 = pmContract(orion, o3, -100, 4, 'Fort, Mumbai', 36);   // first visit ~9 days overdue
const sc6 = pmContract(blue, o6, -150, 6, 'Bhiwandi WH-3');       // every 2 months: one done, one missed, next ~33 days away
const sc4 = pmContract(sunrise, null, -89, 4, 'Nashik Road', 12); // first visit in ~2 days (due this month)
const visits = c => db.prepare('SELECT id, scheduled_date FROM pm_visits WHERE contract_id = ? ORDER BY scheduled_date').all(c.id);
const finish = (v, eng, status = 'Completed', report = 'PM visit — cleaned, firmware and health check.') =>
  save('pm_visits', { done_date: status === 'Completed' ? v.scheduled_date : null, engineer_id: eng, status, report }, { id: v.id });
const past6 = visits(sc6).filter(v => v.scheduled_date < d(0));
past6.forEach((v, i) => (i === past6.length - 1 ? finish(v, null, 'Missed', 'Customer site closed — reschedule.') : finish(v, [pratik, ravi][i % 2])));
save('tickets', { customer_id: orion, order_id: o3.id, contract_id: sc3.id, site: 'Fort, Mumbai', equipment: 'Firewall', serial_number: 'FGT-1KF-0091', issue: 'VPN to branch 3 drops every few hours.', complaint_date: d(-3), priority: 'Critical', engineer_id: ravi, visit_date: d(-2), action_taken: 'Rekeyed tunnel, monitoring.', status: 'In Progress' });
save('tickets', { customer_id: blue, order_id: o6.id, contract_id: sc6.id, site: 'Bhiwandi WH-3', equipment: 'IP Camera 2MP', serial_number: cams6[7], issue: 'Camera 8 image is blurry.', complaint_date: d(-6), priority: 'Low', engineer_id: sunita, visit_date: d(-5), action_taken: 'Lens cleaned and refocused.', resolved: 1, closure_date: d(-5) });
save('tickets', { customer_id: sunrise, contract_id: sc4.id, site: 'Nashik Road', equipment: 'Access Point', issue: 'Wi-Fi weak in the OT corridor.', complaint_date: d(-1), priority: 'High' });

// ---- sign-off & handover board: one project at each stage
save('installation_reports', { order_id: o3.id, site: 'Fort, Mumbai', scope: 'Firewall pair in HA, policy migration, VPNs.', work_completed: 'Migration done at DC; DR in progress.', engineers: 'Karan, Nandan', completion_date: d(-1), customer_rep: 'Sanjay Rao' }); // awaiting sign-off
save('installation_reports', { order_id: o6.id, site: 'Bhiwandi WH-3', scope: '24 cameras + NVR.', work_completed: 'All cameras live.', engineers: 'Pratik, Karan', completion_date: d(-3), customer_rep: 'Farhan Shaikh', signed: 1, signed_at: d(-3) }); // signed → handover pending
const o8 = order({ customer_id: zenith, po_number: 'ZIS/IT/2026/07', po_date: d(-60), po_received_date: d(-59), project_name: 'Library Wi-Fi & CCTV', project_location: 'Baner, Pune', project_type: 'Supply + Installation', salesperson_id: priya, pm_id: amit, po_value: 280000, warranty_months: 12 });
item(o8.id, 'Installation & commissioning', 1, 280000, { requires_purchase: 0 });
upd('orders', o8.id, { planned_start: d(-30), planned_days: 6, planned_completion: d(-25), actual_completion: d(-26) });
save('installation_reports', { order_id: o8.id, site: 'Baner, Pune', scope: 'Library Wi-Fi and CCTV.', work_completed: 'Installed and tested.', engineers: 'Pratik', completion_date: d(-26), customer_rep: 'Kavita Menon', signed: 1, signed_at: d(-25) });
upd('orders', o8.id, { handover_status: 'Handover Completed' }); // done → invoice request pending

// ---- renewals (spec Module 24 examples)
const ren = r => save('renewals', { salesperson_id: rohan, ...r });
ren({ customer_id: zenith, order_id: o5.id, contract_id: sc5.id, product_service: 'AMC', description: 'Campus network AMC', start_date: d(-304), expiry_date: d(60), value: 195000, status: 'Follow-up', expected_renewal_date: d(45) });
ren({ customer_id: orion, order_id: o3.id, product_service: 'Firewall Subscription', description: 'UTM bundle — 2 × firewall', start_date: d(-170), expiry_date: d(195), value: 140000, status: 'Pending' });
ren({ customer_id: blue, product_service: 'Backup', description: 'Cloud backup 2 TB', start_date: d(-79), expiry_date: d(286), value: 48000, status: 'Not Started' });
ren({ customer_id: sunrise, product_service: 'Antivirus', description: 'Endpoint protection — 250 seats', start_date: d(-340), expiry_date: d(25), value: 112000, status: 'Quoted', quotation_ref: 'Q-REN-0412' });
ren({ customer_id: nova, product_service: 'Software License', description: 'Microsoft 365 Business — 80 users', start_date: d(-400), expiry_date: d(-35), value: 520000, status: 'Won' });

for (const { id } of db.prepare('SELECT id FROM orders').all()) store.orderChanged(ctx, id);
console.log(`Seeded: ${db.prepare('SELECT COUNT(*) n FROM orders').get().n} POs, ${db.prepare('SELECT COUNT(*) n FROM invoices').get().n} invoices, ${db.prepare('SELECT COUNT(*) n FROM stock').get().n} stock rows. Demo users sign in with password "demo123" (e.g. rohan, amit, pratik, sneha, rahul, vikram).`);
