import { eq } from "drizzle-orm";
import { GatewayError } from "@gateway/contracts";
import { SERVICE_POINTS } from "@gateway/kernel";
import { recordAuditLog, type AuthUser } from "./auth.ts";
import {
  billingAccounts,
  type ConsoleDrizzle,
  type WalletPolicyMode,
  type WalletPolicyValue,
} from "./db/schema.ts";
import {
  classifyGatewayCreditSync,
  creditVersionDrift,
  matchesCreditWrite,
  readAccountCreditPolicy,
  resolveWalletCreditMetadata,
  readPlatformDefaultCreditPolicy,
  resolveEffectiveAccountCreditPolicy,
  upsertAccountPolicyState,
  type BillingAccountRow,
  type GatewayWalletState,
} from "./credit-policy.ts";
import {
  creditConflict,
  currentModes,
  isCreditConflict,
  recoverCreditWrite,
  stageCreditWrite,
} from "./credit-policy-write.ts";
import type { GatewayClient } from "./gateway-client.ts";
import { errMsg, LOCK_NS, type EntityLocker } from "./sync-state.ts";

export type AccountCreditSyncResult = {
  billingAccountId: string;
  orgId: string;
  name: string;
  currency: string;
  action: "SYNCED" | "UPDATED" | "ADOPT_CUSTOM" | "PIN_CUSTOM" | "CONFLICT" | "FAILED";
  ok: boolean;
  currentCreditLimitAtoms?: string;
  creditLimitAtoms?: string;
  currentPolicy?: WalletPolicyValue;
  nextPolicy?: WalletPolicyValue;
  debtAtoms?: string;
  freezeReason?: string | null;
  gatewayVersion?: string;
  initializedCreditVersion?: string;
  error?: string;
};

function parseGatewayWalletState(raw: Record<string, unknown>): GatewayWalletState {
  return {
    credit_limit_atoms: String(raw.credit_limit_atoms ?? "0"),
    policy: String(raw.policy ?? "GIFT_FIRST") as WalletPolicyValue,
    credit_policy_version: String(raw.credit_policy_version ?? "0"),
    debt_atoms: String(raw.debt_atoms ?? "0"),
    freeze_reason: (raw.freeze_reason as string | null | undefined) ?? null,
  };
}

