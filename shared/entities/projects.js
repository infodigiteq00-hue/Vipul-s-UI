import { entity, text, textarea, int, date, choice, ref, files } from '../schema.js';
import { daysBetween, today } from '../format.js';

const plural = n => `${n} day${n === 1 ? '' : 's'}`;
/** Module 14 — planned vs actual completion. days > 0 = late, < 0 = early/ahead (open projects count against `now`). */
export function variance(planned, actual, now = today()) {
  if (!planned) return { days: null, label: 'Not planned', tone: 'gray' };
  const days = daysBetween(planned, actual || now);
  if (actual) return days < 0 ? { days, label: `Completed ${plural(-days)} early`, tone: 'green' }
    : days > 0 ? { days, label: `Delayed by ${plural(days)}`, tone: 'red' } : { days, label: 'On time', tone: 'green' };
  return days > 0 ? { days, label: `Overdue by ${plural(days)}`, tone: 'red' }
    : days === 0 ? { days, label: 'Due today', tone: 'orange' }
    : days >= -7 ? { days, label: `Due in ${plural(-days)}`, tone: 'orange' } : { days, label: 'On track', tone: 'blue' };
}

export const REPORT_STATUS = ['Not Started', 'In Progress', 'Completed', 'Blocked', 'Pending Material', 'Pending Customer', 'Delayed'];

// Module 12 — PM's day-wise plan (Day 1 … Day N) with engineer assignment and actuals.
export const plan_days = entity({
  name: 'plan_days', module: 'projects', label: 'Plan Day', display: 'planned_work', sort: 'day_no',
  fields: {
    order_id: ref('orders', 'Project', { required: true }),
    day_no: int('Day', { required: true }),
    date: date('Date'),
    engineer_id: ref('users', 'Engineer', { where: { role: 'engineer' } }),
    planned_work: text('Planned Work'),
    actual_work: text('Actual Work'),
    progress: int('Progress %', { default: 0 }),
    status: choice('Status', ['Planned', 'In Progress', 'Done', 'Delayed'], { default: 'Planned' }),
    remarks: textarea('Remarks', { full: true }),
    photos: files('Photos'),
  },
  list: ['day_no', 'date', 'engineer_id', 'planned_work', 'actual_work', 'progress', 'status'],
});

// Module 13 — engineer's daily activity report.
export const daily_reports = entity({
  name: 'daily_reports', module: 'projects', label: 'Daily Report', prefix: 'DR', display: 'work_assigned', sort: '-date',
  fields: {
    engineer_id: ref('users', 'Engineer', { required: true, where: { role: 'engineer' } }),
    date: date('Date', { required: true }),
    order_id: ref('orders', 'Project', { required: true }),
    plan_day_id: ref('plan_days', 'Plan Day', { filterBy: 'order_id' }),
    location: text('Location'),
    work_assigned: textarea('Work Assigned'),
    work_completed: textarea('Work Completed'),
    pending_work: textarea('Pending Work'),
    issues: textarea('Issues Faced'),
    material_required: textarea('Material Required'),
    customer_remarks: textarea('Customer Remarks'),
    time_in: text('Time In', { help: 'HH:MM' }),
    time_out: text('Time Out', { help: 'HH:MM' }),
    status: choice('Status', REPORT_STATUS, { default: 'In Progress' }),
    photos: files('Photos'),
    documents: files('Documents'),
  },
  list: ['date', 'engineer_id', 'order_id', 'work_assigned', 'status'],
});
