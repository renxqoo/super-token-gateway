import type {
  ApiKeySpendWindow,
  PaymentProvider,
  PaymentRefundKind,
  PricingSnapshotSummary,
  UsageChargeStatus,
  UsageRollupWatermark,
  WalletGrantSource,
} from "@gateway/db";
import {
  type CurrencyCode,
  DomainError,
  MAX_LUA_SAFE_ATOMS,
  type SettlementCurrency,
  isLuaSafeAtoms,
} from "@gateway/kernel";

const DAILY_RE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MONTHLY_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const GRACE_48H_SEC = 48 * 3600;
export const DEFAULT_HOLD_TTL_MS = 30_000;
export const DEFAULT_GATEWAY_HEARTBEAT_TTL_SEC = 15;
export const DEFAULT_KEY_PREFIX = "stg";
export type SpendWindowKey = string;
export type StrRow<K extends string> = Record<K, string>;
type U<T> = T | undefined;
type NU<T> = T | null | undefined;
type R<K extends string, V> = Record<K, V>;
type PR<K extends string, V> = Partial<Record<K, V>>;

export class BillingError extends DomainError {
  constructor(
    code: string,
    message: string,
    public readonly httpStatus = 400,
    opts?: ErrorOptions,
  ) {
    super(code, message);
    this.name = "BillingError";
    if (opts?.cause !== undefined) this.cause = opts.cause;
  }
}
export class QuotaUnavailableError extends BillingError {
  constructor(message: string, opts?: ErrorOptions) {
    super("QUOTA_UNAVAILABLE", message, 503, opts);
    this.name = "QuotaUnavailableError";
  }
}

export const cmpAsc = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export const minBig = (a: bigint, b: bigint) => (a < b ? a : b);
export const sha256Hex = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");
export const assertNoPipe = (v: string, f: string) => {
  if (v.includes("|")) throw new BillingError("INVALID_ARGUMENT", `${f} cannot contain '|'`);
};
export const assertLuaSafeAtoms = (a: bigint, f: string) => {
  if (!isLuaSafeAtoms(a))
    throw new BillingError("ATOMS_OVERFLOW", `${f} exceeds ${MAX_LUA_SAFE_ATOMS}`, 422);
};
export const assertNonNegAtoms = (a: bigint, f: string) => {
  if (a < 0n) throw new BillingError("INVALID_ARGUMENT", `${f} must be nonnegative`);
  assertLuaSafeAtoms(a, f);
};
export const assertKeySpend = (s: HydratedKeySpend) => {
  assertNoPipe(s.apiKeyId, "apiKeyId");
  assertNoPipe(s.windowKey, "windowKey");
  assertNonNegAtoms(s.spentAtoms, "spentAtoms");
};
export const assertMemberAllocation = (m: HydratedMemberAllocation) => {
  assertNoPipe(m.organizationId, "organizationId");
  assertNoPipe(m.userId, "userId");
  assertNonNegAtoms(m.allocatedAtoms, "allocatedAtoms");
  assertNonNegAtoms(m.spentAtoms, "spentAtoms");
};
export const toBigInt = (raw: unknown, f: string): bigint => {
  if (typeof raw === "bigint") return raw;
  if (typeof raw === "number" && Number.isInteger(raw)) return BigInt(raw);
  if (typeof raw === "string" && /^-?\d+$/.test(raw.trim())) return BigInt(raw.trim());
  throw new BillingError("INVALID_STATE", `Invalid int for ${f}`, 500);
};
export const toNum = (raw: unknown, f: string): number => {
  const n = Number(typeof raw === "string" ? raw.trim() : raw);
  if (Number.isFinite(n)) return n;
  throw new BillingError("INVALID_STATE", `Invalid num for ${f}`, 500);
};
export function extractPgProp(err: unknown, key: "errno" | "code" | "constraint") {
  for (let c = err; c && typeof c === "object"; c = (c as { cause?: unknown }).cause) {
    const v = (c as Record<string, unknown>)[key];
    if (typeof v === "string" && v.length && (key !== "code" || /^[0-9A-Z]{5}$/.test(v))) return v;
  }
  return undefined;
}
export const extractPgCode = (err: unknown) =>
  extractPgProp(err, "errno") ?? extractPgProp(err, "code");

