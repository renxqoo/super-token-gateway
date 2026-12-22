import { parseGeminiActionPath, parseGeminiCountTokensModel } from "@gateway/ai";
import type { Operation } from "@gateway/ai/values";
import {
  createMemoryQuotaGuard,
  createRedisQuotaGuard,
  createSettlementBatcher,
  type QuotaGuard,
} from "@gateway/billing";
import { GatewayError, geminiModelRoutePrefixes, publicInferencePaths } from "@gateway/contracts";
import { checkDbReadiness, getPartitionRunwayMonths } from "@gateway/db";
import { createModerationWebhookClient, createPiiGuard } from "@gateway/providers";
import { createTransport, Lifecycle, VertexTokens } from "@gateway/runtime";
import type { SQL } from "bun";
import { Hono } from "hono";
import { authenticateRequest, createApiKeyCache } from "./auth.ts";
import type { GatewayConfig } from "./config.ts";
import type { GatewayDeps } from "./inference/types.ts";
import { createGatewayMetrics } from "./metrics.ts";
import { formatErrorResponse, proxyCountTokensRequest, proxyInferenceRequest } from "./proxy.ts";
import { GatewayRouter } from "./routing.ts";
import { createSnapshotStore } from "./snapshot.ts";

export type CreateGatewayAppOptions = {
  readonly db: SQL;
  readonly config: GatewayConfig;
  readonly quotaGuard?: QuotaGuard | undefined;
  readonly router?: GatewayRouter | undefined;
  readonly nowMs?: (() => number) | undefined;
};

export type GatewayInstance = {
  readonly app: Hono;
  readonly deps: GatewayDeps;
  start(): Promise<void>;
  close(): Promise<void>;
};

