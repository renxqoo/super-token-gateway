import type { SQL } from "bun";
import { SERVICE_POINTS } from "@gateway/kernel";
import type { AcquireHoldInput, AcquireHoldResult } from "./types.ts";
import type { LeasedHoldMeta } from "./leases.ts";
import type { FastHoldRequest, LeaseManager } from "./lease-manager.ts";
import { isTransientPgConcurrencyError, postgresState, riskBudgetRefusal } from "./funds.ts";

export type LedgerReservationMode = "strict" | "leased_fast";

export type OutboxCoalescingMode = "per_event" | "batch";

export type LeasedFastConfig = {
  reservationMode: LedgerReservationMode;
  minHeadroomMultiplier: number;
  riskLimitsCacheMs: number;
};

export type MaterializeResult =
  | { ok: true }
  | {
      ok: false;
      reason: "risk_budget_exhausted" | "already_settled" | "failed";
      message: string;
    };

export type LeasedFastController = ReturnType<typeof createLeasedFastController>;

const MAX_ACCOUNT_CACHE_ENTRIES = 4096;

export function createLeasedFastController(
  db: SQL,
  leases: LeaseManager,
  config: LeasedFastConfig,
) {
  const enabled = config.reservationMode === "leased_fast";
  const minHeadroomMultiplier = BigInt(config.minHeadroomMultiplier);
  const riskLimitsCacheMs = config.riskLimitsCacheMs;
  const accountCacheTtlMs = Math.max(riskLimitsCacheMs, 2000);

  let riskState: { active: boolean; expiresAtMs: number } | null = null;
  let riskGeneration = 0;
  let riskProbe: Promise<boolean> | null = null;

  const accountEligibility = new Map<string, { eligible: boolean; expiresAtMs: number }>();
  const accountGenerations = new Map<string, number>();
  let globalAccountGeneration = 0;
  const accountProbes = new Map<string, Promise<boolean>>();
  const inFlightMaterializations = new Map<string, Promise<MaterializeResult>>();

  let transactionalFallback: ((input: AcquireHoldInput) => Promise<AcquireHoldResult>) | null =
    null;

  const eligibilityKey = (billingAccountId: string, apiKeyId: string | null) =>
    `${billingAccountId}:${apiKeyId ?? ""}`;

  async function queryRiskLimits(): Promise<boolean> {
    const gen = ++riskGeneration;
    const [row] = await db<{ active: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM public.inference_risk_limits) AS active
    `;
    const active = Boolean(row?.active);
    if (gen === riskGeneration) {
      riskState = {
        active,
        expiresAtMs: riskLimitsCacheMs === 0 ? 0 : Date.now() + riskLimitsCacheMs,
      };
    }
    return active;
  }

  function refreshRiskLimits(): Promise<boolean> {
    const run = queryRiskLimits().finally(() => {
      if (riskProbe === run) riskProbe = null;
    });
    riskProbe = run;
    return run;
  }

  function ensureRiskLimitsChecked(): Promise<boolean> {
    if (riskLimitsCacheMs > 0 && riskState !== null && Date.now() < riskState.expiresAtMs) {
      return Promise.resolve(riskState.active);
    }
    if (riskProbe) return riskProbe;
    return refreshRiskLimits();
  }

  function invalidateRiskLimits(): void {
    riskGeneration++;
    riskState = null;
    riskProbe = null;
  }

  function markRiskLimitsActive(): void {
    riskGeneration++;
    riskProbe = null;
    riskState = {
      active: true,
      expiresAtMs: riskLimitsCacheMs === 0 ? 0 : Date.now() + riskLimitsCacheMs,
    };
  }

  function invalidateAccount(billingAccountId: string): void {
    accountGenerations.set(billingAccountId, (accountGenerations.get(billingAccountId) ?? 0) + 1);
    const prefix = `${billingAccountId}:`;
    for (const key of accountEligibility.keys()) {
      if (key.startsWith(prefix)) accountEligibility.delete(key);
    }
    for (const key of accountProbes.keys()) {
      if (key.startsWith(prefix)) accountProbes.delete(key);
    }
    if (accountGenerations.size > MAX_ACCOUNT_CACHE_ENTRIES * 2) {
      globalAccountGeneration++;
      accountGenerations.clear();
      accountEligibility.clear();
    }
  }

  function invalidateAll(): void {
    invalidateRiskLimits();
    globalAccountGeneration++;
    accountGenerations.clear();
    accountEligibility.clear();
    accountProbes.clear();
  }

  function recordAccountEligibility(
    billingAccountId: string,
    apiKeyId: string | null,
    eligible: boolean,
  ): void {
    if (!enabled) return;
    if (accountEligibility.size >= MAX_ACCOUNT_CACHE_ENTRIES) accountEligibility.clear();
    accountEligibility.set(eligibilityKey(billingAccountId, apiKeyId), {
      eligible,
      expiresAtMs: Date.now() + accountCacheTtlMs,
    });
  }

  function ensureAccountKeyEligible(
    billingAccountId: string,
    apiKeyId: string | null,
  ): Promise<boolean> {
    const key = eligibilityKey(billingAccountId, apiKeyId);
    const cached = accountEligibility.get(key);
    if (cached !== undefined && Date.now() < cached.expiresAtMs) {
      return Promise.resolve(cached.eligible);
    }
    const existing = accountProbes.get(key);
    if (existing) return existing;
    const globalGen = globalAccountGeneration;
    const gen = accountGenerations.get(billingAccountId) ?? 0;
    const run = (async () => {
      const [row] = apiKeyId
        ? await db<{ eligible: boolean }[]>`
            SELECT
              NOT EXISTS (
                SELECT 1 FROM public.enterprise_accounts
                WHERE billing_account_id = ${billingAccountId}::uuid
              )
              AND EXISTS (
                SELECT 1 FROM public.api_keys
                WHERE id = ${apiKeyId}::uuid
                  AND billing_account_id = ${billingAccountId}::uuid
                  AND spend_limit_atoms IS NULL
              ) AS eligible
          `
        : await db<{ eligible: boolean }[]>`
            SELECT NOT EXISTS (
              SELECT 1 FROM public.enterprise_accounts
              WHERE billing_account_id = ${billingAccountId}::uuid
            ) AS eligible
          `;
      const eligible = Boolean(row?.eligible);
      if (
        globalGen === globalAccountGeneration &&
        (accountGenerations.get(billingAccountId) ?? 0) === gen
      ) {
        if (accountEligibility.size >= MAX_ACCOUNT_CACHE_ENTRIES) accountEligibility.clear();
        accountEligibility.set(key, {
          eligible,
          expiresAtMs: Date.now() + accountCacheTtlMs,
        });
      }
      return eligible;
    })().finally(() => {
      if (accountProbes.get(key) === run) accountProbes.delete(key);
    });
    accountProbes.set(key, run);
    return run;
  }

  function isRequestShapeEligible(input: AcquireHoldInput, reserved: FastHoldRequest): boolean {
    if (!enabled) return false;
    if (input.currency === SERVICE_POINTS) return false;
    if (input.idempotency_key !== null) return false;
    if (
      input.customer_pricing_snapshot !== undefined ||
      input.supplier_pricing_snapshot !== undefined
    ) {
      return false;
    }
    if (reserved.attempt.usage_authorization?.conversation_v1) return false;
    const wlFreeBefore = reserved.walletLease.freeInMemory + reserved.customerAtoms;
    const slFreeBefore = reserved.supplierLease.freeInMemory + reserved.supplierAtoms;
    if (wlFreeBefore < reserved.customerAtoms * minHeadroomMultiplier) return false;
    if (slFreeBefore < reserved.supplierAtoms) return false;
    return true;
  }

  function checkCachedEligibilitySync(
    billingAccountId: string,
    apiKeyId: string | null,
  ): boolean | null {
    const nowMs = Date.now();
    let riskKnown: boolean | null = null;
    if (riskLimitsCacheMs > 0 && riskState !== null && nowMs < riskState.expiresAtMs) {
      if (riskState.active) return false;
      riskKnown = true;
    }
    const acct = accountEligibility.get(eligibilityKey(billingAccountId, apiKeyId));
    let acctKnown: boolean | null = null;
    if (acct !== undefined && nowMs < acct.expiresAtMs) {
      if (!acct.eligible) return false;
      acctKnown = true;
    }
    return riskKnown === true && acctKnown === true ? true : null;
  }

  async function verifyEligibility(
    billingAccountId: string,
    apiKeyId: string | null,
  ): Promise<boolean> {
    const [riskActive, acctEligible] = await Promise.all([
      ensureRiskLimitsChecked(),
      ensureAccountKeyEligible(billingAccountId, apiKeyId),
    ]);
    return !riskActive && acctEligible;
  }

  async function tryLeasedMaterialize(
    meta: LeasedHoldMeta,
    input: AcquireHoldInput,
  ): Promise<{ admitted: boolean; needsTransactional: boolean }> {
    const apiKeyId = input.api_key_id ?? null;
    const lockedKeys = apiKeyId
      ? db`
          SELECT id, billing_account_id, spend_limit_atoms
          FROM public.api_keys
          WHERE id = ${apiKeyId}::uuid
          FOR SHARE
        `
      : db`SELECT NULL::uuid AS id, NULL::uuid AS billing_account_id, NULL::numeric AS spend_limit_atoms WHERE false`;
    const insert = db`public.acquire_leased_holds(
      ${leases.nodeId},
      ${[meta.walletLeaseId]}::uuid[],
      ${[meta.supplierLeaseId]}::uuid[],
      ${[meta.requestId]}::uuid[],
      ${[meta.billingAccountId]}::uuid[],
      ${[meta.walletId]}::uuid[],
      ${[apiKeyId]}::uuid[],
      ${[meta.pricingOverrideId]}::uuid[],
      ${[meta.discountNumerator]}::numeric[],
      ${[meta.discountDenominator]}::numeric[],
      ${[meta.operation]}::text[],
      ${[meta.model]}::text[],
      ${[input.fingerprint]}::text[],
      ${[meta.heldCustomerAtoms.toString()]}::numeric[],
      ${[JSON.stringify([meta.attempt])]}::text[],
      ${[meta.walletLeaseId]}::uuid[],
      ${[meta.supplierLeaseId]}::uuid[],
      ${[input.expires_at]}::timestamptz[],
      ${[null]}::text[]
    )`;
    const [row] = await db<{ needs_transactional: boolean; admitted: string[] | null }[]>`
      WITH locked_keys AS MATERIALIZED (
        ${lockedKeys}
      ), checked AS MATERIALIZED (
        SELECT (
          EXISTS (
            SELECT 1 FROM public.enterprise_accounts e
            WHERE e.billing_account_id = ${meta.billingAccountId}::uuid
          )
          OR (
            ${apiKeyId}::uuid IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM locked_keys k
              WHERE k.id = ${apiKeyId}::uuid
                AND k.billing_account_id = ${meta.billingAccountId}::uuid
                AND k.spend_limit_atoms IS NULL
            )
          )
        ) AS needs_transactional
      )
      SELECT needs_transactional, CASE WHEN NOT needs_transactional THEN ${insert} END AS admitted
      FROM checked
    `;
    const needsTransactional = Boolean(row?.needs_transactional);
    const targetId = meta.requestId.toLowerCase();
    const admitted =
      !needsTransactional && (row?.admitted ?? []).some((id) => id.toLowerCase() === targetId);
    return { admitted, needsTransactional };
  }

  async function hasExistingCharge(requestId: string): Promise<boolean> {
    const [row] = await db<{ found: number }[]>`
      SELECT 1 AS found FROM public.billing_charges
      WHERE request_id = ${requestId}::uuid
      LIMIT 1
    `;
    return Boolean(row);
  }

  async function hasExistingHold(requestId: string): Promise<boolean> {
    const [row] = await db<{ found: number }[]>`
      SELECT 1 AS found FROM public.billing_holds
      WHERE request_id = ${requestId}::uuid
      LIMIT 1
    `;
    return Boolean(row);
  }

  async function materializeHold(meta: LeasedHoldMeta): Promise<MaterializeResult> {
    if (meta.materialized !== false || meta.fastState === "closed") return { ok: true };
    try {
      const input = meta.fastInput;
      if (!input) {
        leases.releaseUnmaterializedHold(meta.requestId, {
          retireLeases: true,
          restoreMemory: false,
          markReleased: true,
        });
        return {
          ok: false,
          reason: "failed",
          message: "Missing fast hold input for materialization",
        };
      }

      if (await hasExistingCharge(meta.requestId)) {
        leases.releaseUnmaterializedHold(meta.requestId, {
          retireLeases: true,
          restoreMemory: false,
          markReleased: true,
        });
        return { ok: false, reason: "already_settled", message: "Request already settled" };
      }

      let needsTransactional = false;
      try {
        const attempt = () => tryLeasedMaterialize(meta, input);
        const outcome = await attempt().catch((error: unknown) => {
          if (!isTransientPgConcurrencyError(error)) throw error;
          return attempt();
        });
        if (outcome.admitted) {
          meta.materialized = true;
          delete meta.fastState;
          delete meta.fastCommitDone;
          delete meta.fastInput;
          return { ok: true };
        }
        needsTransactional = outcome.needsTransactional;
      } catch (error) {
        const refusal = riskBudgetRefusal(error);
        if (refusal) {
          markRiskLimitsActive();
          leases.releaseUnmaterializedHold(meta.requestId, {
            retireLeases: true,
            restoreMemory: true,
            markReleased: true,
          });
          return { ok: false, reason: "risk_budget_exhausted", message: refusal.message };
        }
        const code = postgresState(error);
        const retryViaTransactional =
          isTransientPgConcurrencyError(error) || code === "57014" || code?.startsWith("23");
        if (!retryViaTransactional) throw error;
      }

      if (await hasExistingCharge(meta.requestId)) {
        leases.releaseUnmaterializedHold(meta.requestId, {
          retireLeases: true,
          restoreMemory: false,
          markReleased: true,
        });
        return { ok: false, reason: "already_settled", message: "Request already settled" };
      }

      if (await hasExistingHold(meta.requestId)) {
        leases.releaseUnmaterializedHold(meta.requestId, {
          retireLeases: true,
          restoreMemory: false,
          markReleased: true,
        });
        return { ok: true };
      }

      if (needsTransactional) invalidateAccount(meta.billingAccountId);
      leases.releaseUnmaterializedHold(meta.requestId, {
        retireLeases: !needsTransactional,
        restoreMemory: true,
        markReleased: false,
      });
      if (!transactionalFallback) {
        leases.markUnmaterializedReleased(meta.requestId);
        return {
          ok: false,
          reason: "failed",
          message: "Transactional fallback is not bound for materialization",
        };
      }
      const { admission: _admission, clamp_to_budget: _clamp, ...rest } = input;
      const materializeInput: AcquireHoldInput = {
        ...rest,
        customer_atoms: meta.heldCustomerAtoms.toString(),
        supplier_atoms: meta.heldSupplierAtoms.toString(),
      };
      const res = await transactionalFallback(materializeInput);
      if (res.ok) return { ok: true };
      if (res.code === "risk_budget_exhausted") {
        markRiskLimitsActive();
        leases.markUnmaterializedReleased(meta.requestId);
        return { ok: false, reason: "risk_budget_exhausted", message: res.message };
      }
      leases.markUnmaterializedReleased(meta.requestId);
      if (await hasExistingCharge(meta.requestId)) {
        return { ok: false, reason: "already_settled", message: "Request already settled" };
      }
      return { ok: false, reason: "failed", message: res.message };
    } catch (error) {
      if (leases.holdById(meta.requestId)?.materialized === false) {
        leases.releaseUnmaterializedHold(meta.requestId, {
          retireLeases: true,
          restoreMemory: false,
          markReleased: true,
        });
      } else {
        leases.markUnmaterializedReleased(meta.requestId);
      }
      throw error;
    }
  }

  function ensureMaterialized(requestId: string): Promise<MaterializeResult> {
    const key = requestId.toLowerCase();
    const existing = inFlightMaterializations.get(key);
    if (existing) return existing;
    const meta = leases.holdById(requestId);
    if (!meta) {
      if (leases.wasUnmaterializedReleased(requestId)) {
        return Promise.all([hasExistingCharge(requestId), hasExistingHold(requestId)]).then(
          ([settled, held]) => {
            if (settled) {
              return { ok: false, reason: "already_settled", message: "Request already settled" };
            }
            if (held) return { ok: true };
            return {
              ok: false,
              reason: "failed",
              message: "Fast hold was released and cannot be materialized",
            };
          },
        );
      }
      return Promise.resolve({ ok: true });
    }
    if (meta.materialized !== false || meta.fastState === "closed") {
      return Promise.resolve({ ok: true });
    }
    if (meta.fastState === "committing_fast" && meta.fastCommitDone) {
      return meta.fastCommitDone.then(() => ensureMaterialized(requestId));
    }
    meta.fastState = "materializing";
    const run = materializeHold(meta).finally(() => {
      if (inFlightMaterializations.get(key) === run) {
        inFlightMaterializations.delete(key);
      }
    });
    inFlightMaterializations.set(key, run);
    return run;
  }

  return {
    enabled,
    bindTransactionalFallback(fn: (input: AcquireHoldInput) => Promise<AcquireHoldResult>): void {
      transactionalFallback = fn;
    },
    isRequestShapeEligible,
    checkCachedEligibilitySync,
    verifyEligibility,
    refreshRiskLimits,
    invalidateRiskLimits,
    markRiskLimitsActive,
    invalidateAccount,
    invalidateAll,
    recordAccountEligibility,
    hasPendingMaterialization(requestId: string): boolean {
      return inFlightMaterializations.has(requestId.toLowerCase());
    },
    async awaitMaterialization(requestId: string): Promise<void> {
      const pending = inFlightMaterializations.get(requestId.toLowerCase());
      if (pending) await pending.catch(() => undefined);
    },
    ensureMaterialized,
    async drain(): Promise<void> {
      while (riskProbe || accountProbes.size > 0 || inFlightMaterializations.size > 0) {
        const waits: Promise<unknown>[] = [];
        if (riskProbe) waits.push(riskProbe);
        for (const p of accountProbes.values()) waits.push(p);
        for (const p of inFlightMaterializations.values()) waits.push(p);
        await Promise.allSettled(waits);
      }
    },
  };
}