export function computeSpendWindowKey(window: ApiKeySpendWindow, nowMs: number): SpendWindowKey {
  if (!Number.isFinite(nowMs)) throw new RangeError("nowMs must be finite");
  if (window === "LIFETIME") return "LIFETIME";
  const iso = new Date(nowMs).toISOString();
  if (window === "DAILY") return iso.slice(0, 10);
  if (window === "MONTHLY") return iso.slice(0, 7);
  throw new TypeError(`Unsupported spend window: ${String(window)}`);
}

const windowExpireCache = new Map<string, number>();

export function windowExpireAtEpochSec(window: ApiKeySpendWindow, windowKey: string): number {
  if (window === "LIFETIME") {
    if (windowKey !== "LIFETIME") throw new RangeError(`Expected LIFETIME, got ${windowKey}`);
    return 0;
  }
  const cacheKey = `${window}:${windowKey}`;
  const cached = windowExpireCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const re = window === "DAILY" ? DAILY_RE : window === "MONTHLY" ? MONTHLY_RE : null;
  const m = re?.exec(windowKey);
  if (!m) throw new RangeError(`Invalid ${String(window)} windowKey: ${windowKey}`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3] ?? 1)];
  let sec: number;
  if (window === "MONTHLY") {
    sec = Math.floor(Date.UTC(y, mo, 1) / 1000) + GRACE_48H_SEC;
  } else {
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== mo || dt.getUTCDate() !== d)
      throw new RangeError(`Invalid date: ${windowKey}`);
    sec = Math.floor(Date.UTC(y, mo - 1, d + 1) / 1000) + GRACE_48H_SEC;
  }
  if (windowExpireCache.size >= 32) windowExpireCache.clear();
  windowExpireCache.set(cacheKey, sec);
  return sec;
}

export const inferWindowFromKey = (k: string): ApiKeySpendWindow | undefined =>
  k === "LIFETIME"
    ? "LIFETIME"
    : DAILY_RE.test(k)
      ? "DAILY"
      : MONTHLY_RE.test(k)
        ? "MONTHLY"
        : undefined;
export const resolveWindowExpireSec = (k: string, w?: ApiKeySpendWindow | null) => {
  const win = w ?? inferWindowFromKey(k);
  return win ? windowExpireAtEpochSec(win, k) : 0;
};

const ti = (v?: number | null) => Math.trunc(v ?? 0);