export function createGatewayApp(options: CreateGatewayAppOptions): GatewayInstance {
  const { db, config } = options;
  const ownsQuotaGuard = !options.quotaGuard;
  const quotaGuard =
    options.quotaGuard ??
    (config.redisUrl
      ? createRedisQuotaGuard(config.redisUrl, {
          keyPrefix: config.redisKeyPrefix,
          defaultHoldTtlMs: config.holdTtlMs,
          defaultGwId: config.instanceId,
        })
      : createMemoryQuotaGuard({
          defaultHoldTtlMs: config.holdTtlMs,
          defaultGwId: config.instanceId,
        }));

  const settlementBatcher = createSettlementBatcher(db, quotaGuard, {
    lanes: config.settlementLanes,
    lowLoadFlushMs: config.adaptiveLowFlushMs,
    highLoadFlushMs: config.adaptiveHighFlushMs,
    maxBatchSize: config.batchMaxSize,
  });

  const nowMs = options.nowMs ?? (() => Date.now());
  const router = options.router ?? new GatewayRouter({ now: nowMs });
  const apiKeyCache = createApiKeyCache(db, config.apiKeyCacheTtlMs);
  const snapshotStore = createSnapshotStore({
    db,
    keyring: config.encryptionKeyring,
    quotaGuard,
    redisUrl: config.redisUrl,
    redisKeyPrefix: config.redisKeyPrefix,
    refreshIntervalMs: config.snapshotRefreshMs,
    onReload: (snapshot) => {
      router.syncSnapshotCooldowns(snapshot);
      apiKeyCache.clear();
    },
  });
  const metrics = createGatewayMetrics();
  const transport = createTransport(1024);
  const vertexTokens = new VertexTokens();
  const lifecycle = new Lifecycle(config.maxInFlight);
  const piiGuard = createPiiGuard({ mode: config.piiGuardMode });
  const moderationWebhook = config.moderationWebhookUrl
    ? createModerationWebhookClient({
        url: config.moderationWebhookUrl,
        timeoutMs: config.moderationWebhookTimeoutMs,
        failurePolicy: config.moderationFailurePolicy,
        allowPrivate: config.allowPrivateUpstream,
        privateCidrs: config.privateUpstreamCidrs,
      })
    : null;

  const deps: GatewayDeps = {
    db,
    quotaGuard,
    settlementBatcher,
    snapshotStore,
    apiKeyCache,
    router,
    metrics,
    transport,
    vertexTokens,
    lifecycle,
    piiGuard,
    moderationWebhook,
    config,
    nowMs,
  };

  const app = new Hono();

  app.get("/livez", (c) => c.json({ status: "ok", instance_id: config.instanceId }));

  app.get("/readyz", async (c) => {
    if (!lifecycle.accepting) {
      return c.json({ status: "draining", instance_id: config.instanceId }, 503);
    }
    const [dbReady, runwayMonths, redisOk] = await Promise.all([
      checkDbReadiness(db),
      getPartitionRunwayMonths(db).catch(() => 0),
      config.redisUrl ? quotaGuard.ping().catch(() => false) : Promise.resolve(true),
    ]);
    const ready = dbReady.ok && runwayMonths >= 1 && redisOk;
    return c.json(
      {
        status: ready ? "ready" : "not_ready",
        instance_id: config.instanceId,
        db: dbReady,
        partition_runway_months: runwayMonths,
        redis_ok: redisOk,
        config_epoch: snapshotStore.get().configEpoch,
      },
      ready ? 200 : 503,
    );
  });

  app.get(
    "/metrics",
    () =>
      new Response(metrics.renderPrometheus(), {
        status: 200,
        headers: { "content-type": "text/plain; version=0.0.4; charset=utf-8" },
      }),
  );

  app.get("/v1/models", async (c) => {
    const requestId = crypto.randomUUID();
    try {
      const apiKey = await authenticateRequest({
        headers: c.req.raw.headers,
        url: new URL(c.req.url),
        keyPepper: config.keyPepper,
        apiKeyCache,
        quotaGuard,
        checkRevocationNow: true,
      });
      const snapshot = snapshotStore.get();
      const allowed = apiKey.allowedModels !== null ? new Set(apiKey.allowedModels) : null;
      const data = [...snapshot.modelsByPublicId.values()]
        .filter((model) => !allowed || allowed.has(model.publicId))
        .map((model) => ({
          id: model.publicId,
          object: "model",
          created: Math.floor(snapshot.loadedAtMs / 1000),
          owned_by: model.providerFamily,
          display_name: model.displayName,
          context_window: model.contextWindow,
          max_output_tokens: model.maxOutputTokens,
          capabilities: model.capabilities,
        }));
      return c.json({ object: "list", data });
    } catch (error) {
      return formatErrorResponse("chat", error, requestId);
    }
  });

  app.get("/v1/models/:id{.+}", async (c) => {
    const requestId = crypto.randomUUID();
    try {
      const apiKey = await authenticateRequest({
        headers: c.req.raw.headers,
        url: new URL(c.req.url),
        keyPepper: config.keyPepper,
        apiKeyCache,
        quotaGuard,
        checkRevocationNow: true,
      });
      let modelId: string;
      try {
        modelId = decodeURIComponent(c.req.param("id"));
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
      return c.json({
        id: model.publicId,
        object: "model",
        created: Math.floor(snapshot.loadedAtMs / 1000),
        owned_by: model.providerFamily,
        display_name: model.displayName,
        context_window: model.contextWindow,
        max_output_tokens: model.maxOutputTokens,
        capabilities: model.capabilities,
      });
    } catch (error) {
      return formatErrorResponse("chat", error, requestId);
    }
  });

  app.post(`${publicInferencePaths.messages}/count_tokens`, (c) =>
    proxyCountTokensRequest({
      deps,
      request: c.req.raw,
      protocol: "messages",
    }),
  );

  app.post(`${publicInferencePaths.responses}/input_tokens`, (c) =>
    proxyCountTokensRequest({
      deps,
      request: c.req.raw,
      protocol: "responses",
    }),
  );

  for (const [opName, path] of Object.entries(publicInferencePaths) as [
    Exclude<Operation, "gemini">,
    string,
  ][]) {
    app.post(path, (c) =>
      proxyInferenceRequest({
        deps,
        request: c.req.raw,
        operation: opName,
      }),
    );
  }

  for (const prefix of geminiModelRoutePrefixes) {
    app.post(`${prefix}:action`, (c) => {
      const action = c.req.param("action");
      const countModel = parseGeminiCountTokensModel(action);
      if (countModel) {
        return proxyCountTokensRequest({
          deps,
          request: c.req.raw,
          protocol: "gemini",
          modelFromPath: countModel,
        });
      }
      const parsed = parseGeminiActionPath(action);
      if (!parsed) {
        return formatErrorResponse(
          "gemini",
          new GatewayError(404, "not_found", "Unsupported Gemini action"),
          crypto.randomUUID(),
        );
      }
      return proxyInferenceRequest({
        deps,
        request: c.req.raw,
        operation: "gemini",
        modelFromPath: parsed.model,
        streamFromPath: parsed.stream,
      });
    });
  }

  app.notFound((c) => c.json({ error: { code: "not_found", message: "Route not found" } }, 404));

  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let closed = false;

  return {
    app,
    deps,
    async start() {
      closed = false;
      await snapshotStore.start();
      const logHeartbeatError = (error: unknown) => {
        console.error(
          JSON.stringify({
            service: "gateway",
            event: "heartbeat_failed",
            instance_id: config.instanceId,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      };
      await quotaGuard.heartbeat(config.instanceId, 15).catch(logHeartbeatError);
      heartbeatTimer = setInterval(() => {
        if (closed) return;
        void quotaGuard.heartbeat(config.instanceId, 15).catch(logHeartbeatError);
      }, 5_000);
      heartbeatTimer.unref();
    },
    async close() {
      if (closed) return;
      closed = true;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      await lifecycle.drain(5_000, 15_000);
      await settlementBatcher.drain();
      await snapshotStore.close();
      moderationWebhook?.close();
      transport.close();
      apiKeyCache.clear();
      if (ownsQuotaGuard) {
        await quotaGuard.close().catch(() => undefined);
      }
    },
  };
}
