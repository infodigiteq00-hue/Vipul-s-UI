import { entity, text, textarea, date, datetime, bool, choice, ref, files } from '../schema.js';

export const HANDOVER_DOCS = {
  ho_installation_report: 'Installation report',
  ho_as_built: 'As-built documents',
  ho_configuration: 'Configuration documents',
  ho_warranty: 'Warranty documents',
  ho_manuals: 'Manuals',
  ho_test_reports: 'Test reports',
  ho_training: 'Training confirmation',
  ho_other: 'Other project documents',
};
export const INVOICE_REQUEST_STATUS = ['Invoice Request Pending', 'Invoice to be Raised', 'Invoice Raised', 'Invoice Number Entered', 'Invoice Submitted to Customer'];
/** Report statuses that count as "customer sign-off received" (Module 15). */
export const SIGNED_OFF = ['Signed', 'Overridden'];
/** Module 17 default PM → Accounts confirmation. */
export const invoiceMessage = (project, overridden) =>
  `${project} installation completed. ${overridden ? 'Customer sign-off overridden by management.' : 'Customer sign-off received.'} Please raise installation invoice.`;

// Module 15 — installation report, generated from project data, signed by the customer.
export const installation_reports = entity({
  name: 'installation_reports', module: 'completion', label: 'Installation Report', prefix: 'IR', display: 'code',
  fields: {
    order_id: ref('orders', 'Project', { required: true }),
    site: text('Site'),
    scope: textarea('Scope', { full: true }),
    work_completed: textarea('Work Completed', { full: true }),
    material_installed: textarea('Material Installed', { full: true }),
    engineers: text('Engineer Details', { full: true }),
    completion_date: date('Completion Date'),
    customer_rep: text('Customer Representative'),
    customer_remarks: textarea('Customer Remarks', { full: true }),
    photos: files('Photos'),
    signature: files('Customer Signature', { signature: true }),
    signed: bool('Signed by Customer'),
    signed_at: date('Signed On'),
    override: bool('Management Override', { help: 'Complete without customer sign-off (admin only)' }),
    override_reason: textarea('Override Reason', { full: true, show: d => !!+d.override }),
    status: choice('Status', ['Draft', 'Sent for Sign-off', 'Signed', 'Overridden'], { readonly: true, default: 'Draft' }),
  },
  list: ['code', 'order_id', 'completion_date', 'customer_rep', 'status'],
});

// Module 17 — PM → Accounts: "installation done, sign-off received, raise invoice". Kept for audit.
export const invoice_requests = entity({
  name: 'invoice_requests', module: 'completion', label: 'Invoice Request', prefix: 'IRQ', display: 'code',
  fields: {
    order_id: ref('orders', 'Project', { required: true }),
    message: textarea('Message', { full: true }),
    requested_by: ref('users', 'Confirmed By (PM)', { readonly: true }),
    requested_at: datetime('Confirmed At', { readonly: true }),
    status: choice('Accounts Status', INVOICE_REQUEST_STATUS, { default: 'Invoice Request Pending' }),
    invoice_id: ref('invoices', 'Invoice', { filterBy: 'order_id', help: 'Required from “Invoice Number Entered”' }),
    remarks: textarea('Remarks', { full: true }),
    status_by: ref('users', 'Status Updated By', { readonly: true }),
    status_at: datetime('Status Updated At', { readonly: true }),
  },
  list: ['code', 'order_id', 'requested_by', 'requested_at', 'status', 'invoice_id'],
});