export async function syncBillingAccountCreditPolicyLocked(
  orm: ConsoleDrizzle,
  gateway: GatewayClient,
  billingAccount: BillingAccountRow,
  options: { isInitialSync?: boolean; actor?: AuthUser; throwOnTransientError?: boolean } = {},
): Promise<AccountCreditSyncResult> {
  const { id, orgId, name, currency } = billingAccount;
  const base = { billingAccountId: id, orgId, name, currency };
  let row = await readAccountCreditPolicy(orm, id);
  let staged = false;
  try {
    const raw = await gateway.getWallet(billingAccount.gatewayBillingAccountId, currency);
    const initialRecovery = options.isInitialSync && row?.gatewayWrite?.initial;
    const resetConflict =
      row?.enterpriseResetPending &&
      (row.syncStatus === "CONFLICT" || creditVersionDrift(row, raw));
    const recovered = resetConflict
      ? { row, wallet: raw }
      : await recoverCreditWrite(orm, gateway, billingAccount, row, raw);
    row = recovered.row;
    const wallet = parseGatewayWalletState(recovered.wallet);
    const def = await readPlatformDefaultCreditPolicy(orm, currency);
    const modes = currentModes(row);
    const revision = row?.desiredRevision ?? 1;
    const decision = row?.enterpriseResetPending
      ? {
          action: "UPDATE" as const,
          expectedVersion: wallet.credit_policy_version,
          creditLimitAtoms: "0",
          policy:
            modes.customWalletPolicy ??
            (row.lastSyncedGatewayVersion === null && wallet.credit_policy_version !== "0"
              ? wallet.policy
              : def.defaultWalletPolicy),
        }
      : classifyGatewayCreditSync({
          gatewaySynced: billingAccount.gatewaySynced,
          enterpriseManaged: billingAccount.enterpriseManaged,
          accountPolicy: row,
          platformDefault: def,
          gatewayWallet: wallet,
        });
    if (decision.action === "CONFLICT") throw creditConflict(decision.reason);
    const result = {
      ...base,
      ok: true,
      currentCreditLimitAtoms: wallet.credit_limit_atoms,
      currentPolicy: wallet.policy,
      debtAtoms: wallet.debt_atoms,
    };
    if (decision.action === "MARK_SYNCED" || decision.action === "ADOPT_CUSTOM") {
      const adopt = decision.action === "ADOPT_CUSTOM";
      const nextRevision = revision + Number(adopt);
      await orm.transaction(async (tx) => {
        await upsertAccountPolicyState(tx, {
          billingAccountId: id,
          ...modes,
          ...(adopt
            ? {
                creditLimitMode: billingAccount.enterpriseManaged ? "INHERIT" : "CUSTOM",
                customCreditLimitAtoms: billingAccount.enterpriseManaged
                  ? null
                  : wallet.credit_limit_atoms,
                walletPolicyMode: "CUSTOM",
                customWalletPolicy: wallet.policy,
                gatewayWrite: null,
              }
            : {}),
          desiredRevision: nextRevision,
          syncedRevision: nextRevision,
          appliedDefaultRevision: def.revision,
          lastSyncedGatewayVersion: wallet.credit_policy_version,
          syncStatus: "SYNCED",
          lastSyncError: null,
        });
        if (adopt)
          await recordAuditLog(tx, {
            actor: options.actor ?? null,
            orgId,
            action: "system.finance.credit_policy_adopted_custom",
            targetType: "billing_account",
            targetId: id,
            metadata: {
              currency,
              credit_limit_atoms: wallet.credit_limit_atoms,
              policy: wallet.policy,
              gateway_version: wallet.credit_policy_version,
            },
          });
      });
      return {
        ...result,
        action: adopt ? "ADOPT_CUSTOM" : "SYNCED",
        creditLimitAtoms: wallet.credit_limit_atoms,
        nextPolicy: wallet.policy,
        gatewayVersion: wallet.credit_policy_version,
        freezeReason: wallet.freeze_reason ?? null,
        ...(initialRecovery ? { initializedCreditVersion: wallet.credit_policy_version } : {}),
      };
    }
    const pin = decision.action === "PIN_CUSTOM";
    const limit = pin ? decision.customLimit : decision.creditLimitAtoms;
    const policy = pin ? decision.nextPolicy : decision.policy;
    const nextModes = {
      ...modes,
      ...(pin ? { creditLimitMode: "CUSTOM" as const, customCreditLimitAtoms: limit } : {}),
      ...(row?.enterpriseResetPending &&
      row.lastSyncedGatewayVersion === null &&
      wallet.credit_policy_version !== "0" &&
      modes.walletPolicyMode === "INHERIT"
        ? { walletPolicyMode: "CUSTOM" as const, customWalletPolicy: policy }
        : {}),
    };
    const audit = pin
      ? {
          actor: options.actor ? { id: options.actor.id, email: options.actor.email } : null,
          action: "admin.finance.credit_policy_pinned_indebted",
          metadata: {
            currency,
            pinned_credit_limit_atoms: limit,
            debt_atoms: wallet.debt_atoms,
            platform_default_credit_limit_atoms: def.defaultCreditLimitAtoms,
            reason: "grandfathered_on_default_lower",
          },
        }
      : undefined;
    let applied = wallet;
    if (pin && !decision.needsPolicyUpdate) {
      await orm.transaction(async (tx) => {
        await upsertAccountPolicyState(tx, {
          billingAccountId: id,
          ...nextModes,
          desiredRevision: revision + 1,
          syncedRevision: revision + 1,
          appliedDefaultRevision: def.revision,
          lastSyncedGatewayVersion: wallet.credit_policy_version,
          gatewayWrite: null,
          syncStatus: "SYNCED",
          lastSyncError: null,
          updatedBy: options.actor?.id ?? null,
        });
        await recordAuditLog(tx, { ...audit!, orgId, targetType: "billing_account", targetId: id });
      });
    } else {
      staged = true;
      applied = parseGatewayWalletState(
        await stageCreditWrite(
          orm,
          gateway,
          billingAccount,
          row,
          nextModes,
          revision + Number(pin),
          {
            expectedVersion: wallet.credit_policy_version,
            creditLimitAtoms: limit,
            policy,
            initial: !!options.isInitialSync,
            confirmed: false,
            defaultRevision: def.revision,
            ...(audit ? { audit } : {}),
          },
          recovered.wallet,
        ),
      );
    }
    return {
      ...result,
      action: pin ? "PIN_CUSTOM" : "UPDATED",
      creditLimitAtoms: applied.credit_limit_atoms,
      nextPolicy: applied.policy,
      freezeReason: applied.freeze_reason ?? null,
      gatewayVersion: applied.credit_policy_version,
      ...(options.isInitialSync && !pin
        ? { initializedCreditVersion: applied.credit_policy_version }
        : {}),
    };
  } catch (err) {
    const conflict = isCreditConflict(err);
    if (!staged)
      await upsertAccountPolicyState(orm, {
        billingAccountId: id,
        ...currentModes(row),
        desiredRevision: row?.desiredRevision ?? 1,
        syncedRevision: row?.syncedRevision ?? 0,
        appliedDefaultRevision: row?.appliedDefaultRevision ?? 0,
        lastSyncedGatewayVersion: row?.lastSyncedGatewayVersion ?? null,
        syncStatus: conflict ? "CONFLICT" : "FAILED",
        lastSyncError: errMsg(err),
      });
    if (options.throwOnTransientError) throw err;
    return { ...base, action: conflict ? "CONFLICT" : "FAILED", ok: false, error: errMsg(err) };
  }
}

