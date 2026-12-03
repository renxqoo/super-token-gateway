import { Hono } from "hono";
import type { SQL } from "bun";
import {
  assertSchemaVersion,
  assertServiceRole,
  createAsyncTasksRepository,
  createCatalogRepository,
  createDatabase,
  createGatewayConfigNodeRepository,
  createInferenceRequestLogWriter,
  createLedgerEngine,
  createLedgerQueries,
  type ConfigSnapshot,
} from "@gateway/ledger";
import {
  createWasmtimeExecutor,
  PluginPipelineEngine,
  resolveWasmtimeLibraryPath,
  WebhookPluginExecutor,
  type WasmRuntimeExecutor,
} from "@gateway/plugin-engine";
import {
  ClusterCoordinator,
  createTransport,
  isValidHttpHeaderName,
  isValidHttpHeaderValue,
  Lifecycle,
  SmartRouter,
  VertexTokens,
} from "@gateway/runtime";
import { createWorkerRunner } from "@gateway/worker";
import type { GatewayConfig } from "./config.ts";
import { createConsoleAdmissionCheck } from "./console-admission.ts";
import type { AsyncTaskHandlerDeps } from "./async-tasks.ts";
import { createInternalApi } from "./internal-api.ts";
import { GatewayMetrics } from "./observability.ts";
import { createTraceQueue } from "./trace-queue.ts";
import type { ProxyDependencies } from "./inference/types.ts";
import { ProxyRuntimeState } from "./proxy-state.ts";
import { createBodyBufferBudget, createPublicIngress } from "./public-ingress.ts";
import { createPressureMonitor } from "./resource-pressure.ts";
import { registerPublicInferenceRoutes } from "./public-inference.ts";
import { registerPublicMetadataRoutes } from "./public-metadata.ts";
import { SnapshotManager } from "./snapshot.ts";

type GatewayRuntimeOptions = {
  config: GatewayConfig;
  db?: SQL;
  wasmExecutor?: WasmRuntimeExecutor | null;
  contentWasmExecutor?: WasmRuntimeExecutor | null;
  providerWasmExecutor?: WasmRuntimeExecutor | null;
  tokenizerWasmExecutor?: WasmRuntimeExecutor | null;
  webhookExecutor?: WebhookPluginExecutor;
  routerOptions?: ConstructorParameters<typeof SmartRouter>[0];
};

