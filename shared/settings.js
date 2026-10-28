// Configurable values (Admin → Settings). Stored as JSON in the `settings` table; these are defaults.
export const SETTINGS = {
  company_name: { label: 'Company name', default: 'Digiteq' },
  warranty_alert_days: { label: 'Warranty alerts (days before expiry)', default: [180, 90, 60, 30], help: 'Module 23: 180 internal · 90 sales/accounts · 60 renewal follow-up · 30 high priority' },
  renewal_alert_days: { label: 'Renewal alerts (days before expiry)', default: [90, 60, 30] },
  due_soon_days: { label: 'Invoice “Due Soon” window (days)', default: 7 },
  default_credit_days: { label: 'Default credit days when PO has none', default: 30 },
  pm_visits_per_year: { label: 'Default preventive maintenance visits / year', default: 4 },
};
