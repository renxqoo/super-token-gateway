import { asc, eq } from "drizzle-orm";
import { AMOUNT_DECIMALS } from "@gateway/kernel";
import {
  classifyGatewayCreditSync,
  previewCreditWrite,
  resolveEffectiveAccountCreditPolicy,
  type PlatformDefaultCreditPolicy,
} from "../credit-policy.ts";
import {
  billingAccountCreditPolicies,
  billingAccounts,
  type CreditDefaultDebtPolicy,
  type WalletPolicyValue,
} from "../db/schema.ts";
import { safeFormatAtoms, type ConsoleDeps } from "./shared.ts";

const PREVIEW_LIMIT = 500;

export async function previewDefaultCreditPolicyUpdate(params: {
  deps: ConsoleDeps;
  currency: string;
  existing: PlatformDefaultCreditPolicy;
  proposedDefault: PlatformDefaultCreditPolicy;
  nextDebtPolicy: CreditDefaultDebtPolicy;
}) {
  const { deps, currency, existing, proposedDefault, nextDebtPolicy } = params;
  const accountRows = await deps.orm
    .select({
      account: billingAccounts,
      policyRow: billingAccountCreditPolicies,
    })
    .from(billingAccounts)
    .leftJoin(
      billingAccountCreditPolicies,
      eq(billingAccountCreditPolicies.billingAccountId, billingAccounts.id),
    )
    .where(eq(billingAccounts.currency, currency))
    .orderBy(asc(billingAccounts.createdAt), asc(billingAccounts.id));

  let matchedInheritCount = 0;
  let skippedCustomCount = 0;
  let skippedEnterpriseCount = 0;
  let willAdoptCustomCount = 0;
  let willFreezeCount = 0;
  let pinEligibleCount = 0;
  let conflictCount = 0;
  let failedCount = 0;
  const items: Record<string, unknown>[] = [];
  const policyChanged = proposedDefault.defaultWalletPolicy !== existing.defaultWalletPolicy;

  for (const { account, policyRow } of accountRows) {
    const limitMode = policyRow?.creditLimitMode ?? "INHERIT";
    const policyMode = policyRow?.walletPolicyMode ?? "INHERIT";
    if (account.enterpriseManaged) {
      if (policyMode !== "INHERIT" || !policyChanged) {
        skippedEnterpriseCount++;
        continue;
      }
    } else if (limitMode === "CUSTOM" && policyMode === "CUSTOM") {
      skippedCustomCount++;
      continue;
    }
    matchedInheritCount++;
    if (items.length >= PREVIEW_LIMIT) continue;

    const effective = resolveEffectiveAccountCreditPolicy({
      enterpriseManaged: account.enterpriseManaged,
      accountPolicy: policyRow ?? null,
      platformDefault: proposedDefault,
    });
    if (!account.gatewaySynced) {
      const currentEffective = resolveEffectiveAccountCreditPolicy({
        enterpriseManaged: account.enterpriseManaged,
        accountPolicy: policyRow ?? null,
        platformDefault: existing,
      });
      items.push({
        billing_account_id: account.id,
        org_id: account.orgId,
        name: account.name,
        currency: account.currency,
        credit_limit_mode: limitMode,
        wallet_policy_mode: policyMode,
        current_credit_limit_atoms: currentEffective.creditLimitAtoms,
        current_credit_limit_decimal: safeFormatAtoms(currentEffective.creditLimitAtoms),
        next_credit_limit_atoms: effective.creditLimitAtoms,
        next_credit_limit_decimal: safeFormatAtoms(effective.creditLimitAtoms),
        current_debt_atoms: "0",
        current_debt_decimal: safeFormatAtoms("0"),
        current_policy: currentEffective.walletPolicy,
        next_policy: effective.walletPolicy,
        will_freeze: false,
        pin_eligible: false,
        action:
          currentEffective.creditLimitAtoms === effective.creditLimitAtoms &&
          currentEffective.walletPolicy === effective.walletPolicy
            ? "UNCHANGED"
            : "UPDATE",
      });
      continue;
    }

    try {
      const raw = await deps.gateway.getWallet(account.gatewayBillingAccountId, account.currency);
      const wallet = {
        credit_limit_atoms: String(raw.credit_limit_atoms ?? "0"),
        policy: String(raw.policy ?? "GIFT_FIRST") as WalletPolicyValue,
        credit_policy_version: String(raw.credit_policy_version ?? "0"),
        debt_atoms: String(raw.debt_atoms ?? "0"),
        freeze_reason: (raw.freeze_reason as string | null | undefined) ?? null,
      };
      const projected = previewCreditWrite(policyRow, wallet);
      const decision = projected.conflict
        ? { action: "CONFLICT" as const, reason: projected.conflict }
        : classifyGatewayCreditSync({
            gatewaySynced: true,
            enterpriseManaged: account.enterpriseManaged,
            accountPolicy: projected.row,
            platformDefault: proposedDefault,
            gatewayWallet: projected.wallet,
          });
      const actionableDebtExceedsNext =
        (decision.action === "UPDATE" || decision.action === "PIN_CUSTOM") &&
        !account.enterpriseManaged &&
        limitMode === "INHERIT" &&
        BigInt(wallet.debt_atoms) > BigInt(effective.creditLimitAtoms);
      if (decision.action === "ADOPT_CUSTOM") {
        willAdoptCustomCount++;
      } else if (decision.action === "CONFLICT") {
        conflictCount++;
      } else if (actionableDebtExceedsNext) {
        pinEligibleCount++;
      }
      const nextLimit =
        decision.action === "ADOPT_CUSTOM" || decision.action === "PIN_CUSTOM"
          ? projected.wallet.credit_limit_atoms
          : effective.creditLimitAtoms;
      const exposure = BigInt(wallet.debt_atoms) + BigInt(String(raw.credit_reserved_atoms ?? "0"));
      const willFreeze = decision.action !== "CONFLICT" && exposure > BigInt(nextLimit);
      if (willFreeze) willFreezeCount++;
      items.push({
        billing_account_id: account.id,
        org_id: account.orgId,
        name: account.name,
        currency: account.currency,
        credit_limit_mode: limitMode,
        wallet_policy_mode: policyMode,
        current_credit_limit_atoms: wallet.credit_limit_atoms,
        current_credit_limit_decimal: safeFormatAtoms(wallet.credit_limit_atoms),
        next_credit_limit_atoms: nextLimit,
        next_credit_limit_decimal: safeFormatAtoms(nextLimit),
        current_debt_atoms: wallet.debt_atoms,
        current_debt_decimal: safeFormatAtoms(wallet.debt_atoms),
        current_policy: wallet.policy,
        next_policy: decision.action === "ADOPT_CUSTOM" ? wallet.policy : effective.walletPolicy,
        will_freeze: willFreeze,
        pin_eligible: actionableDebtExceedsNext,
        ...(actionableDebtExceedsNext
          ? {
              pinned_credit_limit_atoms: projected.wallet.credit_limit_atoms,
              will_freeze_if_pinned: exposure > BigInt(projected.wallet.credit_limit_atoms),
            }
          : {}),
        action: decision.action === "MARK_SYNCED" ? "UNCHANGED" : decision.action,
        ...(decision.action === "CONFLICT" ? { error: decision.reason } : {}),
      });
    } catch (err) {
      failedCount++;
      items.push({
        billing_account_id: account.id,
        org_id: account.orgId,
        name: account.name,
        currency: account.currency,
        ok: false,
        action: "FAILED",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    dry_run: true,
    is_lowering:
      BigInt(proposedDefault.defaultCreditLimitAtoms) < BigInt(existing.defaultCreditLimitAtoms),
    scale: AMOUNT_DECIMALS,
    currency,
    default_credit_limit_atoms: proposedDefault.defaultCreditLimitAtoms,
    default_credit_limit_decimal: safeFormatAtoms(proposedDefault.defaultCreditLimitAtoms),
    default_wallet_policy: proposedDefault.defaultWalletPolicy,
    debt_policy: nextDebtPolicy,
    revision: existing.revision,
    matched_inherit_count: matchedInheritCount,
    skipped_custom_count: skippedCustomCount,
    skipped_enterprise_count: skippedEnterpriseCount,
    will_adopt_custom_count: willAdoptCustomCount,
    will_freeze_count: willFreezeCount,
    pin_eligible_count: pinEligibleCount,
    conflict_count: conflictCount,
    failed_count: failedCount,
    truncated: matchedInheritCount > PREVIEW_LIMIT,
    items,
  };
}