export function normalizeReserveRequest(
  req: ReserveRequest,
  defTtl: number,
  defGw: string,
  nowMs: number,
) {
  const [apiKeyId, gwId, minBal, memberUserId, modelId] = [
    req.apiKeyId ?? "",
    req.gwId ?? defGw,
    req.minBalanceAtoms ?? 0n,
    req.memberUserId ?? "",
    req.modelId ?? "",
  ];
  for (const s of [req.organizationId, req.requestId, apiKeyId, gwId, memberUserId, modelId])
    assertNoPipe(s, "reserve arg");
  assertNonNegAtoms(req.maxEstAtoms, "maxEstAtoms");
  assertNonNegAtoms(minBal, "minBalanceAtoms");
  let [spendLimit, windowKey, winExpSec]: [bigint | null, string, number] = [null, "", 0];
  let spendWindow: ApiKeySpendWindow | null = null;
  const explicitWindowKey = req.windowKey !== undefined;
  if (apiKeyId && req.spendLimitAtoms !== null && req.spendLimitAtoms !== undefined) {
    assertNonNegAtoms(req.spendLimitAtoms, "spendLimitAtoms");
    const win = req.spendLimitWindow ?? "LIFETIME";
    spendWindow = win;
    windowKey = req.windowKey ?? computeSpendWindowKey(win, nowMs);
    assertNoPipe(windowKey, "windowKey");
    [spendLimit, winExpSec] = [req.spendLimitAtoms, windowExpireAtEpochSec(win, windowKey)];
  }
  const ttlMs = Math.trunc(req.ttlMs ?? defTtl);
  return {
    orgId: req.organizationId,
    requestId: req.requestId,
    apiKeyId,
    memberUserId,
    modelId,
    gwId,
    maxEst: req.maxEstAtoms,
    minBal,
    ttlMs,
    orgMaxConc: ti(req.orgMaxConcurrency),
    keyMaxConc: ti(req.keyMaxConcurrency),
    orgRpmLimit: ti(req.orgRpmLimit),
    orgTpmLimit: req.orgTpmLimit ?? 0n,
    rpmLimit: ti(req.rpmLimit),
    tpmLimit: req.tpmLimit ?? 0n,
    orgModelMaxConc: ti(req.orgModelMaxConcurrency),
    orgModelRpmLimit: ti(req.orgModelRpmLimit),
    orgModelTpmLimit: req.orgModelTpmLimit ?? 0n,
    keyModelMaxConc: ti(req.keyModelMaxConcurrency),
    keyModelRpmLimit: ti(req.keyModelRpmLimit),
    keyModelTpmLimit: req.keyModelTpmLimit ?? 0n,
    estTokens: req.estTokens ?? 0n,
    spendLimit,
    spendWindow,
    explicitWindowKey,
    windowKey,
    winExpSec,
    toLease: (
      spendWindowKey: string | null,
      reservedAtMs: number,
      configEpoch: number,
      balanceVersion: bigint,
    ): HoldLease => ({
      organizationId: req.organizationId,
      requestId: req.requestId,
      apiKeyId: apiKeyId || null,
      memberUserId: memberUserId || null,
      holdAtoms: req.maxEstAtoms,
      spendWindowKey,
      gwId,
      reservedAtMs,
      expiresAtMs: reservedAtMs + ttlMs,
      balanceVersion,
      configEpoch,
    }),
  };
}

export type HydratedOrgBalance = R<"cashAtoms" | "grantAtoms" | "subscriptionAtoms", bigint> &
  R<"exactAvailAtoms" | "balanceVersion", bigint> &
  R<"hydratedAsOfMs" | "nextExpiryMs", number> & {
    organizationId: string;
    currency: SettlementCurrency;
    frozenDebt: boolean;
  };
export type HydratedKeySpend = R<"spentAtoms" | "spendVersion", bigint> &
  R<"apiKeyId" | "windowKey", string> & { currency: SettlementCurrency };
export type HydratedMemberAllocation = R<
  "allocatedAtoms" | "spentAtoms" | "allocationVersion",
  bigint
> &
  R<"organizationId" | "userId", string> & {
    currency: SettlementCurrency;
    expiresAtMs: number;
    revoked: boolean;
  };
export type RateLimitScope = "org" | "api_key" | "org_model" | "key_model";
export type RateLimitKind = "rpm" | "tpm" | "concurrency";
export type RateLimitHeaderState = {
  readonly limit: number;
  readonly remaining: number;
  readonly resetMs: number;
};
export type RateLimitInfo = {
  readonly requests?: U<RateLimitHeaderState>;
  readonly tokens?: U<RateLimitHeaderState>;
  readonly retryAfterMs?: U<number>;
  readonly scope?: U<RateLimitScope>;
  readonly limitKind?: U<RateLimitKind>;
  readonly limitValue?: U<number>;
  readonly singleRequestExceedsLimit?: U<boolean>;
};
export type ReserveRejectReason =
  | "KEY_REVOKED"
  | "FROZEN_DEBT"
  | "DUPLICATE_REQUEST"
  | "ORG_CONCURRENCY_LIMIT"
  | "KEY_CONCURRENCY_LIMIT"
  | "ORG_MODEL_CONCURRENCY_LIMIT"
  | "KEY_MODEL_CONCURRENCY_LIMIT"
  | "RATE_LIMIT_RPM"
  | "RATE_LIMIT_TPM"
  | "INSUFFICIENT_BALANCE"
  | "KEY_SPEND_LIMIT_EXCEEDED"
  | "MEMBER_ALLOCATION_EXCEEDED";
