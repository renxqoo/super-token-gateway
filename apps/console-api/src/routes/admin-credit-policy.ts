import { and, asc, eq, inArray, isNull, or, sql, type SQL as DrizzleSQL } from "drizzle-orm";
import { Hono } from "hono";
import {
  fiatCurrencySchema,
  GatewayError,
  requestReservationPolicyInputSchema,
} from "@gateway/contracts";
import { AMOUNT_DECIMALS, SERVICE_POINTS } from "@gateway/kernel";
import { recordAuditLog } from "../auth.ts";
import {
  findStaleCreditPolicyAccountIds,
  creditVersionDrift,
  listPlatformDefaultCreditPolicies,
  readPlatformDefaultCreditPolicy,
  type PlatformDefaultCreditPolicy,
  type PlatformDefaultSummary,
} from "../credit-policy.ts";
import {
  billingAccountCreditPolicies,
  billingAccounts,
  organizations,
  platformCreditDefaultPolicies,
  type WalletPolicyValue,
} from "../db/schema.ts";
import { previewDefaultCreditPolicyUpdate } from "./admin-credit-policy-preview.ts";
import {
  batchCreditPolicySchema,
  creditPolicySchema,
  defaultCreditPolicySchema,
  reconcileCreditPolicySchema,
} from "./admin-wallet-policy-schemas.ts";
import {
  enrichWalletDecimals,
  parseJsonBody,
  parseUuid,
  resolveAtomsAmount,
  safeFormatAtoms,
  toBillingAccountScope,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

const DEFAULT_SYNC_BATCH_LIMIT = 100;
const requestReservationPath = "/internal/v1/request-reservation-policy";

function formatDefaultSummary(item: PlatformDefaultSummary) {
  return {
    currency: item.currency,
    default_credit_limit_atoms: item.defaultCreditLimitAtoms,
    default_credit_limit_decimal: safeFormatAtoms(item.defaultCreditLimitAtoms),
    default_wallet_policy: item.defaultWalletPolicy,
    debt_policy: item.debtPolicy,
    revision: item.revision,
    inherit_account_count: item.inheritAccountCount,
    custom_account_count: item.customAccountCount,
    enterprise_account_count: item.enterpriseAccountCount,
    pending_sync_count: item.pendingSyncCount,
    conflict_count: item.conflictCount,
    updated_by: item.updatedBy,
    updated_at: item.updatedAt ? item.updatedAt.toISOString() : null,
  };
}

function parseCurrencyParam(raw: string): string {
  const parsed = fiatCurrencySchema.safeParse(raw.trim().toUpperCase());
  if (!parsed.success) {
    throw new GatewayError(400, "validation_error", "Credit policies require a fiat currency");
  }
  return parsed.data;
}

export function registerAdminCreditPolicyRoutes({
  app,
  deps,
}: {
  app: Hono<ConsoleEnv>;
  deps: ConsoleDeps;
}) {
  app.get("/finance/credit-policy/request-reservation", async (c) => {
    return c.json(await deps.gateway.request("finance", "GET", requestReservationPath));
  });
  app.put("/finance/credit-policy/request-reservation", async (c) => {
    const body = await parseJsonBody(c, requestReservationPolicyInputSchema);
    const saved = await deps.gateway.request("finance", "PUT", requestReservationPath, body);
    if (!body.dry_run) {
      await recordAuditLog(deps.orm, {
        actor: c.get("user"),
        action: "admin.finance.request_reservation_policy",
        targetType: "request_reservation_policy",
        targetId: "platform",
        metadata: {
          reason: body.reason,
          revision: body.expected_revision + 1,
          default_policy: body.default_policy,
          rules: body.rules,
        },
      });
    }
    return c.json(saved);
  });

  app.post("/finance/billing-accounts/:billingAccountId/credit-policy", async (c) => {
    const actor = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const body = await parseJsonBody(c, creditPolicySchema);
    const hasLimit =
      body.credit_limit_atoms !== undefined || body.credit_limit_decimal !== undefined;
    const creditLimitAtoms = hasLimit
      ? resolveAtomsAmount(body.credit_limit_atoms, body.credit_limit_decimal, {
          field: "credit_limit",
          allowNegative: false,
          allowZero: true,
        })
      : undefined;
    const result = await deps.sync.creditPolicy.configureAccountCreditPolicy({
      billingAccountId,
      actor,
      ...(body.currency ? { currency: body.currency } : {}),
      expectedVersion: body.expected_version,
      ...(body.credit_limit_mode ? { creditLimitMode: body.credit_limit_mode } : {}),
      ...(creditLimitAtoms !== undefined ? { creditLimitAtoms } : {}),
      ...(body.wallet_policy_mode ? { walletPolicyMode: body.wallet_policy_mode } : {}),
      ...(body.policy ? { policy: body.policy } : {}),
    });
    return c.json(
      enrichWalletDecimals({
        ...toBillingAccountScope(result.wallet, billingAccountId),
        synced: true,
        enterprise_managed: result.account.enterpriseManaged,
        credit_limit_mode: result.effective.creditLimitMode,
        wallet_policy_mode: result.effective.walletPolicyMode,
        platform_default_credit_limit_atoms: result.effective.platformDefaultCreditLimitAtoms,
        platform_default_credit_limit_decimal: safeFormatAtoms(
          result.effective.platformDefaultCreditLimitAtoms,
        ),
        platform_default_wallet_policy: result.effective.platformDefaultWalletPolicy,
        credit_sync_status: "SYNCED",
        credit_sync_error: null,
      }),
    );
  });

  app.post("/finance/billing-accounts/:billingAccountId/credit-policy/reconcile", async (c) => {
    const actor = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const body = await parseJsonBody(c, reconcileCreditPolicySchema);
    const result = await deps.sync.creditPolicy.reconcileAccountCreditPolicy({
      billingAccountId,
      actor,
      resolution: body.resolution,
      ...(body.reason ? { reason: body.reason } : {}),
    });
    return c.json(
      enrichWalletDecimals({
        ...toBillingAccountScope(result.wallet, billingAccountId),
        synced: true,
        enterprise_managed: result.account.enterpriseManaged,
        credit_limit_mode: result.effective.creditLimitMode,
        wallet_policy_mode: result.effective.walletPolicyMode,
        platform_default_credit_limit_atoms: result.effective.platformDefaultCreditLimitAtoms,
        platform_default_credit_limit_decimal: safeFormatAtoms(
          result.effective.platformDefaultCreditLimitAtoms,
        ),
        platform_default_wallet_policy: result.effective.platformDefaultWalletPolicy,
        credit_sync_status: "SYNCED",
        credit_sync_error: null,
      }),
    );
  });

  app.get("/finance/credit-policy/defaults", async (c) => {
    const items = await listPlatformDefaultCreditPolicies(deps.orm);
    return c.json({
      scale: AMOUNT_DECIMALS,
      items: items.map(formatDefaultSummary),
    });
  });

  app.put("/finance/credit-policy/defaults/:currency", async (c) => {
    const actor = c.get("user");
    const currency = parseCurrencyParam(c.req.param("currency"));
    const body = await parseJsonBody(c, defaultCreditPolicySchema);
    const hasLimit =
      body.default_credit_limit_atoms !== undefined ||
      body.default_credit_limit_decimal !== undefined;
    const requestedLimitAtoms = hasLimit
      ? resolveAtomsAmount(body.default_credit_limit_atoms, body.default_credit_limit_decimal, {
          field: "default_credit_limit",
          allowNegative: false,
          allowZero: true,
        })
      : undefined;

    if (body.dry_run) {
      const existing = await readPlatformDefaultCreditPolicy(deps.orm, currency);
      if (body.expected_revision !== undefined && existing.revision !== body.expected_revision) {
        throw new GatewayError(
          409,
          "default_credit_revision_conflict",
          `Expected default credit policy revision ${body.expected_revision}, got ${existing.revision}`,
        );
      }
      const nextLimitAtoms = requestedLimitAtoms ?? existing.defaultCreditLimitAtoms;
      const nextPolicy = body.default_wallet_policy ?? existing.defaultWalletPolicy;
      const isLowering = BigInt(nextLimitAtoms) < BigInt(existing.defaultCreditLimitAtoms);
      let nextDebtPolicy = isLowering ? body.debt_policy : "APPLY_AND_FREEZE";
      if (!isLowering && existing.debtPolicy === "PIN_INDEBTED_AS_CUSTOM") {
        const pendingPin = await findStaleCreditPolicyAccountIds(deps.orm, { currency, limit: 1 });
        if (pendingPin.length > 0) {
          nextDebtPolicy = "PIN_INDEBTED_AS_CUSTOM";
        }
      }
      const proposedDefault: PlatformDefaultCreditPolicy = {
        currency,
        defaultCreditLimitAtoms: nextLimitAtoms,
        defaultWalletPolicy: nextPolicy,
        debtPolicy: nextDebtPolicy,
        revision: existing.revision + 1,
        updatedBy: actor.id,
        updatedAt: new Date(),
      };
      return c.json(
        await previewDefaultCreditPolicyUpdate({
          deps,
          currency,
          existing,
          proposedDefault,
          nextDebtPolicy,
        }),
      );
    }

    const saved = await deps.orm.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('platform_credit_default_policies'), hashtext(${currency}))`,
      );
      const [current] = await tx
        .select()
        .from(platformCreditDefaultPolicies)
        .where(eq(platformCreditDefaultPolicies.currency, currency));
      const currentRev = current?.revision ?? 0;
      if (body.expected_revision !== undefined && currentRev !== body.expected_revision) {
        throw new GatewayError(
          409,
          "default_credit_revision_conflict",
          `Expected default credit policy revision ${body.expected_revision}, got ${currentRev}`,
        );
      }
      const currentLimitAtoms = current?.defaultCreditLimitAtoms ?? "0";
      const currentWalletPolicy = current?.defaultWalletPolicy ?? "GIFT_FIRST";
      const nextLimitAtoms = requestedLimitAtoms ?? currentLimitAtoms;
      const nextPolicy = body.default_wallet_policy ?? currentWalletPolicy;
      const isLowering = BigInt(nextLimitAtoms) < BigInt(currentLimitAtoms);
      if (isLowering && !body.reason) {
        throw new GatewayError(
          400,
          "validation_error",
          "reason is required when lowering default credit limit",
        );
      }
      let nextDebtPolicy = isLowering ? body.debt_policy : "APPLY_AND_FREEZE";
      if (!isLowering && current?.debtPolicy === "PIN_INDEBTED_AS_CUSTOM") {
        const pendingPin = await findStaleCreditPolicyAccountIds(tx, { currency, limit: 1 });
        if (pendingPin.length > 0) {
          nextDebtPolicy = "PIN_INDEBTED_AS_CUSTOM";
        }
      }
      const nextRev = currentRev + 1;
      const [row] = await tx
        .insert(platformCreditDefaultPolicies)
        .values({
          currency,
          defaultCreditLimitAtoms: nextLimitAtoms,
          defaultWalletPolicy: nextPolicy,
          debtPolicy: nextDebtPolicy,
          revision: nextRev,
          updatedBy: actor.id,
        })
        .onConflictDoUpdate({
          target: platformCreditDefaultPolicies.currency,
          set: {
            defaultCreditLimitAtoms: nextLimitAtoms,
            defaultWalletPolicy: nextPolicy,
            debtPolicy: nextDebtPolicy,
            revision: nextRev,
            updatedBy: actor.id,
            updatedAt: sql`now()`,
          },
        })
        .returning();
      await recordAuditLog(tx, {
        actor,
        action: "admin.finance.default_credit_policy",
        targetType: "platform_credit_default_policies",
        targetId: currency,
        metadata: {
          currency,
          previous_credit_limit_atoms: currentLimitAtoms,
          default_credit_limit_atoms: nextLimitAtoms,
          previous_wallet_policy: currentWalletPolicy,
          default_wallet_policy: nextPolicy,
          debt_policy: nextDebtPolicy,
          revision: nextRev,
          ...(body.reason ? { reason: body.reason } : {}),
        },
      });
      return row!;
    });
    const effectiveDebtPolicy = saved.debtPolicy;

    const syncedIds = new Set<string>();
    const syncResults: Record<string, unknown>[] = [];
    let syncedCount = 0;
    let updatedCount = 0;
    let adoptedCustomCount = 0;
    let pinnedCustomCount = 0;
    let conflictCount = 0;
    let failedCount = 0;

    const runSyncForId = async (accountId: string) => {
      if (syncedIds.has(accountId)) return;
      syncedIds.add(accountId);
      const res = await deps.sync.creditPolicy.syncAccountCreditPolicy(accountId, {
        actor,
      });
      if (res.action === "UPDATED") {
        updatedCount++;
        syncedCount++;
      } else if (res.action === "SYNCED") {
        syncedCount++;
      } else if (res.action === "ADOPT_CUSTOM") {
        adoptedCustomCount++;
      } else if (res.action === "PIN_CUSTOM") {
        pinnedCustomCount++;
      } else if (res.action === "CONFLICT") {
        conflictCount++;
      } else {
        failedCount++;
      }
      syncResults.push({
        billing_account_id: res.billingAccountId,
        org_id: res.orgId,
        name: res.name,
        currency: res.currency,
        ok: res.ok,
        action: res.action,
        ...(res.currentCreditLimitAtoms !== undefined
          ? {
              current_credit_limit_atoms: res.currentCreditLimitAtoms,
              current_credit_limit_decimal: safeFormatAtoms(res.currentCreditLimitAtoms),
            }
          : {}),
        ...(res.creditLimitAtoms !== undefined
          ? {
              credit_limit_atoms: res.creditLimitAtoms,
              credit_limit_decimal: safeFormatAtoms(res.creditLimitAtoms),
            }
          : {}),
        ...(res.currentPolicy ? { current_policy: res.currentPolicy } : {}),
        ...(res.nextPolicy ? { next_policy: res.nextPolicy } : {}),
        ...(res.debtAtoms !== undefined
          ? {
              debt_atoms: res.debtAtoms,
              debt_decimal: safeFormatAtoms(res.debtAtoms),
            }
          : {}),
        ...(res.freezeReason !== undefined ? { freeze_reason: res.freezeReason } : {}),
        ...(res.error ? { error: res.error } : {}),
      });
    };

    if (effectiveDebtPolicy === "PIN_INDEBTED_AS_CUSTOM" && body.pin_billing_account_ids?.length) {
      const requestedPinIds = body.pin_billing_account_ids.slice(0, DEFAULT_SYNC_BATCH_LIMIT);
      const validPinRows = await deps.orm
        .select({ id: billingAccounts.id })
        .from(billingAccounts)
        .where(
          and(
            eq(billingAccounts.currency, currency),
            eq(billingAccounts.gatewaySynced, true),
            inArray(billingAccounts.id, requestedPinIds),
          ),
        );
      for (const row of validPinRows) {
        await runSyncForId(row.id);
      }
    }

    const staleIds = await findStaleCreditPolicyAccountIds(deps.orm, {
      currency,
      limit: DEFAULT_SYNC_BATCH_LIMIT,
    });
    for (const accountId of staleIds) {
      if (syncedIds.size >= DEFAULT_SYNC_BATCH_LIMIT) break;
      await runSyncForId(accountId);
    }

    const remainingIds = await findStaleCreditPolicyAccountIds(deps.orm, {
      currency,
      limit: 1001,
    });

    return c.json({
      dry_run: false,
      scale: AMOUNT_DECIMALS,
      currency: saved.currency,
      default_credit_limit_atoms: saved.defaultCreditLimitAtoms,
      default_credit_limit_decimal: safeFormatAtoms(saved.defaultCreditLimitAtoms),
      default_wallet_policy: saved.defaultWalletPolicy,
      debt_policy: saved.debtPolicy,
      revision: saved.revision,
      updated_by: saved.updatedBy,
      updated_at: saved.updatedAt.toISOString(),
      synced_count: syncedCount,
      updated_count: updatedCount,
      adopted_custom_count: adoptedCustomCount,
      pinned_custom_count: pinnedCustomCount,
      conflict_count: conflictCount,
      failed_count: failedCount,
      pending_count: remainingIds.length,
      items: syncResults,
    });
  });

  app.post("/finance/credit-policy/batch", async (c) => {
    const actor = c.get("user");
    const body = await parseJsonBody(c, batchCreditPolicySchema);
    const creditLimitAtoms =
      body.mode === "CUSTOM"
        ? resolveAtomsAmount(body.credit_limit_atoms, body.credit_limit_decimal, {
            field: "credit_limit",
            allowNegative: false,
            allowZero: true,
          })
        : undefined;

    const maxBatchSize = 500;
    const sharedConditions: DrizzleSQL[] = [];
    if (body.currency) {
      sharedConditions.push(eq(billingAccounts.currency, body.currency.toUpperCase()));
    }
    if (body.only_inherited) {
      sharedConditions.push(
        or(
          isNull(billingAccountCreditPolicies.creditLimitMode),
          eq(billingAccountCreditPolicies.creditLimitMode, "INHERIT"),
        )!,
      );
    }
    const queryTargets = async (scopeCondition: DrizzleSQL | undefined, limit?: number) => {
      const whereParts = scopeCondition ? [scopeCondition, ...sharedConditions] : sharedConditions;
      const base = deps.orm
        .select({
          account: billingAccounts,
          policyRow: billingAccountCreditPolicies,
        })
        .from(billingAccounts)
        .leftJoin(
          billingAccountCreditPolicies,
          eq(billingAccountCreditPolicies.billingAccountId, billingAccounts.id),
        );
      const filtered = whereParts.length > 0 ? base.where(and(...whereParts)) : base;
      const ordered = filtered.orderBy(asc(billingAccounts.createdAt), asc(billingAccounts.id));
      return limit !== undefined ? ordered.limit(limit) : ordered;
    };

    let targetRows: {
      account: typeof billingAccounts.$inferSelect;
      policyRow: typeof billingAccountCreditPolicies.$inferSelect | null;
    }[] = [];
    if (body.scope === "ALL_BILLING_ACCOUNTS") {
      targetRows = await queryTargets(undefined, maxBatchSize + 1);
    } else if (body.scope === "ORGANIZATION") {
      if (!body.org_id) {
        throw new GatewayError(
          400,
          "validation_error",
          "org_id is required for ORGANIZATION scope",
        );
      }
      targetRows = await queryTargets(eq(billingAccounts.orgId, body.org_id), maxBatchSize + 1);
    } else if (body.scope === "USER") {
      if (!body.user_id) {
        throw new GatewayError(400, "validation_error", "user_id is required for USER scope");
      }
      const ownedOrgs = await deps.orm
        .select({ id: organizations.id, kind: organizations.kind })
        .from(organizations)
        .where(eq(organizations.ownerUserId, body.user_id));
      const orgIds = ownedOrgs.map((o) => o.id);
      if (orgIds.length > 0) {
        if (body.only_default_billing_account) {
          const personalOrg = ownedOrgs.find((o) => o.kind === "PERSONAL");
          const queryUnfiltered = (scopeCond: DrizzleSQL) =>
            deps.orm
              .select({
                account: billingAccounts,
                policyRow: billingAccountCreditPolicies,
              })
              .from(billingAccounts)
              .leftJoin(
                billingAccountCreditPolicies,
                eq(billingAccountCreditPolicies.billingAccountId, billingAccounts.id),
              )
              .where(scopeCond)
              .orderBy(asc(billingAccounts.createdAt), asc(billingAccounts.id))
              .limit(1);
          let defaultRows = personalOrg
            ? await queryUnfiltered(eq(billingAccounts.orgId, personalOrg.id))
            : [];
          if (defaultRows.length === 0) {
            defaultRows = await queryUnfiltered(inArray(billingAccounts.orgId, orgIds));
          }
          targetRows = defaultRows.filter(({ account, policyRow }) => {
            if (body.currency && account.currency !== body.currency.toUpperCase()) return false;
            if (body.only_inherited && (policyRow?.creditLimitMode ?? "INHERIT") !== "INHERIT") {
              return false;
            }
            return true;
          });
        } else {
          targetRows = await queryTargets(inArray(billingAccounts.orgId, orgIds), maxBatchSize + 1);
        }
      }
    } else if (body.scope === "BILLING_ACCOUNTS") {
      if (!body.billing_account_ids || body.billing_account_ids.length === 0) {
        throw new GatewayError(
          400,
          "validation_error",
          "billing_account_ids is required for BILLING_ACCOUNTS scope",
        );
      }
      targetRows = await queryTargets(inArray(billingAccounts.id, body.billing_account_ids));
    }

    if (targetRows.length > maxBatchSize) {
      throw new GatewayError(
        400,
        "validation_error",
        "Credit policy batch matches more than 500 billing accounts; select a smaller scope",
      );
    }

    const defaultsByCurrency = new Map<string, PlatformDefaultCreditPolicy>();
    const getDefault = async (currency: string) => {
      let cached = defaultsByCurrency.get(currency);
      if (!cached) {
        cached = await readPlatformDefaultCreditPolicy(deps.orm, currency);
        defaultsByCurrency.set(currency, cached);
      }
      return cached;
    };

    const items: Record<string, unknown>[] = [];
    let updatedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;

    for (const { account: target, policyRow: existingRow } of targetRows) {
      if (target.enterpriseManaged || target.currency === SERVICE_POINTS) {
        skippedCount++;
        items.push({
          billing_account_id: target.id,
          org_id: target.orgId,
          name: target.name,
          currency: target.currency,
          ok: true,
          skipped: true,
          skipped_reason: target.enterpriseManaged ? "enterprise_managed" : "points_prepaid",
        });
        continue;
      }
      try {
        const def = await getDefault(target.currency);
        if (body.dry_run) {
          let currentLimit = def.defaultCreditLimitAtoms;
          let currentDebt = "0";
          let reserved = "0";
          let currentPolicy: WalletPolicyValue = def.defaultWalletPolicy;
          let walletVersion = "0";
          if (target.gatewaySynced) {
            const w = await deps.gateway.getWallet(target.gatewayBillingAccountId, target.currency);
            const drift = creditVersionDrift(existingRow, w);
            if (drift || existingRow?.syncStatus === "CONFLICT")
              throw new GatewayError(
                409,
                "credit_policy_version_conflict",
                drift ?? existingRow?.lastSyncError ?? "Credit policy version conflict",
              );
            currentLimit = String(w.credit_limit_atoms);
            currentDebt = String(w.debt_atoms);
            reserved = String(w.credit_reserved_atoms ?? "0");
            currentPolicy = String(w.policy) as WalletPolicyValue;
            walletVersion = String(w.credit_policy_version ?? "0");
          }
          const unadoptedLegacy =
            target.gatewaySynced &&
            (existingRow === null || existingRow.lastSyncedGatewayVersion === null) &&
            walletVersion !== "0";
          if (body.only_inherited && unadoptedLegacy) {
            skippedCount++;
            items.push({
              billing_account_id: target.id,
              org_id: target.orgId,
              name: target.name,
              currency: target.currency,
              ok: true,
              skipped: true,
              skipped_reason: "legacy_custom_credit_limit",
            });
            continue;
          }
          const nextLimitAtoms =
            body.mode === "CUSTOM" ? creditLimitAtoms! : def.defaultCreditLimitAtoms;
          const nextPolicy: WalletPolicyValue =
            body.policy ??
            (body.mode === "INHERIT"
              ? def.defaultWalletPolicy
              : existingRow?.walletPolicyMode === "CUSTOM"
                ? (existingRow.customWalletPolicy ?? currentPolicy)
                : unadoptedLegacy
                  ? currentPolicy
                  : def.defaultWalletPolicy);
          items.push({
            billing_account_id: target.id,
            org_id: target.orgId,
            name: target.name,
            currency: target.currency,
            credit_limit_mode: body.mode,
            current_credit_limit_atoms: currentLimit,
            current_credit_limit_decimal: safeFormatAtoms(currentLimit),
            next_credit_limit_atoms: nextLimitAtoms,
            next_credit_limit_decimal: safeFormatAtoms(nextLimitAtoms),
            current_debt_atoms: currentDebt,
            current_debt_decimal: safeFormatAtoms(currentDebt),
            current_policy: currentPolicy,
            next_policy: nextPolicy,
            will_freeze: BigInt(currentDebt) + BigInt(reserved) > BigInt(nextLimitAtoms),
          });
          continue;
        }

        const res = await deps.sync.creditPolicy.applyBatchAccountCreditPolicy({
          billingAccountId: target.id,
          reason: body.reason,
          actor,
          mode: body.mode,
          ...(body.only_inherited !== undefined ? { onlyInherited: body.only_inherited } : {}),
          ...(creditLimitAtoms !== undefined ? { creditLimitAtoms } : {}),
          ...(body.policy ? { policy: body.policy } : {}),
        });
        if (res.skipped) {
          skippedCount++;
          items.push({
            billing_account_id: res.account.id,
            org_id: res.account.orgId,
            name: res.account.name,
            currency: res.account.currency,
            ok: true,
            skipped: true,
            skipped_reason: res.skippedReason,
          });
          continue;
        }
        updatedCount++;
        const nextPolicy = String(res.applied?.policy ?? body.policy ?? res.priorPolicy);
        items.push({
          billing_account_id: res.account.id,
          org_id: res.account.orgId,
          name: res.account.name,
          currency: res.account.currency,
          ok: true,
          credit_limit_mode: res.creditLimitMode,
          wallet_policy_mode: res.walletPolicyMode,
          current_credit_limit_atoms: res.priorLimit,
          current_credit_limit_decimal: safeFormatAtoms(res.priorLimit),
          current_policy: res.priorPolicy,
          next_policy: nextPolicy,
          credit_limit_atoms: String(res.applied?.credit_limit_atoms ?? creditLimitAtoms ?? "0"),
          credit_limit_decimal: safeFormatAtoms(
            res.applied?.credit_limit_atoms ?? creditLimitAtoms ?? "0",
          ),
          debt_atoms: String(res.applied?.debt_atoms ?? "0"),
          debt_decimal: safeFormatAtoms(res.applied?.debt_atoms ?? "0"),
          freeze_reason: res.applied?.freeze_reason ?? null,
        });
      } catch (err) {
        failedCount++;
        items.push({
          billing_account_id: target.id,
          org_id: target.orgId,
          name: target.name,
          currency: target.currency,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (!body.dry_run) {
      await recordAuditLog(deps.orm, {
        actor,
        action: "admin.finance.credit_policy_batch",
        targetType: body.scope.toLowerCase(),
        targetId: body.org_id ?? body.user_id ?? "batch",
        metadata: {
          scope: body.scope,
          mode: body.mode,
          ...(body.currency ? { currency: body.currency } : {}),
          ...(body.only_inherited ? { only_inherited: true } : {}),
          matched_count: targetRows.length,
          updated_count: updatedCount,
          skipped_count: skippedCount,
          failed_count: failedCount,
          ...(creditLimitAtoms !== undefined ? { credit_limit_atoms: creditLimitAtoms } : {}),
          policy: body.policy ?? null,
          reason: body.reason,
        },
      });
    }

    return c.json({
      dry_run: body.dry_run,
      scale: AMOUNT_DECIMALS,
      scope: body.scope,
      mode: body.mode,
      matched_count: targetRows.length,
      updated_count: updatedCount,
      skipped_count: skippedCount,
      failed_count: failedCount,
      items,
    });
  });
}
