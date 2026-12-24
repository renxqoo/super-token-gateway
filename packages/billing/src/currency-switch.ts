import type { SettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import { readOrgBalanceInTx } from "./hydration.ts";
import * as B from "./types.ts";
import { lockWalletsAsc } from "./wallet-mutations.ts";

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

export async function switchOrganizationCurrency(
  db: SQL,
  qg: B.QuotaGuard | null,
  i: B.SwitchOrganizationCurrencyInput,
): Promise<B.SwitchOrganizationCurrencyResult> {
  const newCurrency = i.newCurrency.trim().toUpperCase();
  if (!newCurrency) {
    throw new B.BillingError("INVALID_ARGUMENT", "newCurrency is required", 400);
  }
  const res = await db.begin("isolation level read committed", async (tx) => {
    const w = (await lockWalletsAsc(tx, [i.organizationId])).get(i.organizationId)!;
    const [cur]: { code: SettlementCurrency; settlement_enabled: boolean }[] =
      await tx`SELECT code, settlement_enabled FROM public.currencies WHERE code = ${newCurrency}`;
    if (!cur) {
      throw new B.BillingError("UNSUPPORTED_CURRENCY", `Currency not found: ${newCurrency}`, 400);
    }
    if (!cur.settlement_enabled) {
      throw new B.BillingError(
        "CURRENCY_DISABLED",
        `Currency is not enabled for settlement: ${newCurrency}`,
        400,
      );
    }
    if (w.currency === cur.code) {
      return {
        organizationId: i.organizationId,
        previousCurrency: w.currency,
        newCurrency: cur.code,
        changed: false,
        snapshot: await readOrgBalanceInTx(tx, i.organizationId),
      };
    }
    try {
      await tx`UPDATE public.organizations SET settlement_currency = ${cur.code} WHERE id = ${i.organizationId}::uuid`;
    } catch (error) {
      if (B.extractPgCode(error) === "23514") {
        throw new B.BillingError(
          "CURRENCY_LOCKED",
          "Organization settlement currency is locked after financial activity",
          409,
          { cause: error },
        );
      }
      throw error;
    }
    return {
      organizationId: i.organizationId,
      previousCurrency: w.currency,
      newCurrency: cur.code,
      changed: true,
      snapshot: await readOrgBalanceInTx(tx, i.organizationId),
    };
  });
  if (qg) await qg.syncBalance(res.snapshot);
  if (qg && res.changed) await qg.publishConfigEpoch();
  return res;
}
