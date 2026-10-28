import { entity, text, textarea, num, date, choice, ref } from '../schema.js';

// Module 7 — Purchased → Received → Stock. Serial-tracked items get one row per serial (qty 1).
export const stock = entity({
  name: 'stock', module: 'inventory', label: 'Material Receipt', plural: 'Stock', prefix: 'STK', display: 'item',
  fields: {
    order_id: ref('orders', 'Allocated Customer / Project'),
    order_item_id: ref('order_items', 'PO Line', { filterBy: 'order_id' }),
    purchase_invoice_id: ref('purchase_invoices', 'Purchase Invoice', { filterBy: 'order_id' }),
    item: text('Material', { required: true }),
    qty: num('Quantity Received', { required: true, default: 1 }),
    received_date: date('Received Date'),
    serial_number: text('Serial Number'),
    batch_number: text('Batch Number'),
    warehouse: text('Warehouse / Location'),
    warranty_start: date('Warranty Start'),
    warranty_end: date('Warranty End'),
    status: choice('Status', ['In Stock', 'Allocated', 'Dispatched', 'Installed'], { default: 'In Stock' }),
    remarks: textarea('Remarks', { full: true }),
  },
  computed: { warranty_days_left: num('Warranty Days Left'), customer: { type: 'text', label: 'Customer' } },
  list: ['code', 'item', 'qty', 'serial_number', 'warehouse', 'order_id', 'warranty_end', 'status'],
});