export function createCreditPolicySync(
  gateway: GatewayClient,
  withEntityLock: EntityLocker,
  syncBillingAccountLocked: (
    orm: ConsoleDrizzle,
    billingAccountId: string,
    resolvingCreditConflict?: boolean,
  ) => Promise<{ account: BillingAccountRow; initializedCreditVersion: string | undefined }>,
) {
  async function finishAdmission(orm: ConsoleDrizzle, account: BillingAccountRow) {
    return account.gatewaySynced
      ? account
      : (await syncBillingAccountLocked(orm, account.id)).account;
  }
  return {
    inspectAccountWallet(
      billingAccountId: string,
      includeLots: boolean,
      lotScope?: "all" | "pool" | "member",
    ) {
      return withEntityLock(LOCK_NS.billingAccount, billingAccountId, async (orm) => {
        const [billingAccount] = await orm
          .select()
          .from(billingAccounts)
          .where(eq(billingAccounts.id, billingAccountId))
          .limit(1);
        if (!billingAccount) throw new GatewayError(404, "not_found", "Billing account not found");
        const [accountPolicy, platformDefault] = await Promise.all([
          readAccountCreditPolicy(orm, billingAccountId),
          readPlatformDefaultCreditPolicy(orm, billingAccount.currency),
        ]);
        const effectiveLotScope = lotScope ?? (billingAccount.enterpriseManaged ? "pool" : "all");
        const wallet =
          billingAccount.gatewaySynced ||
          accountPolicy?.syncStatus === "CONFLICT" ||
          accountPolicy?.gatewayWrite
            ? await gateway.getWallet(
                billingAccount.gatewayBillingAccountId,
                billingAccount.currency,
                includeLots,
                effectiveLotScope,
              )
            : null;
        const meta = resolveWalletCreditMetadata({
          enterpriseManaged: billingAccount.enterpriseManaged,
          gatewaySynced: billingAccount.gatewaySynced,
          ...(wallet
            ? {
                gatewayVersion: String(wallet.credit_policy_version),
                gatewayLimit: String(wallet.credit_limit_atoms),
                gatewayPolicy: String(wallet.policy),
              }
            : {}),
          accountPolicy,
          platformDefault,
        });
        if (
          accountPolicy &&
          meta.creditSyncStatus === "CONFLICT" &&
          accountPolicy.syncStatus !== "CONFLICT"
        ) {
          await upsertAccountPolicyState(orm, {
            ...accountPolicy,
            syncStatus: "CONFLICT",
            lastSyncError: meta.creditSyncError,
          });
        }
        return { billingAccount, wallet, meta };
      });
    },
    syncAccountCreditPolicy(
      billingAccountId: string,
      options: { actor?: AuthUser } = {},
    ): Promise<AccountCreditSyncResult> {
      return withEntityLock(LOCK_NS.billingAccount, billingAccountId, async (orm) => {
        const [account] = await orm
          .select()
          .from(billingAccounts)
          .where(eq(billingAccounts.id, billingAccountId))
          .limit(1);
        if (!account) {
          throw new GatewayError(404, "not_found", "Billing account not found");
        }
        return syncBillingAccountCreditPolicyLocked(orm, gateway, account, options);
      });
    },
    configureAccountCreditPolicy(input: {
      billingAccountId: string;
      actor: AuthUser;
      currency?: string;
      expectedVersion: string;
      creditLimitMode?: WalletPolicyMode;
      creditLimitAtoms?: string;
      walletPolicyMode?: WalletPolicyMode;
      policy?: WalletPolicyValue;
    }) {
      return withEntityLock(LOCK_NS.billingAccount, input.billingAccountId, async (orm) => {
        const { account, initializedCreditVersion } = await syncBillingAccountLocked(
          orm,
          input.billingAccountId,
          true,
        );
        if (account.currency === SERVICE_POINTS) {
          throw new GatewayError(
            409,
            "points_credit_unsupported",
            "Points accounts are prepaid and spend gift points first",
          );
        }
        const targetCurrency = (input.currency ?? account.currency).toUpperCase();
        if (targetCurrency !== account.currency) {
          throw new GatewayError(
            400,
            "currency_mismatch",
            `Wallet currency must match billing account currency ${account.currency}`,
          );
        }
        const [original, platformDefault, observed] = await Promise.all([
          readAccountCreditPolicy(orm, account.id),
          readPlatformDefaultCreditPolicy(orm, targetCurrency),
          gateway.getWallet(account.gatewayBillingAccountId, targetCurrency),
        ]);
        if (
          account.enterpriseManaged &&
          (input.creditLimitMode === "CUSTOM" ||
            (input.creditLimitAtoms !== undefined && BigInt(input.creditLimitAtoms) > 0n))
        ) {
          throw new GatewayError(
            400,
            "validation_error",
            "Enterprise-managed billing accounts cannot configure custom credit limits",
          );
        }
        const { row: existing, wallet: rawWallet } = await recoverCreditWrite(
          orm,
          gateway,
          account,
          original,
          observed,
        );
        const drift = creditVersionDrift(existing, rawWallet);
        if (drift) throw creditConflict(drift);
        const current = parseGatewayWalletState(rawWallet);
        const unadoptedLegacy =
          (existing === null || existing.lastSyncedGatewayVersion === null) &&
          initializedCreditVersion === undefined &&
          (input.creditLimitMode === undefined || input.walletPolicyMode === undefined);
        const legacyWallet = unadoptedLegacy ? current : undefined;
        const isLegacyCustom =
          legacyWallet !== undefined && legacyWallet.credit_policy_version !== "0";
        const nextLimitMode: WalletPolicyMode = account.enterpriseManaged
          ? "INHERIT"
          : (input.creditLimitMode ??
            (input.creditLimitAtoms !== undefined
              ? "CUSTOM"
              : isLegacyCustom
                ? "CUSTOM"
                : (existing?.creditLimitMode ?? "INHERIT")));
        const nextPolicyMode: WalletPolicyMode =
          input.walletPolicyMode ??
          (input.policy !== undefined
            ? "CUSTOM"
            : isLegacyCustom
              ? "CUSTOM"
              : (existing?.walletPolicyMode ?? "INHERIT"));
        let nextCustomLimit: string | null = null;
        if (nextLimitMode === "CUSTOM") {
          nextCustomLimit =
            input.creditLimitAtoms ??
            existing?.customCreditLimitAtoms ??
            current.credit_limit_atoms;
        }
        let nextCustomPolicy: WalletPolicyValue | null = null;
        if (nextPolicyMode === "CUSTOM") {
          nextCustomPolicy = input.policy ?? existing?.customWalletPolicy ?? current.policy;
        }
        const effective = resolveEffectiveAccountCreditPolicy({
          enterpriseManaged: account.enterpriseManaged,
          accountPolicy: {
            creditLimitMode: nextLimitMode,
            customCreditLimitAtoms: nextCustomLimit,
            walletPolicyMode: nextPolicyMode,
            customWalletPolicy: nextCustomPolicy,
          },
          platformDefault,
        });
        const expectedVersion =
          input.expectedVersion === "0" && initializedCreditVersion !== undefined
            ? initializedCreditVersion
            : input.expectedVersion;
        const requestKey = JSON.stringify([
          input.actor.id,
          input.expectedVersion,
          input.creditLimitMode,
          input.creditLimitAtoms,
          input.walletPolicyMode,
          input.policy,
        ]);
        const previous = existing?.gatewayWrite;
        if (
          previous?.confirmed &&
          previous.requestKey === requestKey &&
          matchesCreditWrite(previous, rawWallet)
        ) {
          return {
            account: await finishAdmission(orm, account),
            wallet: rawWallet,
            effective,
            platformDefault,
          };
        }
        const wallet = await stageCreditWrite(
          orm,
          gateway,
          account,
          existing,
          {
            creditLimitMode: nextLimitMode,
            customCreditLimitAtoms: nextCustomLimit,
            walletPolicyMode: nextPolicyMode,
            customWalletPolicy: nextCustomPolicy,
          },
          (existing?.desiredRevision ?? 0) + 1,
          {
            expectedVersion,
            creditLimitAtoms: effective.creditLimitAtoms,
            policy: effective.walletPolicy,
            defaultRevision: platformDefault.revision,
            initial: false,
            confirmed: false,
            requestKey,
            audit: {
              actor: { id: input.actor.id, email: input.actor.email },
              action: "admin.finance.credit_policy",
              metadata: {
                currency: targetCurrency,
                credit_limit_mode: nextLimitMode,
                credit_limit_atoms: effective.creditLimitAtoms,
                wallet_policy_mode: nextPolicyMode,
                policy: effective.walletPolicy,
              },
            },
          },
          rawWallet,
        );
        return { account: await finishAdmission(orm, account), wallet, effective, platformDefault };
      });
    },
    reconcileAccountCreditPolicy(input: {
      billingAccountId: string;
      actor: AuthUser;
      resolution: "ADOPT_GATEWAY_AS_CUSTOM" | "FORCE_INHERIT_DEFAULT";
      reason?: string;
    }) {
      return withEntityLock(LOCK_NS.billingAccount, input.billingAccountId, async (orm) => {
        const { account } = await syncBillingAccountLocked(orm, input.billingAccountId, true);
        const [existing, platformDefault, rawWallet] = await Promise.all([
          readAccountCreditPolicy(orm, account.id),
          readPlatformDefaultCreditPolicy(orm, account.currency),
          gateway.getWallet(account.gatewayBillingAccountId, account.currency),
        ]);
        const currentWallet = parseGatewayWalletState(rawWallet);
        const nextRev = (existing?.desiredRevision ?? 0) + 1;
        if (input.resolution === "ADOPT_GATEWAY_AS_CUSTOM") {
          if (
            existing?.enterpriseResetPending ||
            (existing?.gatewayWrite &&
              !existing.gatewayWrite.confirmed &&
              existing.gatewayWrite.expectedVersion === currentWallet.credit_policy_version)
          )
            throw creditConflict("Pending credit write must be fenced with FORCE_INHERIT_DEFAULT");
          if (account.enterpriseManaged && BigInt(currentWallet.credit_limit_atoms) > 0n) {
            throw new GatewayError(
              400,
              "validation_error",
              "Enterprise-managed billing accounts cannot adopt a non-zero credit limit; use FORCE_INHERIT_DEFAULT",
            );
          }
          const adoptedLimitMode: WalletPolicyMode = account.enterpriseManaged
            ? "INHERIT"
            : "CUSTOM";
          const adoptedLimitAtoms = account.enterpriseManaged
            ? null
            : currentWallet.credit_limit_atoms;
          await orm.transaction(async (tx) => {
            await upsertAccountPolicyState(tx, {
              gatewayWrite: null,
              enterpriseResetPending: false,
              billingAccountId: account.id,
              creditLimitMode: adoptedLimitMode,
              customCreditLimitAtoms: adoptedLimitAtoms,
              walletPolicyMode: "CUSTOM",
              customWalletPolicy: currentWallet.policy,
              desiredRevision: nextRev,
              syncedRevision: nextRev,
              appliedDefaultRevision: platformDefault.revision,
              lastSyncedGatewayVersion: currentWallet.credit_policy_version,
              syncStatus: "SYNCED",
              lastSyncError: null,
              updatedBy: input.actor.id,
            });
            await recordAuditLog(tx, {
              actor: input.actor,
              orgId: account.orgId,
              action: "admin.finance.credit_policy_reconciled",
              targetType: "billing_account",
              targetId: account.id,
              metadata: {
                resolution: input.resolution,
                currency: account.currency,
                credit_limit_atoms: adoptedLimitAtoms ?? "0",
                policy: currentWallet.policy,
                gateway_version: currentWallet.credit_policy_version,
                ...(input.reason ? { reason: input.reason } : {}),
              },
            });
          });
          return {
            account: await finishAdmission(orm, account),
            wallet: rawWallet,
            effective: resolveEffectiveAccountCreditPolicy({
              enterpriseManaged: account.enterpriseManaged,
              accountPolicy: {
                creditLimitMode: adoptedLimitMode,
                customCreditLimitAtoms: adoptedLimitAtoms,
                walletPolicyMode: "CUSTOM",
                customWalletPolicy: currentWallet.policy,
              },
              platformDefault,
            }),
            platformDefault,
          };
        }
        const effective = resolveEffectiveAccountCreditPolicy({
          enterpriseManaged: account.enterpriseManaged,
          accountPolicy: null,
          platformDefault,
        });
        const pending = existing?.gatewayWrite;
        const requestKey = JSON.stringify([
          input.resolution,
          input.actor.id,
          input.reason,
          platformDefault.revision,
        ]);
        if (pending && pending.requestKey === requestKey && existing?.syncStatus !== "CONFLICT") {
          const { wallet } = await recoverCreditWrite(orm, gateway, account, existing, rawWallet);
          if (matchesCreditWrite(pending, wallet))
            return {
              account: await finishAdmission(orm, account),
              wallet,
              effective,
              platformDefault,
            };
        }
        const wallet = await stageCreditWrite(
          orm,
          gateway,
          account,
          existing,
          currentModes(null),
          nextRev,
          {
            expectedVersion: currentWallet.credit_policy_version,
            creditLimitAtoms: effective.creditLimitAtoms,
            policy: effective.walletPolicy,
            defaultRevision: platformDefault.revision,
            initial: false,
            confirmed: false,
            requestKey,
            audit: {
              actor: { id: input.actor.id, email: input.actor.email },
              action: "admin.finance.credit_policy_reconciled",
              metadata: {
                resolution: input.resolution,
                currency: account.currency,
                credit_limit_atoms: effective.creditLimitAtoms,
                policy: effective.walletPolicy,
                ...(input.reason ? { reason: input.reason } : {}),
              },
            },
          },
          rawWallet,
        );
        return { account: await finishAdmission(orm, account), wallet, effective, platformDefault };
      });
    },
    applyBatchAccountCreditPolicy(input: {
      billingAccountId: string;
      actor: AuthUser;
      mode: WalletPolicyMode;
      reason: string;
      onlyInherited?: boolean;
      creditLimitAtoms?: string;
      policy?: WalletPolicyValue;
    }) {
      return withEntityLock(LOCK_NS.billingAccount, input.billingAccountId, async (orm) => {
        const { account, initializedCreditVersion } = await syncBillingAccountLocked(
          orm,
          input.billingAccountId,
        );
        if (account.enterpriseManaged) {
          return { account, skipped: true as const, skippedReason: "enterprise_managed" as const };
        }
        const [original, platformDefault, observed] = await Promise.all([
          readAccountCreditPolicy(orm, account.id),
          readPlatformDefaultCreditPolicy(orm, account.currency),
          gateway.getWallet(account.gatewayBillingAccountId, account.currency),
        ]);
        const { row: existing, wallet: rawWallet } = await recoverCreditWrite(
          orm,
          gateway,
          account,
          original,
          observed,
        );
        if (input.onlyInherited && existing && existing.creditLimitMode !== "INHERIT") {
          return { account, skipped: true as const, skippedReason: "custom_credit_limit" as const };
        }
        const nextLimitMode: WalletPolicyMode = input.mode;
        const nextCustomLimit = nextLimitMode === "CUSTOM" ? (input.creditLimitAtoms ?? "0") : null;
        let nextPolicyMode: WalletPolicyMode =
          input.policy !== undefined
            ? "CUSTOM"
            : input.mode === "INHERIT"
              ? "INHERIT"
              : (existing?.walletPolicyMode ?? "INHERIT");
        let resolvedPolicy: WalletPolicyValue | null =
          nextPolicyMode === "CUSTOM"
            ? (input.policy ?? existing?.customWalletPolicy ?? null)
            : null;
        const w = parseGatewayWalletState(rawWallet);
        const unadoptedLegacy =
          initializedCreditVersion === undefined &&
          (existing === null || existing.lastSyncedGatewayVersion === null) &&
          w.credit_policy_version !== "0";
        if (input.onlyInherited && unadoptedLegacy) {
          return {
            account,
            skipped: true as const,
            skippedReason: "legacy_custom_credit_limit" as const,
          };
        }
        const priorLimit = w.credit_limit_atoms;
        const priorPolicy = w.policy;
        if (unadoptedLegacy && input.mode === "CUSTOM" && input.policy === undefined) {
          nextPolicyMode = "CUSTOM";
          resolvedPolicy = priorPolicy;
        } else if (nextPolicyMode === "CUSTOM" && resolvedPolicy === null) {
          resolvedPolicy = priorPolicy;
        }
        const modes = {
          creditLimitMode: nextLimitMode,
          customCreditLimitAtoms: nextCustomLimit,
          walletPolicyMode: nextPolicyMode,
          customWalletPolicy: resolvedPolicy,
        };
        const effective = resolveEffectiveAccountCreditPolicy({
          enterpriseManaged: account.enterpriseManaged,
          accountPolicy: modes,
          platformDefault,
        });
        const drift = creditVersionDrift(existing, rawWallet);
        if (drift) throw creditConflict(drift);
        const requestKey = JSON.stringify([
          "batch",
          input.actor.id,
          input.mode,
          input.creditLimitAtoms,
          input.policy,
          input.onlyInherited ?? false,
          input.reason,
        ]);
        const previous = existing?.gatewayWrite;
        const replay =
          previous?.confirmed &&
          previous.requestKey === requestKey &&
          matchesCreditWrite(previous, rawWallet) &&
          previous.creditLimitAtoms === effective.creditLimitAtoms &&
          previous.policy === effective.walletPolicy;
        const applied = replay
          ? rawWallet
          : await stageCreditWrite(
              orm,
              gateway,
              account,
              existing,
              modes,
              (existing?.desiredRevision ?? 0) + 1,
              {
                expectedVersion: w.credit_policy_version,
                creditLimitAtoms: effective.creditLimitAtoms,
                policy: effective.walletPolicy,
                defaultRevision: platformDefault.revision,
                initial: false,
                confirmed: false,
                requestKey,
                audit: {
                  actor: { id: input.actor.id, email: input.actor.email },
                  action: "admin.finance.credit_policy",
                  metadata: {
                    source: "batch",
                    reason: input.reason,
                    currency: account.currency,
                    credit_limit_mode: nextLimitMode,
                    wallet_policy_mode: nextPolicyMode,
                    credit_limit_atoms: effective.creditLimitAtoms,
                    policy: effective.walletPolicy,
                  },
                },
              },
              rawWallet,
            );
        return {
          account,
          skipped: false as const,
          priorLimit,
          priorPolicy,
          applied,
          creditLimitMode: nextLimitMode,
          walletPolicyMode: nextPolicyMode,
        };
      });
    },
  };
}

export type CreditPolicySync = ReturnType<typeof createCreditPolicySync>;
