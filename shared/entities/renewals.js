import { entity, text, textarea, money, date, choice, ref, files } from '../schema.js';
import { addDays, addMonths, daysBetween } from '../format.js';

export const RENEWAL_TYPES = ['AMC', 'Service Contract', 'Firewall Subscription', 'Antivirus', 'Backup', 'Cloud Services', 'Software License', 'Support Contract', 'Warranty Extension', 'Other'];
export const RENEWAL_STATUS = ['Not Started', 'Pending', 'Follow-up', 'Quoted', 'Won', 'Lost'];

/** Next term after renewal r, starting `start` (default: day after expiry), same length; whole-month terms stay whole months. */
export function nextTerm(r, start = addDays(r.expiry_date, 1)) {
  const days = daysBetween(r.start_date, r.expiry_date), m = Math.round(days / 30.44);
  const monthly = m > 0 && addDays(addMonths(r.start_date, m), -1) === r.expiry_date;
  return { start_date: start, expiry_date: monthly ? addDays(addMonths(start, m), -1) : addDays(start, days) };
}

// Module 24 / 25 — recurring business. A won renewal links the new PO and a successor renewal; history is kept.
export const renewals = entity({
  name: 'renewals', module: 'renewals', label: 'Renewal', prefix: 'REN', display: 'description', sort: 'expiry_date',
  fields: {
    customer_id: ref('customers', 'Customer', { required: true }),
    product_service: choice('Product / Service', RENEWAL_TYPES, { required: true }),
    description: text('Description'),
    order_id: ref('orders', 'Original PO / Project', { filterBy: 'customer_id' }),
    contract_id: ref('service_contracts', 'Service Contract', { filterBy: 'customer_id' }),
    start_date: date('Start', { required: true }),
    expiry_date: date('Expiry', { required: true }),
    value: money('Renewal Value'),
    salesperson_id: ref('users', 'Salesperson', { where: { role: 'sales' } }),
    status: choice('Renewal Status', RENEWAL_STATUS, { default: 'Not Started' }),
    expected_renewal_date: date('Expected Renewal Date'),
    quotation_ref: text('Renewal Quotation Ref'),
    quotation: files('Renewal Quotation'),
    new_order_id: ref('orders', 'New PO', { filterBy: 'customer_id' }),
    previous_id: ref('renewals', 'Renews'),
    lost_reason: textarea('Lost Reason', { full: true, show: d => d.status === 'Lost' }),
  },
  computed: { days_remaining: { type: 'int', label: 'Days Remaining' } },
  list: ['customer_id', 'product_service', 'start_date', 'expiry_date', 'days_remaining', 'value', 'status'],
});

export const renewal_activities = entity({
  name: 'renewal_activities', module: 'renewals', label: 'Renewal Activity', plural: 'Renewal Activities', display: 'notes', sort: '-date',
  fields: {
    renewal_id: ref('renewals', 'Renewal', { required: true }),
    date: date('Date', { required: true }),
    type: choice('Type', ['Call', 'Meeting', 'Email', 'Quotation', 'Note'], { default: 'Call' }),
    notes: textarea('Discussion', { full: true, required: true }),
    next_date: date('Next Follow-up'),
    user_id: ref('users', 'By', { readonly: true }),
  },
  list: ['date', 'type', 'notes', 'next_date', 'user_id'],
});
