import { parseGeminiActionPath, parseGeminiCountTokensModel } from "@gateway/ai";
import type { Operation } from "@gateway/ai/values";
import {
  createMemoryEdgeIpGuard,
  createMemoryQuotaGuard,
  createRedisEdgeIpGuard,
  createRedisQuotaGuard,
  createSettlementBatcher,
  type EdgeIpGuard,
  type QuotaGuard,
} from "@gateway/billing";
import { GatewayError, geminiModelRoutePrefixes, publicInferencePaths } from "@gateway/contracts";
import { checkDbReadiness, getPartitionRunwayMonths } from "@gateway/db";
import { createModerationWebhookClient, createPiiGuard } from "@gateway/providers";
import {
  applyApiSecurityHeaders,
  createTransport,
  Lifecycle,
  VertexTokens,
} from "@gateway/runtime";
import type { SQL } from "bun";
import { Hono } from "hono";
import { createApiKeyUsageTracker } from "./api-key-usage-tracker.ts";
import { registerAsyncTaskRoutes } from "./async-tasks.ts";
import { createApiKeyCache } from "./auth.ts";
import type { GatewayConfig } from "./config.ts";
import type { GatewayDeps } from "./inference/types.ts";
import { createGatewayMetrics } from "./metrics.ts";
import { formatErrorResponse, proxyCountTokensRequest, proxyInferenceRequest } from "./proxy.ts";
import { registerPublicMetadataRoutes } from "./public-metadata.ts";
import { createRequestLogWriter } from "./request-log-writer.ts";
import { GatewayRouter, type KeyCooldownChangeEvent } from "./routing.ts";
import { createSnapshotStore } from "./snapshot.ts";
import { createSubsidyBudgetTracker } from "./subsidy.ts";

export type GatewayHonoEnv = {
  Bindings: {
    peerIp?: string | undefined;
  };
};

export type CreateGatewayAppOptions = {
  readonly db: SQL;
  readonly config: GatewayConfig;
  readonly quotaGuard?: QuotaGuard | undefined;
  readonly edgeIpGuard?: EdgeIpGuard | undefined;
  readonly router?: GatewayRouter | undefined;
  readonly nowMs?: (() => number) | undefined;
};