export function createGatewayRuntime(options: GatewayRuntimeOptions) {
  const { config } = options;
  if (config.mode === "all-in-one" && config.dbMaxConnections < 2) {
    throw new Error("All-in-one mode requires at least two database connections");
  }
  const ownsDb = !options.db;
  const db = options.db ?? createDatabase(config.databaseUrl, config.dbMaxConnections);
  const snapshotDb = ownsDb
    ? createDatabase(config.databaseUrl, config.snapshotDbMaxConnections ?? 2)
    : db;
  const controlDb = config.internalDatabaseUrl
    ? createDatabase(config.internalDatabaseUrl, config.internalDbMaxConnections ?? 4)
    : db;
  const catalog = createCatalogRepository(snapshotDb);
  const checkConsoleAdmission = createConsoleAdmissionCheck(
    (snapshotDb === db ? catalog : createCatalogRepository(db)).getConsoleAdmission,
  );
  const queries = createLedgerQueries(db);
  const requestLogDb = createDatabase(config.databaseUrl, 1);
  const requestLogs = createInferenceRequestLogWriter(requestLogDb);
  const nodeId = crypto.randomUUID();
  const metrics = new GatewayMetrics(config.accessLog ?? false);
  const traceQueue = config.traceExport
    ? createTraceQueue(config.traceExport, config.keyPepper)
    : undefined;

  const transport = createTransport(
    Math.max(1024, Math.min(65535, config.maxInFlight)),
    config.upstreamDial ? { dial: config.upstreamDial } : undefined,
  );
  const vertexTokens = new VertexTokens((url, init) =>
    transport.fetch(url, init, config.allowPrivateUpstreams, config.privateUpstreamCidrs),
  );

  const resolvedLib = resolveWasmtimeLibraryPath(config.wasmLibPath);
  let contentWasmExecutor: WasmRuntimeExecutor | null;
  let providerWasmExecutor: WasmRuntimeExecutor | null;
  if (options.contentWasmExecutor !== undefined || options.providerWasmExecutor !== undefined) {
    contentWasmExecutor =
      options.contentWasmExecutor !== undefined
        ? options.contentWasmExecutor
        : (options.wasmExecutor ?? null);
    providerWasmExecutor =
      options.providerWasmExecutor !== undefined
        ? options.providerWasmExecutor
        : (options.wasmExecutor ?? null);
  } else if (options.wasmExecutor !== undefined) {
    contentWasmExecutor = options.wasmExecutor;
    providerWasmExecutor = options.wasmExecutor;
  } else {
    contentWasmExecutor = createWasmtimeExecutor({
      poolSize: config.contentWasmPoolSize ?? 4,
      ...(resolvedLib ? { wasmtimeLibraryPath: resolvedLib } : {}),
    });
    providerWasmExecutor = createWasmtimeExecutor({
      poolSize: config.providerWasmPoolSize ?? 4,
      ...(resolvedLib ? { wasmtimeLibraryPath: resolvedLib } : {}),
    });
  }

  let tokenizerExecutor = options.tokenizerWasmExecutor;
  function getTokenizerExecutor(): WasmRuntimeExecutor | null {
    if (tokenizerExecutor === undefined) {
      try {
        tokenizerExecutor = resolvedLib
          ? createWasmtimeExecutor({
              poolSize: 1,
              maxPending: 16,
              wasmtimeLibraryPath: resolvedLib,
            })
          : null;
      } catch {
        tokenizerExecutor = null;
      }
    }
    return tokenizerExecutor;
  }

  function warmupSnapshotPlugins(snap: ConfigSnapshot): void {
    const activeTokenizerIds = new Set<string>();
    for (const [model, routes] of snap.routesByModel) {
      if (!snap.models.get(model)?.enabled) continue;
      for (const route of routes) {
        const id = route.adapter_overrides.tokenizer?.plugin_id;
        if (id && route.enabled && snap.channels.get(route.channel_id)?.enabled)
          activeTokenizerIds.add(id);
      }
    }
    for (const plugin of snap.plugins.values()) {
      if (plugin.kind !== "WASM" || !plugin.wasm_bytes) continue;
      if (!snapshot.isPluginIntegrityVerified(plugin.id)) continue;
      if (
        plugin.capability === "TOKENIZER" &&
        (!plugin.enabled ||
          snap.revokedPlugins.has(plugin.id) ||
          !activeTokenizerIds.has(plugin.id))
      )
        continue;
      const target =
        plugin.capability === "TOKENIZER"
          ? getTokenizerExecutor()
          : plugin.capability === "CONTENT"
            ? contentWasmExecutor
            : providerWasmExecutor;
      if (!target) continue;
      try {
        target.compile(plugin.id, plugin.digest, plugin.wasm_bytes);
      } catch {
        void 0;
      }
    }
  }

  const snapshot = new SnapshotManager(
    catalog,
    config.encryptionKey,
    config.snapshotPollMs,
    {
      id: nodeId,
      repository: createGatewayConfigNodeRepository(snapshotDb),
    },
    {
      ...(config.pluginSigningPublicKeyPem
        ? { signingPublicKeyPem: config.pluginSigningPublicKeyPem }
        : {}),
      onDivergence() {
        metrics.recordSnapshotDiverged();
      },
      onIntegrityFailure() {
        metrics.recordPluginIntegrityFailure();
      },
      onSnapshotApplied(snap) {
        warmupSnapshotPlugins(snap);
      },
    },
  );

  let clusterRef: ClusterCoordinator | null = null;
  const externalOnStateChange = options.routerOptions?.onStateChange;
  const router = new SmartRouter({
    ...options.routerOptions,
    onStateChange(event) {
      externalOnStateChange?.(event);
      clusterRef?.publishCircuitEvent(event);
    },
  });

  const cluster = new ClusterCoordinator({
    nodeId,
    ...(config.redisUrl ? { redisUrl: config.redisUrl } : {}),
    ...(config.redisNamespace ? { namespace: config.redisNamespace } : {}),
    ...(config.redisSentinel ? { sentinel: config.redisSentinel } : {}),
    onCircuitEvent(event) {
      router.applyRemoteEvent(event);
    },
    onConfigEpoch(event) {
      void snapshot.refreshTo(event.epoch).catch(() => {
        console.error(
          JSON.stringify({
            service: "gateway",
            event: "snapshot_refresh_failed",
            epoch: event.epoch,
          }),
        );
      });
    },
  });
  clusterRef = cluster;

  const ledger = createLedgerEngine(db, {
    batchWindowMs: config.microBatchWindowMs,
    maxBatchSize: config.microBatchMaxSize,
    maxBatchConcurrency: 4,
    ...(config.walletLeaseIdleReleaseMs === undefined
      ? {}
      : { walletLeaseIdleReleaseMs: config.walletLeaseIdleReleaseMs }),
    nodeId: cluster.nodeId,
    onLeaseRenewalFailure() {
      metrics.leaseRenewalFailures++;
    },
  });

  const webhookUrls = new Map<string, URL>();
  const webhookHeaderCache = new WeakMap<
    object,
    { entries: readonly [string, string][]; valid: boolean }
  >();
  const getWebhookUrl = (rawUrl: string): URL => {
    let parsed = webhookUrls.get(rawUrl);
    if (!parsed) {
      if (webhookUrls.size >= 256) webhookUrls.clear();
      parsed = new URL(rawUrl);
      webhookUrls.set(rawUrl, parsed);
    }
    return parsed;
  };
  const prepareWebhookHeaders = (
    rawHeaders: RequestInit["headers"],
  ): { headers: RequestInit["headers"]; headersValidated: boolean } => {
    if (
      !rawHeaders ||
      rawHeaders instanceof Headers ||
      Array.isArray(rawHeaders) ||
      typeof rawHeaders !== "object"
    ) {
      return { headers: rawHeaders, headersValidated: false };
    }
    let cached = webhookHeaderCache.get(rawHeaders);
    if (!cached) {
      const entries: [string, string][] = [];
      let valid = true;
      for (const k in rawHeaders) {
        const v = rawHeaders[k];
        if (v === undefined) continue;
        if (!isValidHttpHeaderName(k) || !isValidHttpHeaderValue(v)) {
          valid = false;
          break;
        }
        entries.push([k.toLowerCase(), v]);
      }
      cached = { entries, valid };
      webhookHeaderCache.set(rawHeaders, cached);
    }
    if (!cached.valid) return { headers: rawHeaders, headersValidated: false };
    const headers: Record<string, string> = {};
    for (let i = 0; i < cached.entries.length; i++) {
      const pair = cached.entries[i]!;
      headers[pair[0]] = pair[1];
    }
    return { headers, headersValidated: true };
  };
  const webhookExecutor =
    options.webhookExecutor ??
    new WebhookPluginExecutor({
      fetchImpl: (rawUrl, init) => {
        const parsedUrl = getWebhookUrl(rawUrl);
        const { headers, headersValidated } = prepareWebhookHeaders(init.headers);
        const fastInit = {
          ...init,
          ...(headers !== undefined ? { headers } : {}),
          headersValidated,
        };
        if (!init.signal?.aborted) {
          const prepared = transport.tryPrepareDispatchSync(
            parsedUrl,
            config.allowPrivateUpstreams,
            config.privateUpstreamCidrs,
          );
          if (prepared) return prepared.fetchFast(fastInit);
        }
        return transport.fetchFast(
          parsedUrl,
          fastInit,
          config.allowPrivateUpstreams,
          config.privateUpstreamCidrs,
        );
      },
    });

  const pluginEngine = new PluginPipelineEngine({
    wasmExecutor: contentWasmExecutor,
    webhookExecutor,
    onObservation(obs) {
      metrics.observePlugin(obs);
    },
    ...(config.pluginSigningPublicKeyPem
      ? { signingPublicKeyPem: config.pluginSigningPublicKeyPem }
      : {}),
  });
  const lifecycle = new Lifecycle(config.maxInFlight);
  const proxyState = new ProxyRuntimeState();
  const pressure = config.ingressPressure
    ? createPressureMonitor(config.ingressPressure)
    : undefined;
  const ingress = createPublicIngress(config, cluster, pressure);
  const bodyBufferBudget =
    config.ingressBodyBufferBytes === undefined
      ? undefined
      : createBodyBufferBudget(config.ingressBodyBufferBytes);
  const asyncTasks = createAsyncTasksRepository(db);
  const controlLedger =
    controlDb === db
      ? ledger
      : createLedgerEngine(controlDb, {
          enableLeases: false,
          batchWindowMs: config.microBatchWindowMs,
          maxBatchSize: config.microBatchMaxSize,
        });

  const proxyDeps: ProxyDependencies = {
    config,
    checkConsoleAdmission,
    snapshot,
    ledger,
    asyncTasks,
    router,
    cluster,
    transport,
    vertexTokens,
    pluginEngine,
    wasmExecutor: providerWasmExecutor,
    getTokenizerExecutor,
    lifecycle,
    metrics,
    recordInferenceRequest: requestLogs.record,
    state: proxyState,
    ...(traceQueue ? { traceQueue } : {}),
    ...(bodyBufferBudget ? { bodyBufferBudget } : {}),
  };

  const controlAsyncTasks = controlDb === db ? asyncTasks : createAsyncTasksRepository(controlDb);
  const asyncTaskDeps: AsyncTaskHandlerDeps = {
    config,
    checkConsoleAdmission,
    snapshot,
    asyncTasks,
    resolveRefundableFailure: controlAsyncTasks.resolveRefundableFailure,
    cluster,
    transport,
    vertexTokens,
    lifecycle,
    state: proxyState,
  };

  const publicApp = new Hono();
  const corsOrigins = new Set(config.publicCorsOrigins);
  const allowAllOrigins = corsOrigins.has("*");
  const exposedHeaders =
    "x-request-id, x-trace-id, traceparent, x-gateway-channel, x-gateway-routed-model, x-gateway-dropped-fields, x-gateway-cost-decimal, x-gateway-cost-currency, retry-after";
  const allowedOrigin = (request: Request) => {
    const origin = request.headers.get("origin");
    if (!origin) return null;
    return allowAllOrigins ? "*" : corsOrigins.has(origin) ? origin : null;
  };
  const withCors = (request: Request, response: Response) => {
    if (request.method === "OPTIONS") return response;
    const origin = allowedOrigin(request);
    const vary = response.headers.get("vary");
    const addVary =
      !allowAllOrigins &&
      !vary?.split(",").some((field) => {
        const name = field.trim().toLowerCase();
        return name === "origin" || name === "*";
      });
    if ((!origin || response.headers.get("access-control-allow-origin") === origin) && !addVary) {
      return response;
    }
    const headers = new Headers(response.headers);
    if (origin) {
      headers.set("access-control-allow-origin", origin);
      headers.set("access-control-expose-headers", exposedHeaders);
    }
    if (addVary) headers.append("vary", "Origin");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
  if (corsOrigins.size > 0) {
    publicApp.use("*", async (c, next) => {
      if (c.req.method === "OPTIONS") {
        const origin = allowedOrigin(c.req.raw);
        const vary = allowAllOrigins ? {} : { vary: "Origin" };
        if (!origin) return new Response(null, { status: 403, headers: vary });
        return new Response(null, {
          status: 204,
          headers: {
            "access-control-allow-origin": origin,
            "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
            "access-control-allow-headers":
              "authorization, content-type, x-api-key, x-goog-api-key, anthropic-version, anthropic-beta, idempotency-key, x-session-id, x-affinity-key, x-tags, x-litellm-tags, x-gateway-model, http-referer, x-title, traceparent",
            "access-control-expose-headers": exposedHeaders,
            "access-control-max-age": "600",
            ...vary,
          },
        });
      }
      await next();
      c.res = withCors(c.req.raw, c.res);
    });
  }

  publicApp.get("/livez", (c) => c.json({ status: "ok" }));

  let databaseProbe: Promise<string> | undefined;
  let databaseReadiness: { status: string; expiresAt: number } | undefined;

  function localReadinessFailure(): string | undefined {
    if (snapshot.isDiverged()) {
      return "config_diverged";
    }
    if (!lifecycle.accepting || !snapshot.isFresh()) {
      return "not_ready";
    }
    if (config.redisUrl && !cluster.isRedisConnected()) {
      return "rate_limit_unavailable";
    }
  }

  async function probeDatabase(): Promise<string> {
    try {
      const [database] = await db`SELECT NOT pg_is_in_recovery()
        AND current_setting('transaction_read_only') = 'off' AS writable`;
      return database?.writable ? "ready" : "db_read_only";
    } catch {
      return "db_unavailable";
    }
  }

  async function readiness(): Promise<string> {
    const localFailure = localReadinessFailure();
    if (localFailure) return localFailure;
    if (databaseReadiness && databaseReadiness.expiresAt > performance.now()) {
      return databaseReadiness.status;
    }
    databaseProbe ??= probeDatabase()
      .then((status) => {
        databaseReadiness = { status, expiresAt: performance.now() + 250 };
        return status;
      })
      .finally(() => {
        databaseProbe = undefined;
      });
    const status = await databaseProbe;
    return localReadinessFailure() ?? status;
  }

  publicApp.get("/readyz", async (c) => {
    const status = await readiness();
    if (status !== "ready") return c.json({ status }, 503);
    return c.json({
      status,
      epoch: snapshot.get().epoch,
      redis_connected: cluster.isRedisConnected(),
      wasm_runtime: contentWasmExecutor?.runtimeKind ?? providerWasmExecutor?.runtimeKind ?? "none",
    });
  });

  async function metricsResponse() {
    const channels = router.snapshot();
    const openCircuits = channels.filter((ch) => ch.state === "OPEN").length;
    const text = metrics.renderPrometheus({
      inFlight: lifecycle.size,
      configEpoch: snapshot.isLoaded() ? snapshot.get().epoch : 0,
      openCircuits,
      redisConnected: cluster.isRedisConnected(),
      redisRequired: Boolean(config.redisUrl),
      ready: (await readiness()) === "ready",
      snapshotVerifiedAt: snapshot.verifiedAtSeconds(),
      snapshotDiverged: snapshot.isDiverged(),
      wasmRuntime: contentWasmExecutor?.runtimeKind ?? providerWasmExecutor?.runtimeKind ?? "none",
      contentWasmStats: contentWasmExecutor?.stats?.() ?? null,
      providerWasmStats:
        providerWasmExecutor && providerWasmExecutor !== contentWasmExecutor
          ? (providerWasmExecutor.stats?.() ?? null)
          : null,
      webhookStats: webhookExecutor.stats?.() ?? null,
    });
    const ingressMetrics = [
      ...ingress.metrics(),
      ...(pressure?.metrics() ?? []),
      ...(bodyBufferBudget?.metrics() ?? []),
      ...(traceQueue?.metrics() ?? []),
      ...requestLogs.metrics(),
    ];
    return new Response(`${text.trimEnd()}\n${ingressMetrics.join("\n")}\n`, {
      headers: { "content-type": "text/plain; version=0.0.4; charset=utf-8" },
    });
  }
  publicApp.get("/metrics", (c) => (config.privateMetrics ? c.notFound() : metricsResponse()));

  registerPublicMetadataRoutes(publicApp, { db, queries, proxyDeps });

  const fetchInference = registerPublicInferenceRoutes(
    publicApp,
    proxyDeps,
    asyncTaskDeps,
    ingress,
    requestLogs.record,
  );

  const fetchPublic: typeof fetchInference =
    corsOrigins.size === 0
      ? fetchInference
      : (request, env, socket) => {
          const response = fetchInference(request, env, socket);
          return response instanceof Promise
            ? response.then((value) => withCors(request, value))
            : withCors(request, response);
        };

  const {
    app: internalApp,
    requestBodies: internalRequestBodies,
    routeRoles: internalRouteRoles,
  } = createInternalApi({
    db: controlDb,
    onAuditFailure() {
      metrics.adminAuditFailures++;
    },
    config,
    catalog: controlDb === snapshotDb ? catalog : createCatalogRepository(controlDb),
    ledger: controlLedger,
    queries: controlDb === db ? queries : createLedgerQueries(controlDb),
    asyncTasks: controlAsyncTasks,
    snapshot,
    router,
    cluster,
    pluginEngine,
    wasmExecutor: providerWasmExecutor,
    transport,
    vertexTokens,
  });

  const worker =
    config.mode === "all-in-one"
      ? createWorkerRunner({
          db,
          ...(config.businessWebhookUrl ? { businessWebhookUrl: config.businessWebhookUrl } : {}),
          ...(config.businessWebhookToken
            ? { businessWebhookToken: config.businessWebhookToken }
            : {}),
        })
      : null;

  return {
    db,
    catalog,
    queries,
    ledger,
    snapshot,
    router,
    cluster,
    lifecycle,
    metrics,
    metricsResponse,
    publicApp,
    fetchPublic,
    internalApp,
    internalRequestBodies,
    internalRouteRoles,
    worker,

    async start(): Promise<void> {
      const checks: Promise<void>[] = [];
      if (contentWasmExecutor?.selfCheck) checks.push(contentWasmExecutor.selfCheck());
      if (
        providerWasmExecutor &&
        providerWasmExecutor !== contentWasmExecutor &&
        providerWasmExecutor.selfCheck
      ) {
        checks.push(providerWasmExecutor.selfCheck());
      }
      if (checks.length > 0) await Promise.all(checks);
      await assertSchemaVersion(db);
      if (controlDb !== db) await assertSchemaVersion(controlDb);
      if (config.requireDbRoles) {
        await Promise.all([
          assertServiceRole(db, "stg_data"),
          assertServiceRole(controlDb, "stg_control"),
        ]);
      }
      await snapshot.load();
      await cluster.start();
      await snapshot.start();
      if (worker) await worker.start();
      pressure?.start();
    },

    async close(drainMs = 5000): Promise<void> {
      pressure?.stop();
      const draining = lifecycle.drain(drainMs);
      await draining;
      await traceQueue?.close();
      await requestLogs.drain(drainMs);
      await requestLogDb.close();
      proxyState.close();
      await snapshot.stop();
      await ledger.drain();
      if (controlDb !== db) {
        await controlLedger.drain();
        await controlDb.close();
      }
      if (worker) await worker.stop();
      await cluster.close();
      await transport.close();
      contentWasmExecutor?.close();
      if (providerWasmExecutor && providerWasmExecutor !== contentWasmExecutor) {
        providerWasmExecutor.close();
      }
      if (tokenizerExecutor !== contentWasmExecutor && tokenizerExecutor !== providerWasmExecutor)
        tokenizerExecutor?.close();
      if (snapshotDb !== db) await snapshotDb.close();
      if (ownsDb) await db.close();
    },
  };
}
