import type { SQL } from "bun";

export async function isOrganizationCurrencyLocked(
  db: SQL,
  organizationId: string,
): Promise<boolean> {
  const [row] = await db<{ locked: boolean }[]>`
    SELECT (
      EXISTS (SELECT 1 FROM public.wallet_transactions WHERE organization_id = ${organizationId}::uuid LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.payment_orders WHERE organization_id = ${organizationId}::uuid LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.subscriptions WHERE organization_id = ${organizationId}::uuid LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.usage_charges WHERE organization_id = ${organizationId}::uuid LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.enterprise_member_allocations WHERE organization_id = ${organizationId}::uuid LIMIT 1)
    ) AS locked
  `;
  return Boolean(row?.locked);
}