export type ReserveRequest = R<"organizationId" | "requestId", string> &
  PR<"apiKeyId" | "keyHash" | "memberUserId" | "modelId", NU<string>> &
  PR<"gwId" | "windowKey", U<string>> &
  PR<"ttlMs" | "nowMs", U<number>> &
  PR<
    | "orgMaxConcurrency"
    | "keyMaxConcurrency"
    | "orgRpmLimit"
    | "rpmLimit"
    | "orgModelMaxConcurrency"
    | "orgModelRpmLimit"
    | "keyModelMaxConcurrency"
    | "keyModelRpmLimit",
    NU<number>
  > &
  PR<"minBalanceAtoms" | "estTokens", U<bigint>> &
  PR<
    "orgTpmLimit" | "tpmLimit" | "orgModelTpmLimit" | "keyModelTpmLimit" | "spendLimitAtoms",
    NU<bigint>
  > & {
    maxEstAtoms: bigint;
    spendLimitWindow?: NU<ApiKeySpendWindow>;
  };
export type HoldLease = R<"holdAtoms" | "balanceVersion", bigint> &
  R<"reservedAtMs" | "expiresAtMs" | "configEpoch", number> &
  R<"organizationId" | "requestId" | "gwId", string> &
  R<"apiKeyId" | "spendWindowKey", string | null> & {
    memberUserId?: string | null | undefined;
  };
export type ReserveResult =
  | {
      status: "OK";
      lease: HoldLease;
      nowMs: number;
      configEpoch: number;
      rateLimit?: U<RateLimitInfo>;
    }
  | {
      status: "REJECT";
      reason: ReserveRejectReason;
      nowMs: number;
      configEpoch: number;
      rateLimit?: U<RateLimitInfo>;
    }
  | { status: "CACHE_MISS" | "STALE_EXPIRY"; nowMs: number; configEpoch: number }
  | { status: "KEY_CACHE_MISS"; windowKey: SpendWindowKey; nowMs: number; configEpoch: number }
  | { status: "MEMBER_CACHE_MISS"; memberUserId: string; nowMs: number; configEpoch: number };
export type SyncSettleRequest = R<"organizationId" | "requestId", string> & {
  orgBalance: HydratedOrgBalance;
  keySpend?: NU<HydratedKeySpend>;
  keySpendWindow?: NU<ApiKeySpendWindow>;
  memberAllocation?: NU<HydratedMemberAllocation>;
  actualCostAtoms?: U<bigint>;
  actualTokens?: U<bigint>;
};
export type SyncSettleResult = R<"released" | "orgUpdated" | "keyUpdated", boolean> & {
  memberUpdated?: boolean | undefined;
};
export type SweepOrphanHoldsResult = R<"orgsScanned" | "holdsSwept", number>;
export type QuotaOrgState = R<"availAtoms" | "reservedAtoms" | "balanceVersion", bigint> &
  R<"hydratedAsOfMs" | "nextExpiryMs" | "inflight" | "holdsCount", number> & {
    organizationId: string;
    frozenDebt: boolean;
  };
export type QuotaKeySpendState = R<"spentAtoms" | "reservedAtoms" | "spendVersion", bigint> &
  R<"apiKeyId" | "windowKey", string>;
export type QuotaMemberAllocationState = R<
  "allocatedAtoms" | "spentAtoms" | "reservedAtoms" | "allocationVersion",
  bigint
> &
  R<"organizationId" | "userId", string> & {
    expiresAtMs: number;
    revoked: boolean;
  };

export type TopUpHoldOptions = {
  readonly minBalanceAtoms?: U<bigint>;
  readonly spendLimitAtoms?: NU<bigint>;
  readonly nowMs?: U<number>;
};
export type TopUpHoldRejectReason =
  | "HOLD_NOT_FOUND"
  | "ORG_UNHYDRATED"
  | "FROZEN_DEBT"
  | "STALE_EXPIRY"
  | "INSUFFICIENT_BALANCE"
  | "KEY_UNHYDRATED"
  | "KEY_SPEND_LIMIT_EXCEEDED"
  | "MEMBER_UNHYDRATED"
  | "MEMBER_ALLOCATION_EXCEEDED";
