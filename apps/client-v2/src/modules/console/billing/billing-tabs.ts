export const billingTabs = ['topup', 'orders', 'ledger', 'invoices'] as const;
export function resolveBillingTab(value: unknown) {
  return billingTabs.find((tab) => tab === value) ?? 'topup';
}
export type BillingTab = (typeof billingTabs)[number];
