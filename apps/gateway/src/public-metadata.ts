import { normalizeModelCapabilities } from "@gateway/ai/values";
import { computeSpendWindowKey } from "@gateway/billing";
import { GatewayError } from "@gateway/contracts";
import type { PricingSnapshotSummary } from "@gateway/db";
import { formatAtomsToDecimal, type SettlementCurrency } from "@gateway/kernel";
import type { Context, Hono } from "hono";
import type { GatewayHonoEnv } from "./app.ts";
import { isRestrictedMemberKey } from "./auth.ts";
import type { GatewayDeps } from "./inference/types.ts";
import { buildPublicPricingSummary } from "./public-pricing-summary.ts";
import { authenticateAndGuardClient, formatErrorResponse } from "./proxy.ts";
import { effectiveChannelWeight, getActiveRuntimeOverride } from "./routing.ts";
import { getRouteMetadata, type CatalogModel, type GatewaySnapshot } from "./snapshot.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type KeyMetricsRow = {
  spent_atoms: string | null;
  member_allocated_atoms: string | null;
  member_spent_atoms: string | null;
};

const CREDITS_TOTALS_CACHE_TTL_MS = 5_000;
const CREDITS_TOTALS_CACHE_MAX_ORGS = 2_048;

type CreditsWalletRow = {
  organization_id: string;
  currency: SettlementCurrency;
  cash_atoms: string;
  balance_version?: string | null;
  frozen_debt: boolean;
  grant_remaining_atoms: string;
  subscription_remaining_atoms: string;
  total_credits_atoms?: string | null;
  total_usage_atoms?: string | null;
};

type CreditsTotalsRow = {
  total_credits_atoms: string;
  total_usage_atoms: string;
};

type CachedCreditTotals = {
  readonly balanceVersion: string;
  readonly expiresAtMs: number;
  readonly totalCreditsAtoms: string;
  readonly totalUsageAtoms: string;
};

type GenerationRow = {
  id: string;
  request_id: string;
  response_id: string | null;
  model_public_id: string;
  operation: string;
  channel_name: string | null;
  input_tokens: string;
  output_tokens: string;
  cache_read_tokens: string;
  reasoning_tokens: string;
  media_units: string;
  customer_cost_atoms: string;
  customer_currency: SettlementCurrency;
  latency_ms: number;
  ttft_ms: number | null;
  pricing_snapshot: PricingSnapshotSummary | string | null;
  created_at: string;
};

function parsePricingSnapshot(
  raw: PricingSnapshotSummary | string | null,
): PricingSnapshotSummary | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as PricingSnapshotSummary)
        : null;
    } catch {
      return null;
    }
  }
  return typeof raw === "object" && !Array.isArray(raw) ? raw : null;
}

function sanitizeCustomerPricingSnapshot(
  raw: PricingSnapshotSummary | string | null,
): Omit<PricingSnapshotSummary, "sc"> | null {
  const parsed = parsePricingSnapshot(raw);
  if (!parsed) return null;
  const { sc: _supplierRateCardId, ...customerFields } = parsed;
  return customerFields;
}

function buildPublicModelView(input: {
  model: CatalogModel;
  snapshot: GatewaySnapshot;
  currency: SettlementCurrency;
  ratedAtIso: string;
  organizationId: string;
  customerGroupId: string | null;
}) {
  const { model, snapshot, currency, ratedAtIso, organizationId, customerGroupId } = input;
  return {
    id: model.publicId,
    object: "model",
    created: Math.floor(snapshot.loadedAtMs / 1000),
    owned_by: model.providerFamily,
    display_name: model.displayName,
    context_window: model.contextWindow,
    max_output_tokens: model.maxOutputTokens,
    capabilities: normalizeModelCapabilities(model.capabilities),
    allowed_operations: model.allowedOperations,
    pricing: buildPublicPricingSummary({
      plan: snapshot.pricingPlan,
      currencyDecimals: snapshot.currencyDecimals,
      modelPublicId: model.publicId,
      operations: model.allowedOperations,
      currency,
      ratedAtIso,
      organizationId,
      customerGroupId,
    }),
  };
}