export type GatewayInstance = {
  readonly app: Hono<GatewayHonoEnv>;
  readonly deps: GatewayDeps;
  start(): Promise<void>;
  flushRequestLogs(): Promise<void>;
  flushApiKeyUsage(): Promise<void>;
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
  const ownsEdgeIpGuard = !options.edgeIpGuard;
  const edgeIpGuard =
    options.edgeIpGuard ??
    (config.redisUrl
      ? createRedisEdgeIpGuard(config.redisUrl, {
          keyPrefix: config.redisKeyPrefix,
        })
      : createMemoryEdgeIpGuard({ now: nowMs }));
  const pendingKeyCooldowns = new Map<string, KeyCooldownChangeEvent>();
  let cooldownFlushInFlight: Promise<void> | null = null;
  let cooldownPersisterClosed = false;
  const maxPendingCooldowns = 4_096;

  const flushKeyCooldowns = async (): Promise<void> => {
    if (typeof (db as unknown) !== "function") {
      pendingKeyCooldowns.clear();
      return;
    }
    while (pendingKeyCooldowns.size > 0) {
      const batch = Array.from(pendingKeyCooldowns.values());
      pendingKeyCooldowns.clear();
      for (const event of batch) {
        const cooldownIso =
          event.cooldownUntilMs !== null && Number.isFinite(event.cooldownUntilMs)
            ? new Date(event.cooldownUntilMs).toISOString()
            : null;
        try {
          await db`
            UPDATE public.channel_keys
            SET
              cooldown_until = ${cooldownIso}::timestamptz,
              consecutive_failures = ${event.consecutiveFailures},
              last_error_code = ${event.lastErrorCode}
            WHERE id = ${event.channelKeyId}::uuid
          `;
        } catch (error) {
          console.error(
            JSON.stringify({
              service: "gateway",
              event: "channel_key_cooldown_persist_failed",
              channel_key_id: event.channelKeyId,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
        }
      }
    }
  };

  const scheduleKeyCooldownFlush = (): void => {
    if (cooldownFlushInFlight) return;
    const run = flushKeyCooldowns().finally(() => {
      if (cooldownFlushInFlight === run) {
        cooldownFlushInFlight = null;
      }
      if (!cooldownPersisterClosed && pendingKeyCooldowns.size > 0) {
        scheduleKeyCooldownFlush();
      }
    });
    cooldownFlushInFlight = run;
  };

  const enqueueKeyCooldownPersist = (event: KeyCooldownChangeEvent): void => {
    if (cooldownPersisterClosed) return;
    if (
      !pendingKeyCooldowns.has(event.channelKeyId) &&
      pendingKeyCooldowns.size >= maxPendingCooldowns
    ) {
      const oldest = pendingKeyCooldowns.keys().next().value;
      if (oldest !== undefined) pendingKeyCooldowns.delete(oldest);
    }
    pendingKeyCooldowns.set(event.channelKeyId, event);
    if (!cooldownFlushInFlight) {
      queueMicrotask(() => {
        if (!cooldownPersisterClosed && pendingKeyCooldowns.size > 0) {
          scheduleKeyCooldownFlush();
        }
      });
    }
  };

  const router =
    options.router ??
    new GatewayRouter({
      now: nowMs,
      onKeyCooldownChange: enqueueKeyCooldownPersist,
    });
  const apiKeyCache = createApiKeyCache(db, config.apiKeyCacheTtlMs);
  const apiKeyUsageTracker = createApiKeyUsageTracker(db, { nowMs });
  const snapshotStore = createSnapshotStore({
    db,
    keyring: config.encryptionKeyring,
    quotaGuard,
    redisUrl: config.redisUrl,
    redisKeyPrefix: config.redisKeyPrefix,
    refreshIntervalMs: config.snapshotRefreshMs,
    onReload: (snapshot, meta) => {
      router.syncSnapshotCooldowns(snapshot);
      if (meta.epochChanged || meta.reason === "epoch" || meta.reason === "manual") {
        apiKeyCache.clear();
        void quotaGuard.releaseAllEscrowLeases?.().catch(() => undefined);
      }
    },
  });
  const metrics = createGatewayMetrics();
  const requestLogWriter = createRequestLogWriter({
    db,
    mode: config.inferenceLogMode,
    metrics,
  });
  const subsidyTracker = createSubsidyBudgetTracker(nowMs);
  const transport = createTransport(config.upstreamMaxConnections, {
    dialConcurrency: config.upstreamDialConcurrency,
  });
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
    edgeIpGuard,
    settlementBatcher,
    snapshotStore,
    apiKeyCache,
    apiKeyUsageTracker,
    router,
    metrics,
    transport,
    vertexTokens,
    lifecycle,
    piiGuard,
    moderationWebhook,
    requestLogWriter,
    subsidyTracker,
    config,
    nowMs,
  };

  const app = new Hono<GatewayHonoEnv>();

  app.use("*", async (c, next) => {
    await next();
    try {
      applyApiSecurityHeaders(c.res.headers, { defaultNoStore: true });
    } catch {
      const cloned = new Headers(c.res.headers);
      applyApiSecurityHeaders(cloned, { defaultNoStore: true });
      c.res = new Response(c.res.body, {
        status: c.res.status,
        statusText: c.res.statusText,
        headers: cloned,
      });
    }
  });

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

  registerPublicMetadataRoutes(app, deps);
  registerAsyncTaskRoutes(app, deps);

  app.post(`${publicInferencePaths.messages}/count_tokens`, (c) =>
    proxyCountTokensRequest({
      deps,
      request: c.req.raw,
      protocol: "messages",
      peerIp: c.env?.peerIp,
    }),
  );

  app.post(`${publicInferencePaths.responses}/input_tokens`, (c) =>
    proxyCountTokensRequest({
      deps,
      request: c.req.raw,
      protocol: "responses",
      peerIp: c.env?.peerIp,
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
        peerIp: c.env?.peerIp,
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
          peerIp: c.env?.peerIp,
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
        peerIp: c.env?.peerIp,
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
      cooldownPersisterClosed = false;
      requestLogWriter.start();
      apiKeyUsageTracker.start();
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
    async flushRequestLogs() {
      await requestLogWriter.flush();
    },
    async flushApiKeyUsage() {
      await apiKeyUsageTracker.flush();
    },
    async close() {
      if (closed) return;
      closed = true;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      await lifecycle.drain(5_000, 15_000);
      cooldownPersisterClosed = true;
      if (cooldownFlushInFlight) {
        await cooldownFlushInFlight;
      }
      if (pendingKeyCooldowns.size > 0) {
        await flushKeyCooldowns();
      }
      await settlementBatcher.drain();
      await requestLogWriter.close();
      await apiKeyUsageTracker.close();
      await snapshotStore.close();
      moderationWebhook?.close();
      transport.close();
      apiKeyCache.clear();
      if (ownsEdgeIpGuard) {
        await edgeIpGuard.close().catch(() => undefined);
      }
      if (ownsQuotaGuard) {
        await quotaGuard.close().catch(() => undefined);
      }
    },
  };
}
