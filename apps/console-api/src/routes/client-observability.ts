import type { Dimension } from "@gateway/ai/values";
import {
  asyncTaskOperationSchema,
  asyncTaskStatusSchema,
  currencySchema,
  customerAsyncTaskResult,
  GatewayError,
  type InferenceLogAttemptContract,
  type PricingSpecContract,
} from "@gateway/contracts";
import {
  DEFAULT_CURRENCY_DECIMALS,
  type CurrencyDecimalsMap,
  type Rational,
} from "@gateway/kernel";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import { parseJsonField, parseQuery, requireUuid, TS_ISO_FMT } from "../http.ts";
import type { ActiveFxRow } from "../pricing-compiler.ts";
import { createSessionMiddleware } from "../security.ts";
import { buildMarketplaceDisplayRates, normalizeModelCapabilities } from "./client-billing.ts";
import { requireOrgMember } from "./client-orgs.ts";

const clientRequestLogsQuerySchema = z
  .object({
    api_key_id: z.uuid().optional(),
    model: z.string().trim().min(1).max(150).optional(),
    model_public_id: z.string().trim().min(1).max(150).optional(),
    operation: z.string().trim().min(1).max(64).optional(),
    status: z.coerce.number().int().min(100).max(599).optional(),
    http_status: z.coerce.number().int().min(100).max(599).optional(),
    error_code: z.string().trim().min(1).max(128).optional(),
    request_id: z.uuid().optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    before_started_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
    before_request_id: z.uuid().optional(),
  })
  .strict()
  .refine(
    (q) =>
      (q.before_started_at === undefined) === ((q.before_id ?? q.before_request_id) === undefined),
    {
      message: "before_started_at and before_id must be provided together",
    },
  );

const clientAsyncTasksQuerySchema = z
  .object({
    status: asyncTaskStatusSchema.optional(),
    operation: asyncTaskOperationSchema.optional(),
    model_public_id: z.string().trim().min(1).max(150).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    before_created_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_created_at === undefined) === (q.before_id === undefined), {
    message: "before_created_at and before_id must be provided together",
  });

type EndpointRouteRow = {
  route_id: string;
  channel_id: string;
  channel_name: string;
  provider_preset: string;
  routing_policy: Record<string, unknown> | string;
  operations: string[] | null;
  avg_latency_ms: string | null;
  avg_ttft_ms: string | null;
};

type RawPriceRow = {
  id: string;
  operation: string;
  currency: string;
  basis: "PROVIDER_USAGE" | "INPUT_CHARACTERS" | "REQUEST_COMPLETION";
  rates: Partial<Record<Dimension, Rational>> | string;
  pricing_spec: PricingSpecContract | string;
};

type RawClientRequestLogRow = {
  request_id: string;
  started_at: string;
  charge_id: string | null;
  organization_id: string;
  api_key_id: string | null;
  operation: string;
  model_public_id: string;
  http_status: number;
  duration_ms: number;
  ttft_ms: number | null;
  error_code: string | null;
  error_message: string | null;
  response_id: string | null;
  app_referer: string | null;
  app_title: string | null;
  tags: string[] | null;
  attempts: InferenceLogAttemptContract[] | string;
};

