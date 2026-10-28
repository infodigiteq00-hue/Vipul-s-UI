import { entity, text, textarea, int, num, money, pct, date, bool, choice, ref, files } from '../schema.js';
import { round2 } from '../format.js';

export const ORDER_STATUS = [
  'PO Received', 'Purchase Planning', 'Purchase Partially Completed', 'Purchase Completed',
  'Billing Partially Completed', 'Billing Completed', 'Dispatch Partially Completed', 'Dispatch Completed',
  'Delivery Completed', 'Installation Pending', 'Installation In Progress', 'Installation Completed',
  'Handover Pending', 'Handover Completed', 'Payment Pending', 'Order Completed', 'Cancelled',
];
export const PROJECT_TYPES = ['Supply Only', 'Supply + Installation', 'Installation Only', 'AMC / Service', 'Other'];
export const DELAY_REASONS = ['Material Delay', 'Customer Delay', 'Site Not Ready', 'Manpower Issue', 'Technical Issue', 'Vendor Delay', 'Scope Change', 'Approval Pending', 'Other'];
export const needsInstallation = o => o.project_type === 'Supply + Installation' || o.project_type === 'Installation Only' || !!o.installation_required;

export const customers = entity({
  name: 'customers', module: 'sales', label: 'Customer', prefix: 'CUS', display: 'name', sort: 'name',
  fields: {
    name: text('Customer Name', { required: true }),
    contact_person: text('Contact Person'),
    phone: text('Phone'),
    email: text('Email'),
    gstin: text('GSTIN'),
    city: text('City'),
    address: textarea('Address', { full: true }),
    remarks: textarea('Remarks', { full: true }),
  },
  list: ['code', 'name', 'contact_person', 'phone', 'city'],
});

// Module 1 + 10 + 11 + 12/14/16 — one row = one customer PO = one project. Every downstream record carries order_id.
export const orders = entity({
  name: 'orders', module: 'sales', label: 'Customer PO', plural: 'Customer POs', prefix: 'ORD', display: 'project_name',
  fields: {
    customer_id: ref('customers', 'Customer Name', { required: true }),
    po_number: text('PO Number', { required: true }),
    po_date: date('PO Date', { help: 'Date on customer PO' }),
    po_received_date: date('PO Received Date', { help: 'Actual date PO was received' }),
    project_name: text('Project Name', { required: true }),
    project_location: text('Project Location', { help: 'Customer site' }),
    project_type: choice('Project Type', PROJECT_TYPES, { required: true, default: 'Supply Only' }),
    salesperson_id: ref('users', 'Salesperson', { where: { role: 'sales' } }),
    pm_id: ref('users', 'Project Manager', { where: { role: 'pm' } }),
    description: textarea('Description', { full: true, help: 'Product / service details' }),
    po_value: money('PO Value Without GST', { required: true }),
    gst_amount: money('GST'),
    po_value_gst: money('PO Value With GST', { readonly: true, calc: d => round2((+d.po_value || 0) + (+d.gst_amount || 0)) }),
    payment_terms: text('Payment Terms'),
    credit_days: int('Credit Days', { help: 'Used to compute invoice due dates' }),
    delivery_date: date('Delivery Timeline', { help: 'Expected delivery' }),
    installation_required: bool('Installation Required', { calc: d => +needsInstallation(d) }),
    grn_required: bool('GRN Required', { help: 'Not every customer follows GRN' }),
    warranty_months: int('Warranty (months)'),
    amc_months: int('AMC / Support (months)', { help: 'If applicable' }),
    po_attachment: files('PO Attachment', { help: 'Upload original PO' }),
    remarks: textarea('Remarks', { full: true }),
    status: choice('PO Status', ORDER_STATUS, { readonly: true, default: 'PO Received' }),
    cancelled: bool('Cancelled'),
    // Module 10 — GRN (only when grn_required)
    grn_status: choice('GRN Status', ['Not Required', 'GRN Pending', 'GRN Received', 'GRN Completed'], { default: 'Not Required', show: d => !!+d.grn_required }),
    grn_number: text('GRN Number', { show: d => !!+d.grn_required }),
    grn_date: date('GRN Date', { show: d => !!+d.grn_required }),
    grn_document: files('GRN Document', { show: d => !!+d.grn_required }),
    // Module 12 / 14 — planning + variance (written by projects module)
    planned_start: date('Planned Start', { readonly: true }),
    planned_days: int('Planned Days', { readonly: true }),
    planned_completion: date('Planned Completion', { readonly: true }),
    actual_completion: date('Actual Completion', { readonly: true }),
    delay_reason: choice('Variance Reason', DELAY_REASONS, { readonly: true }),
    delay_remark: textarea('Variance Remark', { readonly: true }),
    // Module 16 — handover (written by completion module)
    handover_status: choice('Handover Status', ['Not Applicable', 'Handover Pending', 'Handover Submitted', 'Handover Completed'], { readonly: true, default: 'Not Applicable' }),
    // Module 5 — other project costs (freight, travel, subcontract…)
    other_costs: money('Other Project Costs'),
  },
  computed: {
    billed: money('Billed'),
    pending_billing: money('Pending Billing'),
    received: money('Received'),
    outstanding: money('Outstanding'),
  },
  list: ['code', 'customer_id', 'po_number', 'project_name', 'project_type', 'po_value', 'pending_billing', 'status'],
});

// Module 3 — material required against the PO (selling side). Purchase/stock/billing roll up per line.
export const order_items = entity({
  name: 'order_items', module: 'sales', label: 'PO Line Item', display: 'item', sort: 'id',
  fields: {
    order_id: ref('orders', 'Customer PO', { required: true }),
    item: text('Material / Service', { required: true }),
    description: text('Description'),
    qty: num('Required Qty', { required: true, default: 1 }),
    unit: text('Unit', { default: 'Nos' }),
    sell_price: money('Unit Selling Price', { help: 'Without GST' }),
    gst_pct: pct('GST %', { default: 18 }),
    amount: money('Line Value', { readonly: true, calc: d => round2((+d.qty || 0) * (+d.sell_price || 0)) }),
    requires_purchase: bool('Needs Purchase', { default: 1, help: 'Untick for services / labour' }),
    serial_tracked: bool('Serial Tracked', { help: 'Laptops, servers, firewalls…' }),
  },
  computed: {
    purchased_qty: num('Purchased Qty'),
    pending_qty: num('Pending Qty'),
    received_qty: num('Received Qty'),
    vendor: { type: 'text', label: 'Vendor' },
  },
  list: ['item', 'qty', 'unit', 'sell_price', 'amount', 'purchased_qty', 'pending_qty'],
});
