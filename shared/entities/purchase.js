import { entity, text, textarea, num, money, pct, date, bool, choice, ref, files } from '../schema.js';
import { round2 } from '../format.js';

export const vendors = entity({
  name: 'vendors', module: 'purchase', label: 'Vendor', prefix: 'VEN', display: 'name', sort: 'name',
  fields: {
    name: text('Vendor Name', { required: true }),
    contact_person: text('Contact Person'),
    phone: text('Phone'),
    email: text('Email'),
    gstin: text('GSTIN'),
    address: textarea('Address', { full: true }),
    remarks: textarea('Remarks', { full: true }),
  },
  list: ['code', 'name', 'contact_person', 'phone', 'gstin'],
});

/** (qty × price − discount + freight + other) × (1 + GST%) */
export const landedCost = d => {
  const base = (+d.qty || 0) * (+d.price || 0) - (+d.discount || 0) + (+d.freight || 0) + (+d.other_charges || 0);
  return round2(base * (1 + (+d.gst_pct || 0) / 100));
};

// Module 4 — every vendor quote for a PO line; all are kept, one is finalized (selected).
export const quotations = entity({
  name: 'quotations', module: 'purchase', label: 'Vendor Quotation', prefix: 'VQ', display: 'quotation_number',
  fields: {
    order_id: ref('orders', 'Customer PO', { required: true }),
    order_item_id: ref('order_items', 'Product', { required: true, filterBy: 'order_id' }),
    vendor_id: ref('vendors', 'Vendor', { required: true }),
    quotation_number: text('Quotation Number'),
    quotation_date: date('Quotation Date'),
    qty: num('Quantity', { required: true }),
    price: money('Unit Price', { required: true, help: 'Without GST' }),
    discount: money('Discount', { help: 'Total discount amount' }),
    gst_pct: pct('GST %', { default: 18 }),
    freight: money('Freight'),
    other_charges: money('Other Charges'),
    final_cost: money('Final Purchase Cost', { readonly: true, calc: landedCost }),
    payment_terms: text('Payment Terms'),
    delivery_timeline: text('Delivery Timeline'),
    selected: bool('Finalized Vendor', { default: 0, help: 'Selecting one un-selects the other quotes for this product' }),
    quotation_attachment: files('Quotation Attachment'),
    remarks: textarea('Remarks', { full: true }),
  },
  list: ['order_item_id', 'vendor_id', 'qty', 'price', 'gst_pct', 'final_cost', 'selected'],
});

// Module 6 — purchase order to vendor (one row per product line; lines share vpo_number).
export const purchase_orders = entity({
  name: 'purchase_orders', module: 'purchase', label: 'Purchase Order', prefix: 'VPO', display: 'vpo_number',
  fields: {
    order_id: ref('orders', 'Customer PO', { required: true }),
    order_item_id: ref('order_items', 'Product', { required: true, filterBy: 'order_id' }),
    vendor_id: ref('vendors', 'Vendor', { required: true }),
    quotation_id: ref('quotations', 'From Quotation', { filterBy: 'order_id' }),
    vpo_number: text('PO Number', { required: true }),
    po_date: date('PO Date'),
    qty: num('Quantity', { required: true }),
    price: money('Purchase Price', { required: true, help: 'Unit price without GST' }),
    gst_pct: pct('GST %', { default: 18 }),
    total: money('Total With GST', { readonly: true, calc: d => round2((+d.qty || 0) * (+d.price || 0) * (1 + (+d.gst_pct || 0) / 100)) }),
    delivery_date: date('Delivery Date'),
    payment_terms: text('Payment Terms'),
    status: choice('Status', ['Issued', 'Partially Received', 'Received', 'Cancelled'], { default: 'Issued' }),
    po_attachment: files('Purchase Order Attachment'),
  },
  list: ['vpo_number', 'vendor_id', 'order_item_id', 'qty', 'price', 'total', 'status'],
});

// Module 6 — vendor's invoice for purchased material.
export const purchase_invoices = entity({
  name: 'purchase_invoices', module: 'purchase', label: 'Purchase Invoice', prefix: 'PINV', display: 'invoice_number',
  fields: {
    order_id: ref('orders', 'Customer PO', { required: true }),
    purchase_order_id: ref('purchase_orders', 'Purchase Order', { filterBy: 'order_id' }),
    vendor_id: ref('vendors', 'Vendor', { required: true }),
    order_item_id: ref('order_items', 'Product', { filterBy: 'order_id' }),
    invoice_number: text('Purchase Invoice Number', { required: true }),
    invoice_date: date('Invoice Date'),
    qty: num('Quantity'),
    value: money('Purchase Value', { help: 'Without GST' }),
    gst_amount: money('GST'),
    total: money('Total Value', { readonly: true, calc: d => round2((+d.value || 0) + (+d.gst_amount || 0)) }),
    serial_numbers: textarea('Serial Numbers', { full: true, help: 'One per line, wherever applicable' }),
    received_status: choice('Material Received', ['Not Received', 'Partially Received', 'Received'], { default: 'Not Received' }),
    invoice_upload: files('Invoice Upload'),
  },
  list: ['invoice_number', 'invoice_date', 'vendor_id', 'order_id', 'value', 'total', 'received_status'],
});
