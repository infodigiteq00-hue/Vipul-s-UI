import { entity, text, textarea, int, date, bool, choice, ref, files } from '../schema.js';

// Module 19 — service record created after project completion (warranty / AMC / support).
export const service_contracts = entity({
  name: 'service_contracts', module: 'service', label: 'Service Contract', prefix: 'SC', display: 'code',
  fields: {
    customer_id: ref('customers', 'Customer', { required: true }),
    order_id: ref('orders', 'Project', { filterBy: 'customer_id' }),
    site: text('Site'),
    installation_date: date('Installation Date'),
    warranty_months: int('Warranty Period (months)'),
    warranty_start: date('Warranty Start'),
    warranty_end: date('Warranty End'),
    amc_months: int('AMC Period (months)'),
    amc_start: date('AMC Start'),
    amc_end: date('AMC End'),
    entitlement: textarea('Service Entitlement', { full: true }),
    pm_per_year: int('Preventive Visits / Year', { help: 'Configurable per contract' }),
    assigned_team: text('Assigned Service Team'),
    status: choice('Status', ['Active', 'Expired', 'Renewed', 'Cancelled'], { default: 'Active' }),
  },
  computed: { warranty_days_left: int('Warranty Days Left'), amc_days_left: int('AMC Days Left') },
  list: ['code', 'customer_id', 'order_id', 'warranty_end', 'amc_end', 'pm_per_year', 'status'],
});

// Module 20 — generated schedule: Year N · PM Visit M.
export const pm_visits = entity({
  name: 'pm_visits', module: 'service', label: 'PM Visit', display: 'code', prefix: 'PM', sort: 'scheduled_date',
  fields: {
    contract_id: ref('service_contracts', 'Contract', { required: true }),
    customer_id: ref('customers', 'Customer', { readonly: true }),
    order_id: ref('orders', 'Project', { readonly: true }),
    year_no: int('Year'),
    visit_no: int('Visit'),
    scheduled_date: date('Scheduled Date', { required: true }),
    done_date: date('Done Date', { help: 'Setting this marks the visit Completed' }),
    engineer_id: ref('users', 'Engineer', { where: { role: 'engineer' } }),
    status: choice('Status', ['Scheduled', 'Completed', 'Missed', 'Cancelled'], { default: 'Scheduled' }),
    report: textarea('Activity / Report', { full: true }),
    photos: files('Photos'),
    service_report: files('Service Report'),
  },
  list: ['scheduled_date', 'customer_id', 'year_no', 'visit_no', 'engineer_id', 'status', 'done_date'],
});

// Module 21 — unlimited troubleshooting / service requests.
export const tickets = entity({
  name: 'tickets', module: 'service', label: 'Service Ticket', prefix: 'TKT', display: 'issue', sort: '-id',
  fields: {
    customer_id: ref('customers', 'Customer', { required: true }),
    order_id: ref('orders', 'Project', { filterBy: 'customer_id' }),
    contract_id: ref('service_contracts', 'Contract', { filterBy: 'customer_id' }),
    site: text('Site'),
    equipment: text('Equipment'),
    serial_number: text('Serial Number'),
    issue: textarea('Issue', { required: true, full: true }),
    complaint_date: date('Complaint Date', { required: true }),
    priority: choice('Priority', ['Low', 'Medium', 'High', 'Critical'], { default: 'Medium' }),
    engineer_id: ref('users', 'Engineer Assigned', { where: { role: 'engineer' } }),
    visit_date: date('Visit Date'),
    action_taken: textarea('Action Taken', { full: true }),
    spare_used: text('Spare Used'),
    resolved: bool('Issue Resolved'),
    customer_remarks: textarea('Customer Remarks'),
    engineer_remarks: textarea('Engineer Remarks'),
    photos: files('Photos'),
    service_report: files('Service Report'),
    signature: files('Customer Signature', { signature: true }),
    closure_date: date('Closure Date'),
    status: choice('Status', ['Open', 'Assigned', 'In Progress', 'Resolved', 'Closed'], { default: 'Open' }),
  },
  list: ['code', 'complaint_date', 'customer_id', 'equipment', 'priority', 'engineer_id', 'status'],
});
