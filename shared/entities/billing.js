import { entity, text, textarea, money, date, bool, choice, ref, files } from '../schema.js';
import { round2 } from '../format.js';

export const DISPATCH_STATUS = ['Dispatch Pending', 'Ready for Dispatch', 'Dispatched', 'In Transit', 'Delivered'];
export const PAYMENT_STATUS = ['Not Due', 'Due Soon', 'Payment Follow-up', 'Overdue', 'Partially Paid', 'Fully Paid'];

// Module 2 / 8 / 17 / 18 — one PO → any number of customer invoices.
export const invoices = entity({
  name: 'invoices', module: 'billing', label: 'Customer Invoice', prefix: 'INV', display: 'invoice_number',
  fields: {
    order_id: ref('orders', 'Customer PO', { required: true }),
    invoice_type: choice('Invoice Type', ['Material', 'Installation', 'Service', 'Final', 'Other'], { default: 'Material' }),
    invoice_number: text('Invoice Number', { required: true }),
    invoice_date: date('Invoice Date', { required: true }),
    amount: money('Billing Amount Without GST', { required: true }),
    gst_amount: money('GST'),
    total: money('Billing Amount With GST', { readonly: true, calc: d => round2((+d.amount || 0) + (+d.gst_amount || 0)) }),
    allow_over_billing: bool('Allow Over-billing', { help: 'Material billing may exceed the PO value by 0.5% at most unless ticked', show: d => (d.invoice_type ?? 'Material') === 'Material' }),
    material_covered: textarea('Material Covered', { full: true }),
    due_date: date('Due Date', { help: 'Blank = invoice date + PO credit days' }),
    dispatch_status: choice('Dispatch Status', [...DISPATCH_STATUS, 'Not Applicable'], { default: 'Dispatch Pending' }),
    payment_status: choice('Payment Status', PAYMENT_STATUS, { readonly: true, default: 'Not Due' }),
    submitted_to_customer: bool('Submitted to Customer'),
    tally_ref: text('Tally Invoice Ref'),
    invoice_pdf: files('Invoice PDF'),
    remarks: textarea('Remarks', { full: true }),
  },
  computed: { paid: money('Paid'), balance: money('Balance'), days_overdue: { type: 'int', label: 'Days Pending' } },
  list: ['invoice_number', 'invoice_date', 'order_id', 'invoice_type', 'amount', 'total', 'dispatch_status', 'payment_status'],
});

// Module 8 + 9 — dispatch, transport and proof of delivery for an invoice.
export const dispatches = entity({
  name: 'dispatches', module: 'billing', label: 'Dispatch', prefix: 'DSP', display: 'code',
  fields: {
    order_id: ref('orders', 'Customer PO', { required: true }),
    invoice_id: ref('invoices', 'Invoice', { required: true, filterBy: 'order_id' }),
    dispatch_date: date('Dispatch Date'),
    courier: text('Courier / Transporter'),
    lr_awb_number: text('LR / AWB Number'),
    transporter_details: text('Transporter Details'),
    tracking_number: text('Tracking Number'),
    expected_delivery: date('Delivery Expected Date'),
    status: choice('Dispatch Status', DISPATCH_STATUS, { default: 'Ready for Dispatch' }),
    challan: files('Delivery Challan / LR / AWB'),
    // Module 9 — POD
    delivery_date: date('Delivery Date'),
    delivered_by: text('Delivered By'),
    received_by: text('Received By'),
    customer_rep: text('Customer Representative'),
    pod_document: files('POD Document'),
    pod_photo: files('Photo'),
    pod_remarks: textarea('POD Remarks', { full: true }),
    pod_status: choice('Delivery Status', ['Pending', 'Delivered', 'POD Uploaded', 'Delivery Completed'], { default: 'Pending', readonly: true, help: 'Set by the system; confirm completion on the Dispatch board' }),
  },
  list: ['code', 'invoice_id', 'order_id', 'dispatch_date', 'courier', 'lr_awb_number', 'status', 'pod_status'],
});