export type TopUpHoldResult =
  { status: "OK"; newHoldAtoms: bigint } | { status: "REJECT"; reason: TopUpHoldRejectReason };
export type RenewHoldItem = {
  readonly orgId: string;
  readonly requestId: string;
  readonly ttlMs?: U<number>;
};

export interface QuotaGuard {
  reserve(req: ReserveRequest): Promise<ReserveResult>;
  topUpHold(
    orgId: string,
    requestId: string,
    deltaAtoms: bigint,
    opts?: TopUpHoldOptions,
  ): Promise<TopUpHoldResult>;
  renewHold(orgId: string, requestId: string, ttlMs?: number): Promise<boolean>;
  renewHoldBatch(items: readonly RenewHoldItem[]): Promise<boolean[]>;
  releaseHold(orgId: string, requestId: string): Promise<boolean>;
  syncSettle(req: SyncSettleRequest): Promise<SyncSettleResult>;
  syncSettleBatch(reqs: readonly SyncSettleRequest[]): Promise<SyncSettleResult[]>;
  syncBalance(snapshot: HydratedOrgBalance): Promise<boolean>;
  hydrateOrg(snapshot: HydratedOrgBalance): Promise<boolean>;
  hydrateKey(snapshot: HydratedKeySpend, window?: ApiKeySpendWindow): Promise<boolean>;
  hydrateMemberAllocation(snapshot: HydratedMemberAllocation): Promise<boolean>;
  syncMemberAllocation(snapshot: HydratedMemberAllocation): Promise<boolean>;
  heartbeat(gwId: string, ttlSec?: number): Promise<void>;
  sweepOrphanHolds(opts?: { readonly deadGraceMs?: U<number> }): Promise<SweepOrphanHoldsResult>;
  publishConfigEpoch(): Promise<number>;
  getConfigEpoch(): Promise<number>;
  revokeKeyTombstone(keyHash: string, ttlSec?: number): Promise<void>;
  clearKeyTombstone(keyHash: string): Promise<void>;
  isKeyRevoked(keyHash: string): Promise<boolean>;
  inspectOrgState(orgId: string): Promise<QuotaOrgState | null>;
  inspectKeySpend(apiKeyId: string, windowKey: string): Promise<QuotaKeySpendState | null>;
  inspectMemberAllocation(
    orgId: string,
    userId: string,
  ): Promise<QuotaMemberAllocationState | null>;
  listActiveHoldOrgs(): Promise<string[]>;
  releaseAllEscrowLeases?(): Promise<void>;
  releaseIdleEscrowLeases?(): Promise<void>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

export type SettlementItem = R<"requestId" | "organizationId" | "modelId" | "operation", string> &
  PR<"id" | "createdAt", U<string>> &
  PR<"apiKeyId" | "spendWindowKey" | "channelId" | "channelKeyId", NU<string>> &
  PR<"fxRateSnapshot" | "errorCode" | "memberUserId" | "responseId", NU<string>> &
  PR<"inputTokens" | "outputTokens" | "cacheReadTokens" | "reasoningTokens", U<bigint>> &
  PR<"cacheWrite5mTokens" | "cacheWrite1hTokens" | "mediaUnits", U<bigint>> & {
    status: UsageChargeStatus;
    customerCurrency: SettlementCurrency;
    customerCostAtoms: bigint;
    supplierCurrency?: U<CurrencyCode>;
    supplierCostAtoms?: U<bigint>;
    supplierCostUsdAtoms?: U<bigint>;
    subsidyAtoms?: U<bigint>;
    pricingSnapshot?: NU<PricingSnapshotSummary>;
    latencyMs?: U<number>;
    ttftMs?: NU<number>;
  };
export type SettlementItemResult = R<
  "subDeductedAtoms" | "grantDeductedAtoms" | "cashDeductedAtoms",
  bigint
> &
  R<"requestId" | "organizationId", string> &
  PR<"error" | "errorCode", U<string>> & {
    chargeId: string | null;
    status: "COMMITTED" | "ALREADY_SETTLED" | "ERROR";
  };
export type SettlementResult = {
  items: SettlementItemResult[];
  orgSnapshots: Map<string, HydratedOrgBalance>;
  keySpendSnapshots: Map<string, HydratedKeySpend>;
  memberAllocationSnapshots: Map<string, HydratedMemberAllocation>;
};
export type SettlementBatcherOptions = PR<
  "lanes" | "lowLoadFlushMs" | "highLoadFlushMs" | "highLoadThreshold" | "maxBatchSize",
  U<number>
>;
export type SettlementBatcher = {
  submit(item: SettlementItem): Promise<SettlementItemResult>;
  drain(): Promise<void>;
};
export type CreditTopupInput = R<"organizationId" | "idempotencyKey", string> &
  PR<"bonusExpiresAt" | "referenceType" | "referenceId", NU<string>> & {
    cashAtoms: bigint;
    bonusAtoms?: U<bigint>;
  };
export type GrantCreditInput = R<"organizationId" | "idempotencyKey", string> &
  PR<"expiresAt" | "referenceType" | "referenceId", NU<string>> & {
    source: WalletGrantSource;
    amountAtoms: bigint;
    txKind?: U<"GRANT_CREDIT" | "REDEEM" | "REFERRAL_REWARD">;
  };
export type ActivateOrResetSubscriptionInput = R<"organizationId" | "planId", string> &
  R<"periodStart" | "periodEnd" | "nextAllowanceResetAt" | "idempotencyKey", string> & {
    allowanceAtoms: bigint;
    externalSubscriptionId?: NU<string>;
    mode?: U<"ACTIVATE" | "RESET">;
    expectedSubscriptionId?: NU<string>;
    expectedResetAt?: NU<string>;
  };
export type CancelOrExpireSubscriptionInput = R<
  "organizationId" | "subscriptionId" | "idempotencyKey",
  string
> & {
  status: "CANCELLED" | "EXPIRED";
};
export type AdminAdjustWalletInput = R<"organizationId" | "reason" | "idempotencyKey", string> &
  PR<"actorUserId" | "ip", NU<string>> & { cashDeltaAtoms: bigint };
export type RevokeWalletGrantInput = R<
  "organizationId" | "grantId" | "reason" | "idempotencyKey",
  string
> &
  PR<"actorUserId" | "ip", NU<string>>;
export type RevokeWalletGrantResult = {
  applied: boolean;
  grantId: string;
  transactionId: string;
  auditLogId: string | null;
  revokedAtoms: bigint;
  snapshot: HydratedOrgBalance;
};
export type RefundUsageChargeInput = R<"chargeId" | "reason" | "idempotencyKey", string> &
  PR<"actorUserId" | "ip", NU<string>> & { amountAtoms: bigint };
export type RefundOrChargebackOrderInput = R<"paymentOrderId" | "externalRefundId", string> & {
  provider: PaymentProvider;
  kind: PaymentRefundKind;
  fiatCents: number;
  creditAtoms: bigint;
  idempotencyKey?: U<string>;
};
export type SwitchOrganizationCurrencyInput = {
  organizationId: string;
  newCurrency: SettlementCurrency;
};
export type SwitchOrganizationCurrencyResult = {
  organizationId: string;
  previousCurrency: SettlementCurrency;
  newCurrency: SettlementCurrency;
  changed: boolean;
  snapshot: HydratedOrgBalance;
};
export type RollupRefreshResult = R<"processedRows" | "upsertedBuckets", number> & {
  watermark: UsageRollupWatermark;
  hasMore: boolean;
};
export type ConservationReport = R<"i1CashDriftAtoms" | "i2GrantDriftAtoms", bigint> &
  R<"i3SubscriptionDriftAtoms" | "i4ChargeDriftAtoms" | "i4RefundDriftAtoms", bigint> &
  R<
    | "i6RedisDriftAtoms"
    | "i6RedisReservedAtoms"
    | "i6KeySpendDriftAtoms"
    | "i6MemberAllocationDriftAtoms",
    bigint
  > &
  R<"i4DuplicateRequestIds" | "i5BoundsViolations" | "i6RedisHoldsCount", number> & {
    ok: boolean;
    violations: string[];
  };