type RawClientAsyncTaskRow = {
  id: string;
  request_id: string;
  charge_id: string | null;
  organization_id: string;
  api_key_id: string | null;
  model_public_id: string;
  operation: "videos" | "batches";
  status: "QUEUED" | "PROCESSING" | "SUCCEEDED" | "FAILED" | "CANCELLED";
  user_cancelled: boolean;
  failure_category: string | null;
  refund_eligibility: string;
  refund_tx_id: string | null;
  result_json: Record<string, unknown> | string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

function sanitizeClientAttempts(raw: InferenceLogAttemptContract[] | string) {
  const attempts = parseJsonField<InferenceLogAttemptContract[]>(raw, []);
  return attempts.map((attempt, idx) => ({
    attempt: idx + 1,
    status: attempt.status,
    latency_ms: attempt.latency_ms,
    ttft_ms: attempt.ttft_ms ?? null,
    retry_kind: attempt.retry_kind ?? null,
    error_code: attempt.error_code ?? null,
  }));
}

function mapClientRequestLog(row: RawClientRequestLogRow) {
  return {
    request_id: row.request_id,
    started_at: row.started_at,
    charge_id: row.charge_id,
    organization_id: row.organization_id,
    api_key_id: row.api_key_id,
    operation: row.operation,
    model_public_id: row.model_public_id,
    http_status: row.http_status,
    duration_ms: row.duration_ms,
    ttft_ms: row.ttft_ms,
    error_code: row.error_code,
    error_message: row.error_message,
    response_id: row.response_id,
    app_referer: row.app_referer,
    app_title: row.app_title,
    tags: Array.isArray(row.tags) ? row.tags : [],
    attempts: sanitizeClientAttempts(row.attempts),
  };
}

function roundNullable(raw: string | null): number | null {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

export function registerClientObservabilityRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireClient = createSessionMiddleware(deps.db, deps.config, "client");

  app.get("/api/v1/models/:publicId{.+}/endpoints", async (c) => {
    const rawParam = c.req.param("publicId");
    let publicId: string;
    try {
      publicId = decodeURIComponent(rawParam).replace(/^\/+|\/+$/g, "");
    } catch {
      throw new GatewayError(400, "invalid_request", "Malformed model identifier");
    }
    if (!publicId) {
      throw new GatewayError(400, "invalid_request", "Model identifier is required");
    }

    const requestedCurrencyRaw = c.req.query("currency")?.trim().toUpperCase();
    const requestedCurrency =
      requestedCurrencyRaw && currencySchema.safeParse(requestedCurrencyRaw).success
        ? requestedCurrencyRaw
        : null;

    const [model] = await deps.db<
      {
        id: string;
        public_id: string;
        display_name: string;
        provider_family: string;
        capabilities: string[] | null;
        allowed_operations: string[] | null;
        context_window: number;
        max_output_tokens: number;
      }[]
    >`
      SELECT
        id, public_id, display_name, provider_family,
        capabilities, allowed_operations, context_window, max_output_tokens
      FROM public.models
      WHERE public_id = ${publicId} AND enabled = true
    `;
    if (!model) {
      throw new GatewayError(404, "model_not_found", `Model not found: ${publicId}`);
    }

    const windowStartIso = new Date(Date.now() - 24 * 3_600_000).toISOString();
    const [routeRows, priceRows, currencyRows, activeFxRows] = await Promise.all([
      deps.db<EndpointRouteRow[]>`
        SELECT
          mr.id AS route_id,
          ch.id AS channel_id,
          ch.name AS channel_name,
          ch.provider_preset,
          ch.routing_policy,
          mr.operations,
          m24.avg_latency_ms::text,
          m24.avg_ttft_ms::text
        FROM public.model_routes mr
        JOIN public.channels ch ON ch.id = mr.channel_id
        LEFT JOIN public.channel_runtime_overrides cro
          ON cro.channel_id = ch.id
          AND (cro.expires_at IS NULL OR cro.expires_at > now())
        LEFT JOIN LATERAL (
          SELECT
            avg(uc.latency_ms) AS avg_latency_ms,
            avg(uc.ttft_ms) FILTER (WHERE uc.ttft_ms IS NOT NULL) AS avg_ttft_ms
          FROM public.usage_charges uc
          WHERE uc.channel_id = ch.id
            AND uc.model_id = ${model.id}::uuid
            AND uc.created_at >= ${windowStartIso}::timestamptz
        ) m24 ON true
        WHERE mr.model_id = ${model.id}::uuid
          AND mr.enabled = true
          AND mr.weight > 0
          AND ch.enabled = true
          AND (cro.channel_id IS NULL OR cro.forced_status = 'NORMAL')
          AND coalesce(cro.weight_override, ch.weight) > 0
        ORDER BY
          coalesce(cro.priority_override, mr.priority) DESC,
          mr.weight DESC,
          mr.id ASC
      `,
      deps.db<RawPriceRow[]>`
        SELECT DISTINCT ON (operation, currency)
          id, operation, currency, basis, rates, pricing_spec
        FROM public.price_versions
        WHERE side = 'CUSTOMER'
          AND model_id = ${model.id}::uuid
          AND effective_from <= now()
          AND id NOT IN (
            SELECT rate_card_price_version_id
            FROM public.pricing_modifiers
            WHERE rate_card_price_version_id IS NOT NULL
            UNION
            SELECT price_version_id
            FROM public.org_pricing_overrides
            WHERE price_version_id IS NOT NULL
          )
        ORDER BY operation, currency, effective_from DESC, version DESC, id DESC
      `,
      deps.db<{ code: string; decimals: number }[]>`
        SELECT code, decimals FROM public.currencies ORDER BY code ASC
      `,
      deps.db<ActiveFxRow[]>`
        SELECT
          id, base_currency, quote_currency,
          rate_numerator::text, rate_denominator::text,
          to_char(effective_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS effective_from,
          to_char(effective_to AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS effective_to
        FROM public.fx_rate_versions
        WHERE cancelled_at IS NULL
          AND effective_from <= now()
          AND (effective_to IS NULL OR effective_to > now())
        ORDER BY effective_from DESC, id ASC
      `,
    ]);

    const decimalsMutable: Record<string, number> = { ...DEFAULT_CURRENCY_DECIMALS };
    for (const cur of currencyRows) decimalsMutable[cur.code] = Number(cur.decimals);
    const decimalsMap: CurrencyDecimalsMap = decimalsMutable;
    const displayCurrency =
      requestedCurrency && Object.hasOwn(decimalsMap, requestedCurrency)
        ? requestedCurrency
        : "USD";

    const parsedCards = priceRows.map((row) => ({
      operation: row.operation,
      currency: row.currency,
      basis: row.basis,
      rates: parseJsonField<Partial<Record<Dimension, Rational>>>(row.rates, {}),
      pricing_spec: parseJsonField<PricingSpecContract>(row.pricing_spec, {}),
    }));
    const publicPricing = buildMarketplaceDisplayRates(
      parsedCards,
      displayCurrency,
      activeFxRows,
      decimalsMap,
    );

    const modelAllowedOps = Array.isArray(model.allowed_operations) ? model.allowed_operations : [];
    const fallbackCaps = normalizeModelCapabilities(model.capabilities);

    const endpoints = routeRows.map((row) => {
      const policy = parseJsonField<Record<string, unknown>>(row.routing_policy, {});
      const zdr = policy.zdr === true;
      const dataCollection =
        policy.data_collection === "allow" || policy.data_collection === "deny"
          ? policy.data_collection
          : zdr
            ? "deny"
            : "allow";
      const region = typeof policy.region === "string" ? policy.region : null;
      const rawTags = Array.isArray(policy.tags)
        ? policy.tags.filter((t): t is string => typeof t === "string" && t.length > 0)
        : [];
      const routeOps =
        Array.isArray(row.operations) && row.operations.length > 0 ? row.operations : [];
      const operations =
        routeOps.length > 0
          ? routeOps
          : modelAllowedOps.length > 0
            ? modelAllowedOps
            : fallbackCaps;

      return {
        name: `${model.display_name} | ${row.channel_name}`,
        provider_name: row.channel_name,
        tag: rawTags[0] ?? row.provider_preset,
        operations,
        context_window: model.context_window,
        max_output_tokens: model.max_output_tokens,
        zdr,
        data_collection: dataCollection,
        region,
        latency_ms: roundNullable(row.avg_latency_ms),
        ttft_ms: roundNullable(row.avg_ttft_ms),
        pricing: publicPricing,
      };
    });

    return c.json({
      model_id: model.id,
      public_id: model.public_id,
      display_name: model.display_name,
      display_currency: displayCurrency,
      endpoints,
    });
  });

  app.get("/api/v1/orgs/:orgId/request-logs", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const actor = await requireOrgMember(deps.db, orgId, auth.user.id);
    const memberFilter = actor.role === "MEMBER" ? auth.user.id : null;
    const query = parseQuery(c, clientRequestLogsQuerySchema);
    if (query.from && query.to && Date.parse(query.from) > Date.parse(query.to)) {
      throw new GatewayError(400, "invalid_date_range", "from must not exceed to");
    }

    const modelFilter = query.model ?? query.model_public_id ?? null;
    const statusFilter = query.status ?? query.http_status ?? null;
    const beforeId = query.before_id ?? query.before_request_id ?? null;

    const rows = await deps.db<RawClientRequestLogRow[]>`
      SELECT
        request_id,
        to_char(started_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS started_at,
        charge_id,
        organization_id,
        api_key_id,
        operation,
        model_public_id,
        http_status,
        duration_ms,
        ttft_ms,
        error_code,
        error_message,
        response_id,
        app_referer,
        app_title,
        tags,
        attempts
      FROM public.inference_request_logs
      WHERE organization_id = ${orgId}::uuid
        AND (
          ${memberFilter}::uuid IS NULL
          OR api_key_id IN (
            SELECT id
            FROM public.api_keys
            WHERE organization_id = ${orgId}::uuid
              AND (member_user_id = ${memberFilter}::uuid OR created_by_user_id = ${memberFilter}::uuid)
          )
        )
        AND (${query.api_key_id ?? null}::uuid IS NULL OR api_key_id = ${query.api_key_id ?? null}::uuid)
        AND (${modelFilter}::text IS NULL OR model_public_id = ${modelFilter}::text)
        AND (${query.operation ?? null}::text IS NULL OR operation = ${query.operation ?? null}::text)
        AND (${statusFilter}::integer IS NULL OR http_status = ${statusFilter}::integer)
        AND (${query.error_code ?? null}::text IS NULL OR error_code = ${query.error_code ?? null}::text)
        AND (${query.request_id ?? null}::uuid IS NULL OR request_id = ${query.request_id ?? null}::uuid)
        AND (${query.from ?? null}::timestamptz IS NULL OR started_at >= ${query.from ?? null}::timestamptz)
        AND (${query.to ?? null}::timestamptz IS NULL OR started_at <= ${query.to ?? null}::timestamptz)
        AND (
          ${query.before_started_at ?? null}::timestamptz IS NULL
          OR (started_at, request_id) < (${query.before_started_at ?? null}::timestamptz, ${beforeId}::uuid)
        )
      ORDER BY started_at DESC, request_id DESC
      LIMIT ${query.limit + 1}
    `;

    const hasMore = rows.length > query.limit;
    const items = rows.slice(0, query.limit).map(mapClientRequestLog);
    const last = items.at(-1);
    return c.json({
      items,
      next_cursor:
        hasMore && last
          ? {
              before_started_at: last.started_at,
              before_id: last.request_id,
              before_request_id: last.request_id,
            }
          : null,
    });
  });

  app.get("/api/v1/orgs/:orgId/request-logs/:requestId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const requestId = requireUuid(c.req.param("requestId"), "requestId");
    const actor = await requireOrgMember(deps.db, orgId, auth.user.id);
    const memberFilter = actor.role === "MEMBER" ? auth.user.id : null;

    const [logRow] = await deps.db<RawClientRequestLogRow[]>`
      SELECT
        request_id,
        to_char(started_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS started_at,
        charge_id,
        organization_id,
        api_key_id,
        operation,
        model_public_id,
        http_status,
        duration_ms,
        ttft_ms,
        error_code,
        error_message,
        response_id,
        app_referer,
        app_title,
        tags,
        attempts
      FROM public.inference_request_logs
      WHERE organization_id = ${orgId}::uuid
        AND request_id = ${requestId}::uuid
        AND (
          ${memberFilter}::uuid IS NULL
          OR api_key_id IN (
            SELECT id
            FROM public.api_keys
            WHERE organization_id = ${orgId}::uuid
              AND (member_user_id = ${memberFilter}::uuid OR created_by_user_id = ${memberFilter}::uuid)
          )
        )
      ORDER BY started_at DESC
      LIMIT 1
    `;
    if (!logRow) {
      throw new GatewayError(404, "request_log_not_found", "Request log not found");
    }

    const [chargeRow] = await deps.db<
      {
        id: string;
        request_id: string;
        created_at: string;
        model_id: string;
        operation: string;
        status: string;
        input_tokens: string;
        output_tokens: string;
        cache_read_tokens: string;
        reasoning_tokens: string;
        media_units: string;
        customer_currency: string;
        customer_cost_atoms: string;
        refunded_atoms: string;
        latency_ms: number;
        ttft_ms: number | null;
        error_code: string | null;
      }[]
    >`
      SELECT
        id,
        request_id,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        model_id,
        operation,
        status,
        input_tokens::text,
        output_tokens::text,
        cache_read_tokens::text,
        reasoning_tokens::text,
        media_units::text,
        customer_currency,
        customer_cost_atoms::text,
        refunded_atoms::text,
        latency_ms,
        ttft_ms,
        error_code
      FROM public.usage_charges
      WHERE organization_id = ${orgId}::uuid
        AND ((${logRow.charge_id}::uuid IS NOT NULL AND id = ${logRow.charge_id}::uuid) OR request_id = ${requestId}::uuid)
      ORDER BY created_at DESC
      LIMIT 1
    `;

    return c.json({
      request_log: mapClientRequestLog(logRow),
      charge: chargeRow ?? null,
    });
  });

  app.get("/api/v1/orgs/:orgId/async-tasks", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const actor = await requireOrgMember(deps.db, orgId, auth.user.id);
    const memberFilter = actor.role === "MEMBER" ? auth.user.id : null;
    const query = parseQuery(c, clientAsyncTasksQuerySchema);

    const rows = await deps.db<RawClientAsyncTaskRow[]>`
      SELECT
        id,
        request_id,
        charge_id,
        organization_id,
        api_key_id,
        model_public_id,
        operation,
        status,
        user_cancelled,
        failure_category,
        refund_eligibility,
        refund_tx_id,
        result_json,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at,
        to_char(completed_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS completed_at
      FROM public.async_tasks
      WHERE organization_id = ${orgId}::uuid
        AND (
          ${memberFilter}::uuid IS NULL
          OR api_key_id IN (
            SELECT id
            FROM public.api_keys
            WHERE organization_id = ${orgId}::uuid
              AND (member_user_id = ${memberFilter}::uuid OR created_by_user_id = ${memberFilter}::uuid)
          )
        )
        AND (${query.status ?? null}::text IS NULL OR status = ${query.status ?? null}::text)
        AND (${query.operation ?? null}::text IS NULL OR operation = ${query.operation ?? null}::text)
        AND (${query.model_public_id ?? null}::text IS NULL OR model_public_id = ${query.model_public_id ?? null}::text)
        AND (
          ${query.before_created_at ?? null}::timestamptz IS NULL
          OR (created_at, id) < (${query.before_created_at ?? null}::timestamptz, ${query.before_id ?? null}::uuid)
        )
      ORDER BY created_at DESC, id DESC
      LIMIT ${query.limit + 1}
    `;

    const hasMore = rows.length > query.limit;
    const sliced = rows.slice(0, query.limit);
    const items = sliced.map((row) => ({
      id: `task_${row.id}`,
      request_id: row.request_id,
      charge_id: row.charge_id,
      organization_id: row.organization_id,
      api_key_id: row.api_key_id,
      model_public_id: row.model_public_id,
      operation: row.operation,
      status: row.status,
      user_cancelled: row.user_cancelled,
      failure_category: row.failure_category,
      refund_eligibility: row.refund_eligibility,
      refund_tx_id: row.refund_tx_id,
      result_json: customerAsyncTaskResult(
        row.status,
        row.result_json === null || row.result_json === undefined
          ? null
          : parseJsonField<Record<string, unknown> | null>(row.result_json, null),
      ),
      created_at: row.created_at,
      updated_at: row.updated_at,
      completed_at: row.completed_at,
    }));
    const lastRaw = sliced.at(-1);
    return c.json({
      items,
      next_cursor:
        hasMore && lastRaw
          ? { before_created_at: lastRaw.created_at, before_id: lastRaw.id }
          : null,
    });
  });
}
