import { DEFAULT_MAX_BODY_BYTES } from "./config.ts";
import { Hono, type Handler, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { GatewayError } from "@gateway/contracts";
import { DomainError, type Pricing, type PricingSpec } from "@gateway/kernel";
import { type Operation, ModelError } from "@gateway/ai/values";
import {
  createInferenceRequestLogReader,
  createPluginReleaseRepository,
  getApiKeySpend,
  resetApiKeySpendWithEpoch,
  type AdapterOverrides,
  type PluginPipelineStep,
  type PriceBasis,
  type PriceSide,
  type RouteRetryPolicy,
  type RoutingStrategy,
  type SpendLimitWindow,
} from "@gateway/ledger";
import { resolvePinnedProviderPlugin } from "@gateway/plugin-engine";
import { parseClientJson, resolveModelListProbe } from "@gateway/ai";
import {
  createKey,
  encrypt,
  validateAuthCredentials,
  validateBaseUrl,
  validateCidr,
  verifier,
} from "@gateway/runtime";
import { currentSnapshot } from "./inference/auth.ts";
import { assertCompatibleProviderOverrides } from "./inference/provider-binding.ts";
import { routableModelEndpoints } from "./model-endpoints.ts";
import { authenticateInternal, type InternalRole } from "./internal-auth.ts";
import { registerInternalSupplierAccountingRoutes } from "./internal-supplier-accounting-routes.ts";
import { registerInternalFinanceReceiptRoutes } from "./internal-finance-receipt-routes.ts";
import { registerInternalFinanceRoutes } from "./internal-finance-routes.ts";
import { registerInternalReservationPolicy } from "./internal-reservation-policy.ts";
import { registerInternalEnterpriseRoutes } from "./internal-enterprise-routes.ts";
import { registerInternalHealthRoutes } from "./internal-health-routes.ts";
import { registerInternalPluginRoutes } from "./internal-plugin-routes.ts";
import { registerInternalModelOnboarding } from "./internal-model-onboarding.ts";
import {
  validateModelRouteExpansion,
  upsertValidatedRoute,
} from "./internal-model-route-expansion.ts";
import { registerInternalRouteReleases } from "./internal-route-releases.ts";
import { registerInternalPricingRoutes } from "./internal-pricing-routes.ts";
import { type AdminEnv, type AdminContext, parseBody, parseUuid } from "./internal-request.ts";
import {
  upsertBillingAccountSchema,
  consoleOrganizationAdmissionSchema,
  upsertApiKeySchema,
  resetApiKeySpendSchema,
  upsertAccountSchema,
  upsertChannelSchema,
  upsertModelSchema,
  createPriceSchema,
  upsertPricingOverrideSchema,
  upsertRouteSchema,
} from "./internal-catalog-schemas.ts";
import { billingAccountFilter } from "./internal-finance-schemas.ts";

import type { InternalApiDeps, InternalJsonRouteOptions } from "./internal-route-types.ts";

const requestLogQuery = z
  .strictObject({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    request_id: z.uuid().optional(),
    billing_account_id: z.uuid().optional(),
    enterprise_member_id: z.uuid().optional(),
    model: z.string().trim().min(1).max(150).optional(),
    channel: z.string().trim().min(1).max(120).optional(),
    channel_id: z.uuid().optional(),
    failure_kind: z.string().trim().min(1).max(64).optional(),
    failed_channel_id: z.uuid().optional(),
    tag: z.string().trim().min(1).max(64).optional(),
    outcome: z.enum(["success", "failed"]).optional(),
    before_started_at: z.iso.datetime({ offset: true }).optional(),
    before_request_id: z.uuid().optional(),
  })
  .refine((value) => Boolean(value.before_started_at) === Boolean(value.before_request_id), {
    message: "Both request-log cursor fields are required",
  })
  .refine((value) => !value.enterprise_member_id || Boolean(value.billing_account_id), {
    message: "Enterprise request-log queries require a billing account",
  });

export function createInternalApi(deps: InternalApiDeps) {
  const app = new Hono<AdminEnv>();
  const pluginReleases = createPluginReleaseRepository(deps.db);
  const requestBodies = new Map<string, { schema: z.ZodType; required: boolean }>();
  const routeRoles = new Map<string, InternalRole>();

  const limitBody = (maxSize: number) =>
    bodyLimit({
      maxSize,
      onError: (c) =>
        c.json(
          { error: { code: "body_too_large", message: "Payload exceeds the configured limit" } },
          413,
        ),
    });
  const checkBodySize = limitBody(deps.config.maxBodyBytes);

  function authorize(
    method: string,
    path: string,
    role: InternalRole,
    audit = method !== "GET",
  ): MiddlewareHandler<AdminEnv> {
    const action = `${method} ${path}`;
    routeRoles.set(action, role);
    return async (c, next) => {
      const principal = authenticateInternal(
        c.req.header("authorization"),
        deps.config.internalCredentials,
      );
      if (!principal)
        return c.json(
          { error: { code: "unauthorized", message: "Invalid internal credential" } },
          401,
        );
      if (!principal.roles.includes(role))
        return c.json({ error: { code: "forbidden", message: "Insufficient internal role" } }, 403);
      c.set("principal", principal);
      if (!audit) return next();
      const requestId = crypto.randomUUID();
      const target = path.replace(/:([A-Za-z0-9]+)/g, (parameter, name: string) => {
        const value = c.req.param(name);
        return value && /^[A-Za-z0-9_.-]{1,120}$/.test(value) ? value : parameter;
      });
      try {
        await deps.db`WITH started AS (
          INSERT INTO public.admin_audit_events (request_id, phase, actor, action, target)
          VALUES (${requestId}, 'STARTED', ${principal.id}, ${action}, ${target})
        ) INSERT INTO public.admin_audit_pending (request_id) VALUES (${requestId})`;
      } catch {
        deps.onAuditFailure();
        return c.json(
          { error: { code: "audit_unavailable", message: "Administrative audit is unavailable" } },
          503,
        );
      }
      c.header("x-admin-request-id", requestId);
      await next();
      try {
        await deps.db`WITH completed AS (
          INSERT INTO public.admin_audit_events (request_id, phase, actor, action, target, status)
          VALUES (${requestId}, 'COMPLETED', ${principal.id}, ${action}, ${target}, ${c.res.status})
        ) DELETE FROM public.admin_audit_pending WHERE request_id = ${requestId}`;
      } catch {
        deps.onAuditFailure();
        console.error(
          JSON.stringify({
            service: "gateway",
            event: "admin_audit_completion_failed",
            request_id: requestId,
          }),
        );
      }
    };
  }

  function route(
    method: "GET" | "POST",
    path: string,
    role: InternalRole,
    handle: Handler<AdminEnv>,
  ): void {
    app.on(method, path, authorize(method, path, role), handle);
  }

  function jsonRoute<T>(
    method: "POST" | "PUT",
    path: string,
    role: InternalRole,
    schema: z.ZodType<T>,
    handle: (c: AdminContext, body: T) => ReturnType<Handler<AdminEnv>>,
    { audit, maxBodyBytes, restoreExact }: InternalJsonRouteOptions<T> = {},
  ): void {
    requestBodies.set(`${method} ${path}`, { schema, required: true });
    const checkSize = maxBodyBytes === undefined ? checkBodySize : limitBody(maxBodyBytes);
    app.on(method, path, authorize(method, path, role, audit), checkSize, async (c) => {
      const raw = restoreExact ? parseClientJson(await c.req.text(), true) : await c.req.json();
      const body = parseBody(schema, raw);
      restoreExact?.(body, raw);
      return handle(c, body);
    });
  }

  const onConfigUpdated = async (epoch: number) => {
    deps.cluster.publishConfigEpoch(epoch);
    await deps.snapshot.refreshTo(epoch).catch(() => {
      console.error(
        JSON.stringify({ service: "gateway", event: "snapshot_refresh_after_write_failed", epoch }),
      );
    });
  };

  function extractPgErrno(err: unknown): string | null {
    let cur: unknown = err;
    for (let depth = 0; depth < 6 && cur && typeof cur === "object"; depth++) {
      if ("errno" in cur && typeof cur.errno === "string" && /^[0-9A-Z]{5}$/.test(cur.errno)) {
        return cur.errno;
      }
      if ("code" in cur && typeof cur.code === "string" && /^[0-9A-Z]{5}$/.test(cur.code)) {
        return cur.code;
      }
      cur = "cause" in cur ? cur.cause : null;
    }
    return null;
  }

  app.onError((err, c) => {
    const pgErrno = extractPgErrno(err);
    if (pgErrno) {
      if (pgErrno === "23505") {
        return c.json(
          { error: { code: "conflict", message: "A conflicting record already exists" } },
          409,
        );
      }
      if (pgErrno === "23503") {
        return c.json(
          { error: { code: "reference_error", message: "Referenced entity does not exist" } },
          400,
        );
      }
      if (pgErrno.startsWith("08") || ["40P01", "40001", "55P03", "57014"].includes(pgErrno)) {
        return c.json(
          {
            error: {
              code: "ledger_unavailable",
              message: "The ledger operation could not complete",
            },
          },
          503,
        );
      }
      return c.json(
        { error: { code: "ledger_error", message: "The ledger operation failed" } },
        500,
      );
    }
    if (
      err instanceof DomainError &&
      ["not_found", "wallet_not_found", "credit_receipt_not_found"].includes(err.code)
    ) {
      return c.json({ error: { code: err.code, message: err.message } }, 404);
    }
    if (
      err instanceof DomainError &&
      [
        "plugin_revision_conflict",
        "plugin_release_conflict",
        "channel_verification_required",
        "route_release_conflict",
        "model_onboarding_conflict",
        "model_already_exists",
        "catalog_revision_changed",
        "stale_revision",
        "console_billing_account_binding_conflict",
        "billing_unit_conflict",
        "api_key_scope_conflict",
        "price_version_conflict",
        "fx_rate_unchanged",
        "fx_rate_version_conflict",
        "reconcile_required_conflict",
        "insufficient_balance",
        "wallet_frozen",
        "account_disabled",
        "wallet_balance_limit_exceeded",
        "credit_limit_exceeded",
        "credit_policy_version_conflict",
        "supplier_insufficient_balance",
        "adjustment_conflict",
        "refund_external_ref_conflict",
        "credit_external_ref_conflict",
        "points_manual_credit_unsupported",
        "point_purchase_already_credited",
        "point_purchase_credit_blocked",
        "active_wallet_leases",
        "enterprise_bonus_allocated",
        "allocation_insufficient_funds",
        "enterprise_charge_limit",
        "idempotency_conflict",
        "member_not_active",
      ].includes(err.code)
    ) {
      return c.json({ error: { code: err.code, message: err.message } }, 409);
    }
    if (
      err instanceof DomainError &&
      ["tariff_unavailable", "ambiguous_pricing", "invalid_tariff", "billing_ceiling"].includes(
        err.code,
      )
    ) {
      return c.json({ error: { code: err.code, message: err.message } }, 422);
    }
    const status = err instanceof ModelError ? err.status : 400;
    const code =
      err instanceof ModelError ||
      (err instanceof DomainError &&
        [
          "invalid_plugin_binding",
          "invalid_route_release",
          "invalid_route_operations",
          "invalid_model_onboarding",
          "invalid_model_context",
          "invalid_channel_secret",
          "invalid_price",
          "validation_error",
          "invalid_amount",
          "invalid_billing_unit",
          "invalid_lot_adjustment",
          "invalid_expiry",
          "invalid_price_override",
          "invalid_pricing_modifier",
          "invalid_fx_rate",
        ].includes(err.code))
        ? err.code
        : "internal_api_error";
    return c.json({ error: { code, message: err.message } }, status as 400);
  });

  const requestLogs = createInferenceRequestLogReader(deps.db);
  route("GET", "/internal/v1/request-logs", "auditor", async (c) =>
    c.json(await requestLogs.list(parseBody(requestLogQuery, c.req.query()))),
  );

  jsonRoute(
    "POST",
    "/internal/v1/request-logs/search",
    "auditor",
    z.strictObject({
      query: requestLogQuery,
      user: z.strictObject({
        user_id: z.uuid(),
        personal_keys: z.array(
          z.strictObject({ billing_account_id: z.uuid(), api_key_id: z.uuid() }),
        ),
      }),
    }),
    async (c, { query, user }) => c.json(await requestLogs.list(query, user)),
    { audit: false, maxBodyBytes: Math.max(deps.config.maxBodyBytes, DEFAULT_MAX_BODY_BYTES) },
  );

  registerInternalHealthRoutes({ deps, route, jsonRoute, onConfigUpdated });

  jsonRoute(
    "PUT",
    "/internal/v1/billing-accounts",
    "catalog",
    upsertBillingAccountSchema,
    async (c, body) => {
      if (body.customer_group_id !== undefined && !c.get("principal").roles.includes("finance")) {
        throw new GatewayError(403, "forbidden", "Setting customer_group_id requires finance role");
      }
      const rec = await deps.catalog.upsertBillingAccount({
        ...(body.id ? { id: body.id } : {}),
        ...(body.external_ref !== undefined ? { external_ref: body.external_ref } : {}),
        ...(body.customer_group_id !== undefined
          ? { customer_group_id: body.customer_group_id }
          : {}),
        ...(body.routing_preferences !== undefined
          ? { routing_preferences: body.routing_preferences }
          : {}),
        name: body.name,
        currency: body.currency,
        rpm: body.rpm,
        tpm: body.tpm,
        concurrency: body.concurrency,
        enabled: body.enabled,
        ...(body.source_revision !== undefined ? { source_revision: body.source_revision } : {}),
      });
      await onConfigUpdated(rec.config_epoch);
      return c.json(rec);
    },
  );

  jsonRoute(
    "PUT",
    "/internal/v1/console/organizations/:organizationId/admission",
    "security",
    consoleOrganizationAdmissionSchema,
    async (c, body) => {
      const id = parseUuid(c.req.param("organizationId"), "organizationId");
      return c.json(
        await deps.catalog.setConsoleOrganizationAdmission(
          id,
          body.suspended,
          body.source_revision,
        ),
      );
    },
  );

  jsonRoute("PUT", "/internal/v1/api-keys", "security", upsertApiKeySchema, async (c, body) => {
    const validatedCidrs = body.allowed_cidrs.map((cidr) => validateCidr(cidr));
    const rawKey = body.raw_key ?? createKey();
    const rec = await deps.catalog.upsertApiKey({
      ...(body.id ? { id: body.id } : {}),
      billing_account_id: body.billing_account_id,
      ...(body.rotated_from_key_id ? { rotated_from_key_id: body.rotated_from_key_id } : {}),
      ...(body.enterprise_member_id ? { enterprise_member_id: body.enterprise_member_id } : {}),
      name: body.name,
      verifier: verifier(rawKey, deps.config.keyPepper),
      prefix: rawKey.slice(0, 12),
      role: body.role,
      allowed_cidrs: validatedCidrs,
      models: body.models,
      operations: body.operations,
      ...(body.rpm !== undefined ? { rpm: body.rpm } : {}),
      ...(body.tpm !== undefined ? { tpm: body.tpm } : {}),
      ...(body.tags !== undefined ? { tags: body.tags } : {}),
      enabled: body.enabled,
      expires_at: body.expires_at ?? null,
      spend_limit_atoms: body.spend_limit_atoms ?? null,
      spend_limit_window: body.spend_limit_window as SpendLimitWindow,
      ...(body.source_revision !== undefined ? { source_revision: body.source_revision } : {}),
    });
    deps.ledger.invalidateApiKey(rec.id, rec.billing_account_id);
    await onConfigUpdated(rec.config_epoch);
    const { created, verifier: _verifier, ...publicRec } = rec;
    return c.json(created ? { ...publicRec, key: rawKey } : publicRec);
  });

  route("GET", "/internal/v1/api-keys/:keyId/spend", "auditor", async (c) => {
    const keyId = parseUuid(c.req.param("keyId"), "keyId");
    const spend = await getApiKeySpend(deps.db, keyId);
    if (!spend) return c.json({ error: { code: "not_found", message: "API key not found" } }, 404);
    return c.json(spend);
  });

  jsonRoute(
    "POST",
    "/internal/v1/api-keys/:keyId/reset-spend",
    "security",
    resetApiKeySpendSchema,
    async (c) => {
      const keyId = parseUuid(c.req.param("keyId"), "keyId");
      const result = await resetApiKeySpendWithEpoch(deps.db, keyId);
      if (!result) {
        return c.json({ error: { code: "not_found", message: "API key not found" } }, 404);
      }
      deps.ledger.invalidateApiKey(keyId, result.spend.billing_account_id);
      await onConfigUpdated(result.config_epoch);
      return c.json(result.spend);
    },
  );

  route("GET", "/internal/v1/catalog/inventory", "auditor", async (c) => {
    if (c.req.query("stamp_only") === "true") {
      const epoch = await deps.catalog.getEpochStamp();
      return c.json({ stamp: epoch.lineageToken + ":" + epoch.version });
    }
    return c.json(await deps.catalog.readInventory(c.req.query("known_stamp")));
  });

  route("GET", "/internal/v1/upstream-accounts", "auditor", async (c) => {
    const items = await deps.catalog.listUpstreamAccounts();
    return c.json({ items });
  });

  jsonRoute(
    "PUT",
    "/internal/v1/upstream-accounts",
    "catalog",
    upsertAccountSchema,
    async (c, body) => {
      const rec = await deps.catalog.upsertUpstreamAccount({
        ...(body.id ? { id: body.id } : {}),
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.state !== undefined ? { state: body.state } : {}),
        ...(body.expected_state !== undefined ? { expected_state: body.expected_state } : {}),
        ...(body.source_revision !== undefined ? { source_revision: body.source_revision } : {}),
      });
      await onConfigUpdated(rec.config_epoch);
      return c.json(rec);
    },
  );

  route("GET", "/internal/v1/channels", "auditor", async (c) => {
    const items = await deps.catalog.listChannels();
    return c.json({ items });
  });

  jsonRoute("PUT", "/internal/v1/channels", "catalog", upsertChannelSchema, async (c, body) => {
    const id = body.id ?? crypto.randomUUID();
    validateBaseUrl(
      body.base_url,
      deps.config.allowPrivateUpstreams,
      deps.config.privateUpstreamCidrs,
    );
    let snap = deps.snapshot.isLoaded() ? deps.snapshot.get() : null;
    const existingAdapterId = body.id
      ? await deps.catalog.getChannelAdapterVersionId(id)
      : undefined;
    const adapterVersionId = body.adapter_version_id ?? existingAdapterId;
    if (!adapterVersionId)
      throw new GatewayError(400, "provider_binding_required", "Choose an adapter version");
    let resolved = resolvePinnedProviderPlugin(adapterVersionId, snap);
    if (!resolved && deps.snapshot.load) {
      snap = await deps.snapshot.load();
      resolved = resolvePinnedProviderPlugin(adapterVersionId, snap);
    }
    if (!resolved) {
      throw new GatewayError(
        400,
        "unknown_provider",
        "Adapter version is not published and enabled",
      );
    }
    const adapterConfig = body.adapter_config as AdapterOverrides;
    assertCompatibleProviderOverrides(resolved, adapterConfig);
    const probeAuth = resolveModelListProbe(resolved, adapterConfig)?.auth;
    let secretCiphertext: string | undefined;
    let credentialForProbe: string | undefined;
    if (body.api_key !== undefined) {
      validateAuthCredentials(resolved.config.auth, body.api_key);
      credentialForProbe = body.api_key;
      secretCiphertext = encrypt(body.api_key, deps.config.encryptionKey, id);
    } else if (!body.id) {
      validateAuthCredentials(resolved.config.auth, "");
      credentialForProbe = "";
      secretCiphertext = encrypt("", deps.config.encryptionKey, id);
    } else if (existingAdapterId === undefined && resolved.config.auth.scheme === "none") {
      credentialForProbe = "";
      secretCiphertext = encrypt("", deps.config.encryptionKey, id);
    } else if (probeAuth) {
      if (deps.catalog.getEpochStamp && deps.snapshot.refreshTo) {
        const stamp = await deps.catalog.getEpochStamp();
        await deps.snapshot.refreshTo(stamp.version);
        snap = deps.snapshot.get();
      }
      const existingChannel = snap?.channels.get(id);
      if (existingChannel) {
        credentialForProbe = deps.snapshot.decryptChannelSecret(existingChannel);
      }
    }
    if (probeAuth && credentialForProbe !== undefined) {
      validateAuthCredentials(probeAuth, credentialForProbe);
    }
    const rec = await deps.catalog.upsertChannel({
      id,
      account_id: body.account_id,
      name: body.name,
      adapter_version_id: resolved.plugin_id,
      base_url: body.base_url,
      ...(secretCiphertext !== undefined ? { secret_ciphertext: secretCiphertext } : {}),
      rpm: body.rpm,
      concurrency: body.concurrency,
      ...(body.state !== undefined ? { state: body.state } : {}),
      routing_policy: body.routing_policy,
      adapter_config: adapterConfig,
      ...(body.source_revision !== undefined ? { source_revision: body.source_revision } : {}),
      ...(body.expected_connection_revision !== undefined
        ? { expected_connection_revision: body.expected_connection_revision }
        : {}),
    });
    await onConfigUpdated(rec.config_epoch);
    return c.json({ ...rec, secret_ciphertext: undefined });
  });

  jsonRoute("PUT", "/internal/v1/models", "catalog", upsertModelSchema, async (c, body) => {
    const rec = await deps.catalog.upsertModel(
      {
        name: body.name,
        ...(body.creation_id ? { creation_id: body.creation_id } : {}),
        operations: body.operations as Operation[],
        routing_strategy: body.routing_strategy as RoutingStrategy,
        ...(body.adaptive_routing !== undefined ? { adaptive_routing: body.adaptive_routing } : {}),
        max_output_tokens: body.max_output_tokens,
        ...(body.context_length !== undefined ? { context_length: body.context_length } : {}),
        enabled: body.enabled,
        ...(body.source_revision !== undefined ? { source_revision: body.source_revision } : {}),
        ...(body.expected_source_revision !== undefined
          ? { expected_source_revision: body.expected_source_revision }
          : {}),
      },
      await validateModelRouteExpansion(deps),
    );
    await onConfigUpdated(rec.config_epoch);
    return c.json(rec);
  });

  route("GET", "/internal/v1/models/:name/endpoints", "auditor", (c) => {
    const snap = currentSnapshot(deps.snapshot);
    const name = c.req.param("name");
    const model = name ? snap.models.get(name) : undefined;
    const routes = model ? routableModelEndpoints(snap, deps.snapshot, model) : [];
    const health = new Map(deps.router.snapshot().map((item) => [item.channel_id, item]));
    return c.json({
      endpoints: routes.map(({ route, channel, billingPrice }) => {
        const policy = channel.routing_policy;
        const status = health.get(channel.id);
        return {
          id: route.id,
          channel_id: channel.id,
          channel_name: channel.name,
          adapter_version_id: channel.adapter_version_id,
          adapter_name: snap.plugins.get(channel.adapter_version_id)?.name ?? null,
          upstream_model: route.upstream_model,
          operations: route.operations,
          priority: route.priority,
          weight: route.weight,
          zdr: policy.zdr === true,
          data_collection:
            typeof policy.data_collection === "string" ? policy.data_collection : "allow",
          quantization: typeof policy.quantization === "string" ? policy.quantization : null,
          tags: Array.isArray(policy.tags) ? policy.tags : [],
          status: status?.state ?? "CLOSED",
          ewma_latency_ms: status?.ewma_latency_ms ?? null,
          ewma_tokens_per_sec: status?.ewma_tokens_per_sec ?? null,
          latency_p50_ms: status?.latency_p50_ms ?? null,
          latency_p95_ms: status?.latency_p95_ms ?? null,
          tps_p50: status?.tps_p50 ?? null,
          tps_p90: status?.tps_p90 ?? null,
          pricing: { currency: billingPrice.currency, rates: billingPrice.rates },
        };
      }),
    });
  });

  route("GET", "/internal/v1/prices/:priceId", "auditor", async (c) => {
    const priceId = parseUuid(c.req.param("priceId"), "priceId");
    const rec = await deps.catalog.getPriceVersion(priceId);
    if (!rec) {
      return c.json({ error: { code: "not_found", message: "Price version not found" } }, 404);
    }
    return c.json(rec);
  });

  jsonRoute("POST", "/internal/v1/prices", "finance", createPriceSchema, async (c, body) => {
    const rec = await deps.catalog.createPriceVersion({
      ...(body.id ? { id: body.id } : {}),
      side: body.side as PriceSide,
      currency: body.currency,
      basis: body.basis as PriceBasis,
      rates: body.rates as Pricing["rates"],
      ceilings: body.ceilings,
      ...(body.pricing_spec !== undefined
        ? { pricing_spec: body.pricing_spec as PricingSpec }
        : {}),
    });
    if (!rec.replayed) await onConfigUpdated(rec.config_epoch);
    return c.json(rec, rec.replayed ? 200 : 201);
  });

  jsonRoute(
    "PUT",
    "/internal/v1/pricing-overrides",
    "finance",
    upsertPricingOverrideSchema,
    async (c, body) => {
      const rec = await deps.catalog.upsertPricingOverride({
        ...(body.id ? { id: body.id } : {}),
        billing_account_id: body.billing_account_id,
        model_name: body.model_name,
        operation: body.operation,
        override_kind: body.override_kind,
        billing_price_id: body.billing_price_id ?? null,
        multiplier_numerator: body.multiplier_numerator ?? null,
        multiplier_denominator: body.multiplier_denominator ?? null,
        enabled: body.enabled,
        ...(body.source_revision !== undefined ? { source_revision: body.source_revision } : {}),
      });
      await onConfigUpdated(rec.config_epoch);
      return c.json(rec);
    },
  );

  route("GET", "/internal/v1/pricing-overrides", "auditor", async (c) => {
    const billingAccountId = billingAccountFilter(c);
    const items = await deps.catalog.listPricingOverrides(billingAccountId);
    return c.json({ items });
  });

  jsonRoute("PUT", "/internal/v1/routes", "catalog", upsertRouteSchema, async (c, body) => {
    const rec = await upsertValidatedRoute(deps, {
      ...(body.id ? { id: body.id } : {}),
      model_name: body.model_name,
      channel_id: body.channel_id,
      upstream_model: body.upstream_model,
      operation_allowlist: body.operation_allowlist,
      priority: body.priority,
      weight: body.weight,
      billing_price_id: body.billing_price_id,
      cost_version_id: body.cost_version_id,
      request_policy: body.request_policy,
      adapter_overrides: body.adapter_overrides as AdapterOverrides,
      ...(body.plugin_pipeline
        ? { plugin_pipeline: body.plugin_pipeline as PluginPipelineStep[] }
        : {}),
      retry_policy: body.retry_policy as RouteRetryPolicy,
      enabled: body.enabled,
      ...(body.expected_source_revision !== undefined
        ? { expected_source_revision: body.expected_source_revision }
        : {}),
      ...(body.source_revision !== undefined ? { source_revision: body.source_revision } : {}),
    });
    await onConfigUpdated(rec.config_epoch);
    return c.json(rec);
  });

  registerInternalPluginRoutes({
    jsonRoute,
    deps,
    onConfigUpdated,
    route,
    pluginReleases,
    requestBodies,
    app,
    authorize,
    checkBodySize,
  });

  registerInternalRouteReleases(deps, route, jsonRoute, onConfigUpdated);
  registerInternalModelOnboarding(deps, route, jsonRoute, onConfigUpdated);
  registerInternalPricingRoutes({ jsonRoute, route, deps, onConfigUpdated });

  registerInternalFinanceReceiptRoutes({ jsonRoute, deps });
  registerInternalSupplierAccountingRoutes({ deps, route, jsonRoute });
  registerInternalFinanceRoutes({ jsonRoute, deps, route, onConfigUpdated });
  registerInternalReservationPolicy(deps, route, jsonRoute, onConfigUpdated);
  registerInternalEnterpriseRoutes({ jsonRoute, route, ledger: deps.ledger });

  return { app, requestBodies, routeRoles };
}
