import { and, asc, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import {
  billingAccountCreditPolicies,
  billingAccounts,
  platformCreditDefaultPolicies,
  type ConsoleDrizzle,
  type CreditDefaultDebtPolicy,
  type CreditPolicySyncStatus,
  type CreditPolicyWrite,
  type WalletPolicyMode,
  type WalletPolicyValue,
} from "./db/schema.ts";

export type PlatformDefaultCreditPolicy = {
  currency: string;
  defaultCreditLimitAtoms: string;
  defaultWalletPolicy: WalletPolicyValue;
  debtPolicy: CreditDefaultDebtPolicy;
  revision: number;
  updatedBy: string | null;
  updatedAt: Date | null;
};

export type AccountCreditPolicyRecord = typeof billingAccountCreditPolicies.$inferSelect;
export type BillingAccountRow = typeof billingAccounts.$inferSelect;

export type GatewayWalletState = {
  credit_limit_atoms: string;
  policy: WalletPolicyValue;
  credit_policy_version: string;
  debt_atoms: string;
  freeze_reason?: string | null;
};

export type EffectiveAccountCreditPolicy = {
  creditLimitMode: WalletPolicyMode;
  walletPolicyMode: WalletPolicyMode;
  creditLimitAtoms: string;
  walletPolicy: WalletPolicyValue;
  platformDefaultCreditLimitAtoms: string;
  platformDefaultWalletPolicy: WalletPolicyValue;
  defaultRevision: number;
};

export type GatewayCreditSyncDecision =
  | { action: "MARK_SYNCED"; gatewayVersion: string }
  | { action: "ADOPT_CUSTOM"; customLimit: string; customPolicy: WalletPolicyValue }
  | { action: "CONFLICT"; reason: string }
  | {
      action: "PIN_CUSTOM";
      customLimit: string;
      nextPolicy: WalletPolicyValue;
      needsPolicyUpdate: boolean;
      expectedVersion: string;
    }
  | {
      action: "UPDATE";
      expectedVersion: string;
      creditLimitAtoms: string;
      policy: WalletPolicyValue;
    };

export type PlatformDefaultSummary = PlatformDefaultCreditPolicy & {
  inheritAccountCount: number;
  customAccountCount: number;
  enterpriseAccountCount: number;
  pendingSyncCount: number;
  conflictCount: number;
};

export function defaultPlatformCreditPolicy(currency: string): PlatformDefaultCreditPolicy {
  return {
    currency: currency.toUpperCase(),
    defaultCreditLimitAtoms: "0",
    defaultWalletPolicy: "GIFT_FIRST",
    debtPolicy: "APPLY_AND_FREEZE",
    revision: 0,
    updatedBy: null,
    updatedAt: null,
  };
}

export function resolveEffectiveAccountCreditPolicy(options: {
  enterpriseManaged: boolean;
  accountPolicy: Pick<
    AccountCreditPolicyRecord,
    "creditLimitMode" | "customCreditLimitAtoms" | "walletPolicyMode" | "customWalletPolicy"
  > | null;
  platformDefault: PlatformDefaultCreditPolicy;
}): EffectiveAccountCreditPolicy {
  const { enterpriseManaged, accountPolicy, platformDefault } = options;
  const creditLimitMode: WalletPolicyMode = accountPolicy?.creditLimitMode ?? "INHERIT";
  const walletPolicyMode: WalletPolicyMode = accountPolicy?.walletPolicyMode ?? "INHERIT";
  const creditLimitAtoms = enterpriseManaged
    ? "0"
    : creditLimitMode === "CUSTOM"
      ? (accountPolicy?.customCreditLimitAtoms ?? "0")
      : platformDefault.defaultCreditLimitAtoms;
  const walletPolicy: WalletPolicyValue =
    walletPolicyMode === "CUSTOM"
      ? (accountPolicy?.customWalletPolicy ?? "GIFT_FIRST")
      : platformDefault.defaultWalletPolicy;
  return {
    creditLimitMode,
    walletPolicyMode,
    creditLimitAtoms,
    walletPolicy,
    platformDefaultCreditLimitAtoms: platformDefault.defaultCreditLimitAtoms,
    platformDefaultWalletPolicy: platformDefault.defaultWalletPolicy,
    defaultRevision: platformDefault.revision,
  };
}

export function matchesCreditWrite(write: CreditPolicyWrite, wallet: Record<string, unknown>) {
  return (
    wallet.credit_policy_version === (BigInt(write.expectedVersion) + 1n).toString() &&
    wallet.credit_limit_atoms === write.creditLimitAtoms &&
    wallet.policy === write.policy
  );
}

export function creditVersionDrift(
  row: AccountCreditPolicyRecord | null,
  wallet: Record<string, unknown>,
) {
  const version = row?.lastSyncedGatewayVersion ?? null;
  const observed = wallet.credit_policy_version;
  if (version === null || observed === undefined || observed === version) return null;
  const write = row?.gatewayWrite;
  if (write && !write.confirmed && matchesCreditWrite(write, wallet)) return null;
  return `Gateway wallet credit_policy_version diverged from Console (expected ${version}, found ${observed})`;
}

export function previewCreditWrite(
  row: AccountCreditPolicyRecord | null,
  wallet: GatewayWalletState,
) {
  const conflict =
    creditVersionDrift(row, wallet) ??
    (row?.syncStatus === "CONFLICT"
      ? (row.lastSyncError ?? "Credit policy version conflict")
      : null);
  const write = row?.gatewayWrite;
  if (conflict || !row || !write || write.confirmed) return { row, wallet, conflict };
  const version = (BigInt(write.expectedVersion) + 1n).toString();
  return {
    row: { ...row, lastSyncedGatewayVersion: version },
    wallet: {
      ...wallet,
      credit_limit_atoms: write.creditLimitAtoms,
      policy: write.policy,
      credit_policy_version: version,
    },
    conflict: null,
  };
}

export function resolveWalletCreditMetadata(options: {
  enterpriseManaged: boolean;
  gatewaySynced: boolean;
  gatewayVersion?: string;
  gatewayLimit?: string;
  gatewayPolicy?: string;
  accountPolicy: AccountCreditPolicyRecord | null;
  platformDefault: PlatformDefaultCreditPolicy;
}) {
  const effective = resolveEffectiveAccountCreditPolicy({
    enterpriseManaged: options.enterpriseManaged,
    accountPolicy: options.accountPolicy,
    platformDefault: options.platformDefault,
  });
  const unadoptedLegacyCustom =
    options.gatewaySynced &&
    (options.accountPolicy === null || options.accountPolicy.lastSyncedGatewayVersion === null) &&
    (options.gatewayVersion ?? "0") !== "0";
  const creditLimitMode: WalletPolicyMode = unadoptedLegacyCustom
    ? options.enterpriseManaged
      ? "INHERIT"
      : "CUSTOM"
    : effective.creditLimitMode;
  const walletPolicyMode: WalletPolicyMode = unadoptedLegacyCustom
    ? "CUSTOM"
    : effective.walletPolicyMode;
  const appliedRev = options.accountPolicy?.appliedDefaultRevision ?? 0;
  const inheritsDefault =
    (!options.enterpriseManaged && creditLimitMode === "INHERIT") || walletPolicyMode === "INHERIT";
  const isStale =
    unadoptedLegacyCustom ||
    (options.platformDefault.revision > 0 &&
      inheritsDefault &&
      appliedRev < options.platformDefault.revision) ||
    (options.accountPolicy !== null &&
      options.accountPolicy.syncedRevision < options.accountPolicy.desiredRevision);
  const drift = creditVersionDrift(options.accountPolicy, {
    credit_policy_version: options.gatewayVersion,
    credit_limit_atoms: options.gatewayLimit,
    policy: options.gatewayPolicy,
  });
  const creditSyncStatus: CreditPolicySyncStatus = drift
    ? "CONFLICT"
    : !options.gatewaySynced
      ? (options.accountPolicy?.syncStatus ?? "PENDING")
      : options.accountPolicy?.syncStatus === "CONFLICT" ||
          options.accountPolicy?.syncStatus === "FAILED"
        ? options.accountPolicy.syncStatus
        : isStale
          ? "PENDING"
          : (options.accountPolicy?.syncStatus ?? "SYNCED");
  return {
    effective,
    creditLimitMode,
    walletPolicyMode,
    creditSyncStatus,
    creditSyncError: drift ?? options.accountPolicy?.lastSyncError ?? null,
  };
}

export function classifyGatewayCreditSync(options: {
  gatewaySynced: boolean;
  enterpriseManaged: boolean;
  accountPolicy: AccountCreditPolicyRecord | null;
  platformDefault: PlatformDefaultCreditPolicy;
  gatewayWallet: GatewayWalletState;
}): GatewayCreditSyncDecision {
  const { gatewaySynced, enterpriseManaged, accountPolicy, platformDefault, gatewayWallet } =
    options;
  const effective = resolveEffectiveAccountCreditPolicy({
    enterpriseManaged,
    accountPolicy,
    platformDefault,
  });
  const lastGatewayVersion = accountPolicy?.lastSyncedGatewayVersion ?? null;
  const actualVersion = String(gatewayWallet.credit_policy_version ?? "0");
  const actualLimit = String(gatewayWallet.credit_limit_atoms ?? "0");
  const actualPolicy = gatewayWallet.policy;
  const actualDebt = BigInt(String(gatewayWallet.debt_atoms ?? "0"));
  const targetLimitBig = BigInt(effective.creditLimitAtoms);

  if (gatewaySynced && lastGatewayVersion === null) {
    if (
      actualVersion !== "0" &&
      (effective.creditLimitMode === "INHERIT" || effective.walletPolicyMode === "INHERIT")
    ) {
      if (enterpriseManaged && BigInt(actualLimit) > 0n) {
        return {
          action: "CONFLICT",
          reason:
            "Enterprise billing account has non-zero Gateway credit_limit_atoms; manual reconciliation required",
        };
      }
      return {
        action: "ADOPT_CUSTOM",
        customLimit: actualLimit,
        customPolicy: actualPolicy,
      };
    }
  }

  if (!gatewaySynced && lastGatewayVersion === null) {
    if (actualVersion !== "0") {
      return {
        action: "CONFLICT",
        reason: `Gateway wallet credit_policy_version diverged before initial sync (found ${actualVersion})`,
      };
    }
  }

  if (lastGatewayVersion !== null && actualVersion !== lastGatewayVersion) {
    return {
      action: "CONFLICT",
      reason: `Gateway wallet credit_policy_version diverged from Console (expected ${lastGatewayVersion}, found ${actualVersion})`,
    };
  }

  if (actualLimit === effective.creditLimitAtoms && actualPolicy === effective.walletPolicy) {
    return { action: "MARK_SYNCED", gatewayVersion: actualVersion };
  }

  if (
    platformDefault.debtPolicy === "PIN_INDEBTED_AS_CUSTOM" &&
    !enterpriseManaged &&
    effective.creditLimitMode === "INHERIT" &&
    actualDebt > targetLimitBig
  ) {
    return {
      action: "PIN_CUSTOM",
      customLimit: actualLimit,
      nextPolicy: effective.walletPolicy,
      needsPolicyUpdate: actualPolicy !== effective.walletPolicy,
      expectedVersion: actualVersion,
    };
  }

  return {
    action: "UPDATE",
    expectedVersion: actualVersion,
    creditLimitAtoms: effective.creditLimitAtoms,
    policy: effective.walletPolicy,
  };
}

export async function readPlatformDefaultCreditPolicy(
  orm: Pick<ConsoleDrizzle, "select">,
  currency: string,
): Promise<PlatformDefaultCreditPolicy> {
  const normalized = currency.toUpperCase();
  const [row] = await orm
    .select()
    .from(platformCreditDefaultPolicies)
    .where(eq(platformCreditDefaultPolicies.currency, normalized))
    .limit(1);
  if (!row) return defaultPlatformCreditPolicy(normalized);
  return {
    currency: row.currency,
    defaultCreditLimitAtoms: row.defaultCreditLimitAtoms,
    defaultWalletPolicy: row.defaultWalletPolicy,
    debtPolicy: row.debtPolicy,
    revision: row.revision,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt,
  };
}

export async function readAccountCreditPolicy(
  orm: Pick<ConsoleDrizzle, "select">,
  billingAccountId: string,
): Promise<AccountCreditPolicyRecord | null> {
  const [row] = await orm
    .select()
    .from(billingAccountCreditPolicies)
    .where(eq(billingAccountCreditPolicies.billingAccountId, billingAccountId))
    .limit(1);
  return row ?? null;
}

export async function listPlatformDefaultCreditPolicies(
  orm: Pick<ConsoleDrizzle, "select">,
): Promise<PlatformDefaultSummary[]> {
  const [defaults, accounts] = await Promise.all([
    orm
      .select()
      .from(platformCreditDefaultPolicies)
      .orderBy(asc(platformCreditDefaultPolicies.currency)),
    orm
      .select({
        currency: billingAccounts.currency,
        enterpriseManaged: billingAccounts.enterpriseManaged,
        gatewaySynced: billingAccounts.gatewaySynced,
        creditLimitMode: billingAccountCreditPolicies.creditLimitMode,
        walletPolicyMode: billingAccountCreditPolicies.walletPolicyMode,
        desiredRevision: billingAccountCreditPolicies.desiredRevision,
        syncedRevision: billingAccountCreditPolicies.syncedRevision,
        appliedDefaultRevision: billingAccountCreditPolicies.appliedDefaultRevision,
        syncStatus: billingAccountCreditPolicies.syncStatus,
      })
      .from(billingAccounts)
      .leftJoin(
        billingAccountCreditPolicies,
        eq(billingAccountCreditPolicies.billingAccountId, billingAccounts.id),
      ),
  ]);

  const byCurrency = new Map<string, PlatformDefaultSummary>();
  for (const row of defaults) {
    byCurrency.set(row.currency, {
      currency: row.currency,
      defaultCreditLimitAtoms: row.defaultCreditLimitAtoms,
      defaultWalletPolicy: row.defaultWalletPolicy,
      debtPolicy: row.debtPolicy,
      revision: row.revision,
      updatedBy: row.updatedBy,
      updatedAt: row.updatedAt,
      inheritAccountCount: 0,
      customAccountCount: 0,
      enterpriseAccountCount: 0,
      pendingSyncCount: 0,
      conflictCount: 0,
    });
  }

  for (const acct of accounts) {
    let summary = byCurrency.get(acct.currency);
    if (!summary) {
      summary = {
        ...defaultPlatformCreditPolicy(acct.currency),
        inheritAccountCount: 0,
        customAccountCount: 0,
        enterpriseAccountCount: 0,
        pendingSyncCount: 0,
        conflictCount: 0,
      };
      byCurrency.set(acct.currency, summary);
    }
    const limitMode = acct.creditLimitMode ?? "INHERIT";
    const policyMode = acct.walletPolicyMode ?? "INHERIT";
    const syncStatus = acct.syncStatus ?? "PENDING";
    if (acct.enterpriseManaged) {
      summary.enterpriseAccountCount++;
    } else if (limitMode === "CUSTOM") {
      summary.customAccountCount++;
    } else {
      summary.inheritAccountCount++;
    }
    if (syncStatus === "CONFLICT") {
      summary.conflictCount++;
      continue;
    }
    if (acct.gatewaySynced) {
      const appliedRev = acct.appliedDefaultRevision ?? 0;
      const inheritsDefault =
        (!acct.enterpriseManaged && limitMode === "INHERIT") || policyMode === "INHERIT";
      const staleDefault = summary.revision > 0 && inheritsDefault && appliedRev < summary.revision;
      const staleAccount =
        acct.desiredRevision !== null &&
        acct.syncedRevision !== null &&
        acct.syncedRevision < acct.desiredRevision;
      if (staleDefault || staleAccount || syncStatus === "PENDING" || syncStatus === "FAILED") {
        summary.pendingSyncCount++;
      }
    }
  }

  return [...byCurrency.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}

export async function findStaleCreditPolicyAccountIds(
  orm: Pick<ConsoleDrizzle, "select">,
  options: { currency?: string; limit: number },
): Promise<string[]> {
  const conditions = [
    eq(billingAccounts.gatewaySynced, true),
    or(
      isNull(billingAccountCreditPolicies.syncStatus),
      ne(billingAccountCreditPolicies.syncStatus, "CONFLICT"),
      eq(billingAccountCreditPolicies.enterpriseResetPending, true),
    ),
    or(
      eq(billingAccountCreditPolicies.enterpriseResetPending, true),
      inArray(billingAccountCreditPolicies.syncStatus, ["PENDING", "FAILED"]),
      lt(billingAccountCreditPolicies.syncedRevision, billingAccountCreditPolicies.desiredRevision),
      and(
        sql`${platformCreditDefaultPolicies.revision} IS NOT NULL`,
        sql`COALESCE(${billingAccountCreditPolicies.appliedDefaultRevision}, 0) < ${platformCreditDefaultPolicies.revision}`,
        or(
          and(
            eq(billingAccounts.enterpriseManaged, false),
            or(
              isNull(billingAccountCreditPolicies.creditLimitMode),
              eq(billingAccountCreditPolicies.creditLimitMode, "INHERIT"),
            ),
          ),
          or(
            isNull(billingAccountCreditPolicies.walletPolicyMode),
            eq(billingAccountCreditPolicies.walletPolicyMode, "INHERIT"),
          ),
        ),
      ),
    ),
  ];
  if (options.currency) {
    conditions.push(eq(billingAccounts.currency, options.currency.toUpperCase()));
  }
  const rows = await orm
    .select({ id: billingAccounts.id })
    .from(billingAccounts)
    .leftJoin(
      billingAccountCreditPolicies,
      eq(billingAccountCreditPolicies.billingAccountId, billingAccounts.id),
    )
    .leftJoin(
      platformCreditDefaultPolicies,
      eq(platformCreditDefaultPolicies.currency, billingAccounts.currency),
    )
    .where(and(...conditions))
    .orderBy(
      sql`COALESCE(${billingAccountCreditPolicies.updatedAt}, '1970-01-01T00:00:00Z'::timestamptz) ASC`,
      asc(billingAccounts.id),
    )
    .limit(options.limit);
  return rows.map((row) => row.id);
}

export async function upsertAccountPolicyState(
  orm: Pick<ConsoleDrizzle, "insert">,
  values: Pick<
    AccountCreditPolicyRecord,
    | "billingAccountId"
    | "creditLimitMode"
    | "customCreditLimitAtoms"
    | "walletPolicyMode"
    | "customWalletPolicy"
    | "desiredRevision"
    | "syncedRevision"
    | "appliedDefaultRevision"
    | "lastSyncedGatewayVersion"
    | "syncStatus"
    | "lastSyncError"
  > &
    Partial<
      Pick<AccountCreditPolicyRecord, "gatewayWrite" | "enterpriseResetPending" | "updatedBy">
    >,
) {
  await orm
    .insert(billingAccountCreditPolicies)
    .values(values)
    .onConflictDoUpdate({
      target: billingAccountCreditPolicies.billingAccountId,
      set: { ...values, updatedAt: sql`now()` },
    });
}