export function registerPublicMetadataRoutes(app: Hono<GatewayHonoEnv>, deps: GatewayDeps): void {
  const { db, quotaGuard, snapshotStore, router, nowMs } = deps;

  app.get("/v1/models", async (c) => {
    const requestId = crypto.randomUUID();
    try {
      const { apiKey } = await authenticateAndGuardClient({
        deps,
        request: c.req.raw,
        peerIp: c.env?.peerIp,
        checkRevocationNow: true,
      });
      const snapshot = snapshotStore.get();
      const ratedAtIso = new Date(nowMs()).toISOString();
      const allowed = apiKey.allowedModels !== null ? new Set(apiKey.allowedModels) : null;
      const data = [...snapshot.modelsByPublicId.values()]
        .filter((model) => !allowed || allowed.has(model.publicId))
        .map((model) =>
          buildPublicModelView({
            model,
            snapshot,
            currency: apiKey.orgSettlementCurrency,
            ratedAtIso,
            organizationId: apiKey.organizationId,
            customerGroupId: apiKey.customerGroupId,
          }),
        );
      return c.json({ object: "list", data });
    } catch (error) {
      return formatErrorResponse("chat", error, requestId);
    }
  });

  app.get("/v1/models/:id{.+}", async (c) => {
    const requestId = crypto.randomUUID();
    try {
      const { apiKey } = await authenticateAndGuardClient({
        deps,
        request: c.req.raw,
        peerIp: c.env?.peerIp,
        checkRevocationNow: true,
      });
      const pathname = new URL(c.req.url).pathname;
      const rawTail = pathname.startsWith("/v1/models/")
        ? pathname.slice("/v1/models/".length)
        : c.req.param("id");
      const isEndpoints = rawTail.endsWith("/endpoints");
      const rawModelSegment = isEndpoints ? rawTail.slice(0, -"/endpoints".length) : rawTail;

      let modelId: string;
      try {
        modelId = decodeURIComponent(rawModelSegment).replace(/\/+$/, "");
      } catch (error) {
        if (error instanceof URIError) {
          return formatErrorResponse(
            "chat",
            new GatewayError(400, "invalid_request", "Malformed URL-encoded model identifier"),
            requestId,
          );
        }
        throw error;
      }

      const snapshot = snapshotStore.get();
      const model = snapshot.modelsByPublicId.get(modelId);
      if (
        !model ||
        (apiKey.allowedModels !== null && !apiKey.allowedModels.includes(model.publicId))
      ) {
        return formatErrorResponse(
          "chat",
          new GatewayError(404, "model_not_found", `Unknown model: ${modelId}`),
          requestId,
        );
      }

      const currentMs = nowMs();
      const ratedAtIso = new Date(currentMs).toISOString();
      if (!isEndpoints) {
        return c.json(
          buildPublicModelView({
            model,
            snapshot,
            currency: apiKey.orgSettlementCurrency,
            ratedAtIso,
            organizationId: apiKey.organizationId,
            customerGroupId: apiKey.customerGroupId,
          }),
        );
      }

      const routes = (snapshot.routesByModelId.get(model.id) ?? []).filter((route) => {
        if (!route.enabled || !route.channel.enabled || route.weight <= 0) return false;
        const override = getActiveRuntimeOverride(route.channel, currentMs);
        if (
          override &&
          (override.forcedStatus === "DISABLED" || override.forcedStatus === "DRAINING")
        ) {
          return false;
        }
        return effectiveChannelWeight(route.channel, currentMs) > 0;
      });

      const endpoints = routes.map((route) => {
        const meta = getRouteMetadata(route);
        const metrics = router.getChannelMetrics(route.channelId);
        const policy = route.channel.routingPolicy;
        const supportedOperations =
          route.operations.length > 0
            ? [...route.operations]
            : model.allowedOperations.length > 0
              ? [...model.allowedOperations]
              : [...model.capabilities];
        return {
          name: `${model.displayName} | ${route.channel.name}`,
          provider_name: route.channel.name,
          tag: meta.tags[0] ?? route.channel.providerPreset,
          context_length: model.contextWindow,
          max_completion_tokens: model.maxOutputTokens,
          supported_operations: supportedOperations,
          zdr: meta.zdr,
          data_collection: meta.dataCollection ?? (meta.zdr ? "deny" : "allow"),
          region: typeof policy.region === "string" ? policy.region : null,
          latency_ms: metrics.samples > 0 ? Math.round(metrics.ewmaTtftMs * 100) / 100 : null,
          throughput_tps:
            metrics.samples > 0 && metrics.ewmaTps > 0
              ? Math.round(metrics.ewmaTps * 100) / 100
              : null,
          pricing: buildPublicPricingSummary({
            plan: snapshot.pricingPlan,
            currencyDecimals: snapshot.currencyDecimals,
            modelPublicId: model.publicId,
            operations: route.operations.length > 0 ? route.operations : model.allowedOperations,
            currency: apiKey.orgSettlementCurrency,
            ratedAtIso,
            organizationId: apiKey.organizationId,
            customerGroupId: apiKey.customerGroupId,
            channelId: route.channelId,
          }),
        };
      });

      return c.json({
        data: {
          id: model.publicId,
          name: model.displayName,
          endpoints,
        },
      });
    } catch (error) {
      return formatErrorResponse("chat", error, requestId);
    }
  });

  const inflightKeyMetrics = new Map<string, Promise<KeyMetricsRow | undefined>>();
  const inflightCreditsWallet = new Map<string, Promise<CreditsWalletRow | undefined>>();
  const inflightCreditsTotals = new Map<string, Promise<CreditsTotalsRow>>();
  const creditsTotalsCache = new Map<string, CachedCreditTotals>();

  function putCreditsTotalsCache(orgId: string, entry: CachedCreditTotals): void {
    if (creditsTotalsCache.has(orgId)) {
      creditsTotalsCache.delete(orgId);
    } else if (creditsTotalsCache.size >= CREDITS_TOTALS_CACHE_MAX_ORGS) {
      const oldest = creditsTotalsCache.keys().next().value;
      if (oldest !== undefined) creditsTotalsCache.delete(oldest);
    }
    creditsTotalsCache.set(orgId, entry);
  }

  function coalesceInFlight<T>(
    inflight: Map<string, Promise<T>>,
    key: string,
    loader: () => Promise<T>,
  ): Promise<T> {
    const existing = inflight.get(key);
    if (existing) return existing;
    const promise = loader().finally(() => {
      if (inflight.get(key) === promise) inflight.delete(key);
    });
    inflight.set(key, promise);
    return promise;
  }

  const handleKeyInfo = async (c: Context<GatewayHonoEnv>) => {
    const requestId = crypto.randomUUID();
    try {
      const { apiKey } = await authenticateAndGuardClient({
        deps,
        request: c.req.raw,
        peerIp: c.env?.peerIp,
        checkRevocationNow: true,
      });
      const currentMs = nowMs();
      const windowKey = computeSpendWindowKey(apiKey.spendLimitWindow ?? "LIFETIME", currentMs);
      const keyMetricsCacheKey = `${apiKey.id}:${windowKey}:${apiKey.memberUserId ?? ""}`;
      const row = await coalesceInFlight(inflightKeyMetrics, keyMetricsCacheKey, async () => {
        const [loaded] = await db<KeyMetricsRow[]>`
          SELECT
            (
              SELECT b.spent_atoms::text
              FROM public.api_key_spend_buckets b
              WHERE b.api_key_id = ${apiKey.id}::uuid
                AND b.window_key = ${windowKey}
              LIMIT 1
            ) AS spent_atoms,
            (
              SELECT a.allocated_atoms::text
              FROM public.enterprise_member_allocations a
              WHERE ${apiKey.memberUserId}::uuid IS NOT NULL
                AND a.organization_id = ${apiKey.organizationId}::uuid
                AND a.user_id = ${apiKey.memberUserId}::uuid
                AND a.revoked_at IS NULL
                AND (a.expires_at IS NULL OR a.expires_at > now())
              LIMIT 1
            ) AS member_allocated_atoms,
            (
              SELECT a.spent_atoms::text
              FROM public.enterprise_member_allocations a
              WHERE ${apiKey.memberUserId}::uuid IS NOT NULL
                AND a.organization_id = ${apiKey.organizationId}::uuid
                AND a.user_id = ${apiKey.memberUserId}::uuid
                AND a.revoked_at IS NULL
                AND (a.expires_at IS NULL OR a.expires_at > now())
              LIMIT 1
            ) AS member_spent_atoms
        `;
        return loaded;
      });
      const spentAtoms =
        row?.spent_atoms !== null && row?.spent_atoms !== undefined ? BigInt(row.spent_atoms) : 0n;
      let reservedAtoms = 0n;
      if (apiKey.spendLimitAtoms !== null) {
        const keyState = await quotaGuard.inspectKeySpend(apiKey.id, windowKey).catch(() => null);
        if (keyState) reservedAtoms = keyState.reservedAtoms;
      }
      const limitRemainingAtoms =
        apiKey.spendLimitAtoms !== null
          ? (() => {
              const rem = apiKey.spendLimitAtoms - spentAtoms - reservedAtoms;
              return (rem > 0n ? rem : 0n).toString();
            })()
          : null;
      let memberReservedAtoms = 0n;
      if (apiKey.memberUserId) {
        const memState = await quotaGuard
          .inspectMemberAllocation(apiKey.organizationId, apiKey.memberUserId)
          .catch(() => null);
        if (memState) memberReservedAtoms = memState.reservedAtoms;
      }
      const memberRemainingAtoms =
        row?.member_allocated_atoms !== null &&
        row?.member_allocated_atoms !== undefined &&
        row?.member_spent_atoms !== null &&
        row?.member_spent_atoms !== undefined
          ? (() => {
              const rem =
                BigInt(row.member_allocated_atoms) -
                BigInt(row.member_spent_atoms) -
                memberReservedAtoms;
              return (rem > 0n ? rem : 0n).toString();
            })()
          : null;

      return c.json({
        data: {
          id: apiKey.id,
          label: apiKey.name,
          key_prefix: apiKey.keyPrefix,
          organization_id: apiKey.organizationId,
          currency: apiKey.orgSettlementCurrency,
          allowed_models: apiKey.allowedModels,
          tags: [...apiKey.tags],
          rpm_limit: apiKey.rpmLimit,
          tpm_limit: apiKey.tpmLimit !== null ? Number(apiKey.tpmLimit) : null,
          max_concurrency: apiKey.maxConcurrency,
          limit_atoms: apiKey.spendLimitAtoms !== null ? apiKey.spendLimitAtoms.toString() : null,
          usage_atoms: spentAtoms.toString(),
          limit_remaining_atoms: limitRemainingAtoms,
          limit_window: apiKey.spendLimitWindow,
          expires_at:
            apiKey.expiresAtMs !== null ? new Date(apiKey.expiresAtMs).toISOString() : null,
          member_user_id: apiKey.memberUserId,
          member_remaining_atoms: memberRemainingAtoms,
        },
      });
    } catch (error) {
      return formatErrorResponse("chat", error, requestId);
    }
  };

  app.get("/v1/key", handleKeyInfo);
  app.get("/v1/auth/key", handleKeyInfo);

  app.get("/v1/credits", async (c) => {
    const requestId = crypto.randomUUID();
    try {
      const { apiKey } = await authenticateAndGuardClient({
        deps,
        request: c.req.raw,
        peerIp: c.env?.peerIp,
        checkRevocationNow: true,
      });
      if (isRestrictedMemberKey(apiKey)) {
        throw new GatewayError(
          403,
          "forbidden",
          "Organization credits are restricted to organization owners and administrators",
        );
      }
      const walletRow = await coalesceInFlight(
        inflightCreditsWallet,
        apiKey.organizationId,
        async () => {
          const [loaded] = await db<CreditsWalletRow[]>`
            SELECT
              w.organization_id,
              w.currency,
              w.cash_atoms::text,
              w.balance_version::text,
              w.frozen_debt,
              coalesce(g.grant_remaining_atoms, 0)::text AS grant_remaining_atoms,
              coalesce(s.subscription_remaining_atoms, 0)::text AS subscription_remaining_atoms
            FROM public.wallets w
            LEFT JOIN LATERAL (
              SELECT coalesce(sum(wg.remaining_atoms), 0)::bigint AS grant_remaining_atoms
              FROM public.wallet_grants wg
              WHERE wg.organization_id = w.organization_id
                AND wg.remaining_atoms > 0
                AND (wg.expires_at IS NULL OR wg.expires_at > now())
            ) g ON true
            LEFT JOIN LATERAL (
              SELECT coalesce(sum(sub.remaining_atoms), 0)::bigint AS subscription_remaining_atoms
              FROM public.subscriptions sub
              WHERE sub.organization_id = w.organization_id
                AND sub.status = 'ACTIVE'
                AND sub.remaining_atoms > 0
                AND sub.period_end > now()
            ) s ON true
            WHERE w.organization_id = ${apiKey.organizationId}::uuid
          `;
          return loaded;
        },
      );
      if (!walletRow) {
        throw new GatewayError(404, "wallet_not_found", "Organization wallet not found");
      }

      let totalCreditsStr: string;
      let totalUsageStr: string;
      const balanceVersion = walletRow.balance_version ?? null;
      if (balanceVersion === null) {
        totalCreditsStr = walletRow.total_credits_atoms ?? "0";
        totalUsageStr = walletRow.total_usage_atoms ?? "0";
      } else {
        const currentMs = nowMs();
        const cached = creditsTotalsCache.get(apiKey.organizationId);
        if (cached && cached.balanceVersion === balanceVersion && cached.expiresAtMs > currentMs) {
          totalCreditsStr = cached.totalCreditsAtoms;
          totalUsageStr = cached.totalUsageAtoms;
        } else {
          const totalsKey = `${apiKey.organizationId}:${balanceVersion}`;
          const loadedTotals = await coalesceInFlight(
            inflightCreditsTotals,
            totalsKey,
            async () => {
              const [totals] = await db<CreditsTotalsRow[]>`
                SELECT
                  coalesce(
                    sum(wt.sub_delta_atoms + wt.grant_delta_atoms + wt.cash_delta_atoms)
                      FILTER (WHERE wt.kind NOT IN ('USAGE_BATCH', 'CHARGE_REFUND')),
                    0
                  )::bigint::text AS total_credits_atoms,
                  coalesce(
                    sum(-(wt.sub_delta_atoms + wt.grant_delta_atoms + wt.cash_delta_atoms))
                      FILTER (WHERE wt.kind IN ('USAGE_BATCH', 'CHARGE_REFUND')),
                    0
                  )::bigint::text AS total_usage_atoms
                FROM public.wallet_transactions wt
                WHERE wt.organization_id = ${apiKey.organizationId}::uuid
              `;
              return {
                total_credits_atoms:
                  totals?.total_credits_atoms ?? walletRow.total_credits_atoms ?? "0",
                total_usage_atoms: totals?.total_usage_atoms ?? walletRow.total_usage_atoms ?? "0",
              };
            },
          );
          totalCreditsStr = loadedTotals.total_credits_atoms;
          totalUsageStr = loadedTotals.total_usage_atoms;
          putCreditsTotalsCache(apiKey.organizationId, {
            balanceVersion,
            expiresAtMs: nowMs() + CREDITS_TOTALS_CACHE_TTL_MS,
            totalCreditsAtoms: totalCreditsStr,
            totalUsageAtoms: totalUsageStr,
          });
        }
      }

      const cashAtoms = BigInt(walletRow.cash_atoms);
      const grantRemainingAtoms = BigInt(walletRow.grant_remaining_atoms);
      const subscriptionRemainingAtoms = BigInt(walletRow.subscription_remaining_atoms);
      const frozenDebt = walletRow.frozen_debt || cashAtoms < 0n;
      const availableAtoms = frozenDebt
        ? 0n
        : cashAtoms + grantRemainingAtoms + subscriptionRemainingAtoms;
      const totalCreditsRaw = BigInt(totalCreditsStr);
      const totalUsageRaw = BigInt(totalUsageStr);

      return c.json({
        data: {
          organization_id: walletRow.organization_id,
          currency: walletRow.currency,
          total_credits_atoms: (totalCreditsRaw > 0n ? totalCreditsRaw : 0n).toString(),
          total_usage_atoms: (totalUsageRaw > 0n ? totalUsageRaw : 0n).toString(),
          available_atoms: availableAtoms.toString(),
          cash_atoms: cashAtoms.toString(),
          grant_remaining_atoms: grantRemainingAtoms.toString(),
          subscription_remaining_atoms: subscriptionRemainingAtoms.toString(),
          frozen_debt: frozenDebt,
        },
      });
    } catch (error) {
      return formatErrorResponse("chat", error, requestId);
    }
  });

  const handleGeneration = async (c: Context<GatewayHonoEnv>, rawId: string | undefined) => {
    const requestId = crypto.randomUUID();
    try {
      const { apiKey } = await authenticateAndGuardClient({
        deps,
        request: c.req.raw,
        peerIp: c.env?.peerIp,
        checkRevocationNow: true,
      });
      const lookupId = rawId?.trim() ?? "";
      if (!lookupId || lookupId.length > 256) {
        throw new GatewayError(400, "invalid_request", "Missing or invalid generation id");
      }
      const strippedGenUuid =
        lookupId.startsWith("gen_") && UUID_RE.test(lookupId.slice(4)) ? lookupId.slice(4) : null;
      const lookupUuid = UUID_RE.test(lookupId) ? lookupId : strippedGenUuid;

      const restrictedMemberUserId = isRestrictedMemberKey(apiKey) ? apiKey.memberUserId : null;
      const rows = lookupUuid
        ? restrictedMemberUserId !== null
          ? await db<GenerationRow[]>`
              SELECT
                uc.id,
                uc.request_id,
                uc.response_id,
                COALESCE(m.public_id, uc.model_id::text) AS model_public_id,
                uc.operation,
                ch.name AS channel_name,
                uc.input_tokens::text,
                uc.output_tokens::text,
                uc.cache_read_tokens::text,
                uc.reasoning_tokens::text,
                uc.media_units::text,
                uc.customer_cost_atoms::text,
                uc.customer_currency,
                uc.latency_ms,
                uc.ttft_ms,
                COALESCE(ps.snapshot, uc.pricing_snapshot) AS pricing_snapshot,
                to_char(uc.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
              FROM public.usage_charges uc
              LEFT JOIN public.models m ON m.id = uc.model_id
              LEFT JOIN public.channels ch ON ch.id = uc.channel_id
              LEFT JOIN public.pricing_snapshots ps ON ps.id = uc.pricing_snapshot_id
              WHERE uc.organization_id = ${apiKey.organizationId}::uuid
                AND uc.member_user_id = ${restrictedMemberUserId}::uuid
                AND (
                  uc.request_id = ${lookupUuid}::uuid
                  OR uc.id = ${lookupUuid}::uuid
                  OR uc.response_id = ${lookupId}
                )
              ORDER BY uc.created_at DESC
              LIMIT 1
            `
          : await db<GenerationRow[]>`
              SELECT
                uc.id,
                uc.request_id,
                uc.response_id,
                COALESCE(m.public_id, uc.model_id::text) AS model_public_id,
                uc.operation,
                ch.name AS channel_name,
                uc.input_tokens::text,
                uc.output_tokens::text,
                uc.cache_read_tokens::text,
                uc.reasoning_tokens::text,
                uc.media_units::text,
                uc.customer_cost_atoms::text,
                uc.customer_currency,
                uc.latency_ms,
                uc.ttft_ms,
                COALESCE(ps.snapshot, uc.pricing_snapshot) AS pricing_snapshot,
                to_char(uc.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
              FROM public.usage_charges uc
              LEFT JOIN public.models m ON m.id = uc.model_id
              LEFT JOIN public.channels ch ON ch.id = uc.channel_id
              LEFT JOIN public.pricing_snapshots ps ON ps.id = uc.pricing_snapshot_id
              WHERE uc.organization_id = ${apiKey.organizationId}::uuid
                AND (
                  uc.request_id = ${lookupUuid}::uuid
                  OR uc.id = ${lookupUuid}::uuid
                  OR uc.response_id = ${lookupId}
                )
              ORDER BY uc.created_at DESC
              LIMIT 1
            `
        : restrictedMemberUserId !== null
          ? await db<GenerationRow[]>`
              SELECT
                uc.id,
                uc.request_id,
                uc.response_id,
                COALESCE(m.public_id, uc.model_id::text) AS model_public_id,
                uc.operation,
                ch.name AS channel_name,
                uc.input_tokens::text,
                uc.output_tokens::text,
                uc.cache_read_tokens::text,
                uc.reasoning_tokens::text,
                uc.media_units::text,
                uc.customer_cost_atoms::text,
                uc.customer_currency,
                uc.latency_ms,
                uc.ttft_ms,
                COALESCE(ps.snapshot, uc.pricing_snapshot) AS pricing_snapshot,
                to_char(uc.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
              FROM public.usage_charges uc
              LEFT JOIN public.models m ON m.id = uc.model_id
              LEFT JOIN public.channels ch ON ch.id = uc.channel_id
              LEFT JOIN public.pricing_snapshots ps ON ps.id = uc.pricing_snapshot_id
              WHERE uc.organization_id = ${apiKey.organizationId}::uuid
                AND uc.member_user_id = ${restrictedMemberUserId}::uuid
                AND uc.response_id = ${lookupId}
              ORDER BY uc.created_at DESC
              LIMIT 1
            `
          : await db<GenerationRow[]>`
              SELECT
                uc.id,
                uc.request_id,
                uc.response_id,
                COALESCE(m.public_id, uc.model_id::text) AS model_public_id,
                uc.operation,
                ch.name AS channel_name,
                uc.input_tokens::text,
                uc.output_tokens::text,
                uc.cache_read_tokens::text,
                uc.reasoning_tokens::text,
                uc.media_units::text,
                uc.customer_cost_atoms::text,
                uc.customer_currency,
                uc.latency_ms,
                uc.ttft_ms,
                COALESCE(ps.snapshot, uc.pricing_snapshot) AS pricing_snapshot,
                to_char(uc.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
              FROM public.usage_charges uc
              LEFT JOIN public.models m ON m.id = uc.model_id
              LEFT JOIN public.channels ch ON ch.id = uc.channel_id
              LEFT JOIN public.pricing_snapshots ps ON ps.id = uc.pricing_snapshot_id
              WHERE uc.organization_id = ${apiKey.organizationId}::uuid
                AND uc.response_id = ${lookupId}
              ORDER BY uc.created_at DESC
              LIMIT 1
            `;

      const row = rows[0];
      if (!row) {
        throw new GatewayError(404, "not_found", "Generation not found");
      }
      const snapshot = snapshotStore.get();
      return c.json({
        data: {
          id: row.id,
          request_id: row.request_id,
          response_id: row.response_id,
          model: row.model_public_id,
          operation: row.operation,
          provider_name: row.channel_name,
          tokens_prompt: Number(row.input_tokens),
          tokens_completion: Number(row.output_tokens),
          cached_tokens: Number(row.cache_read_tokens),
          reasoning_tokens: Number(row.reasoning_tokens),
          media_units: Number(row.media_units),
          total_cost_atoms: row.customer_cost_atoms,
          total_cost: formatAtomsToDecimal(row.customer_cost_atoms, {
            currency: row.customer_currency,
            decimalsMap: snapshot.currencyDecimals,
            trimTrailingZeros: true,
          }),
          currency: row.customer_currency,
          latency_ms: row.latency_ms,
          ttft_ms: row.ttft_ms,
          pricing_snapshot: sanitizeCustomerPricingSnapshot(row.pricing_snapshot),
          created_at: row.created_at,
        },
      });
    } catch (error) {
      return formatErrorResponse("chat", error, requestId);
    }
  };

  app.get("/v1/generation", (c) => handleGeneration(c, c.req.query("id")));
  app.get("/v1/generations/:id", (c) => handleGeneration(c, c.req.param("id")));
}
