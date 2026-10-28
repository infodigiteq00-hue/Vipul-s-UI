import { entity, text, textarea, money, date, choice, ref, files } from '../schema.js';

export const payments = entity({
  name: 'payments', module: 'accounts', label: 'Payment', prefix: 'PAY', display: 'reference', sort: '-payment_date',
  fields: {
    invoice_id: ref('invoices', 'Invoice', { required: true }),
    order_id: ref('orders', 'Customer PO', { readonly: true }),
    payment_date: date('Payment Date', { required: true }),
    amount: money('Amount', { required: true }),
    mode: choice('Mode', ['NEFT / RTGS', 'Cheque', 'UPI', 'Cash', 'TDS', 'Other'], { default: 'NEFT / RTGS' }),
    reference: text('Reference / UTR'),
    proof: files('Payment Proof'),
    remarks: textarea('Remarks', { full: true }),
  },
  list: ['payment_date', 'invoice_id', 'order_id', 'amount', 'mode', 'reference'],
});

// Module 18 — accounts follow-up log per invoice.
export const followups = entity({
  name: 'followups', module: 'accounts', label: 'Payment Follow-up', display: 'person_contacted', sort: '-followup_date',
  fields: {
    invoice_id: ref('invoices', 'Invoice', { required: true }),
    order_id: ref('orders', 'Customer PO', { readonly: true }),
    followup_date: date('Follow-up Date', { required: true }),
    person_contacted: text('Person Contacted'),
    customer_response: textarea('Customer Response', { full: true }),
    expected_payment_date: date('Expected Payment Date'),
    next_followup_date: date('Next Follow-up Date'),
    remarks: textarea('Remarks', { full: true }),
  },
  list: ['followup_date', 'invoice_id', 'person_contacted', 'expected_payment_date', 'next_followup_date'],
});
