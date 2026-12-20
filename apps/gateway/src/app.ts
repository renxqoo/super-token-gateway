import { Hono } from "hono";
import type { SQL } from "bun";
import {
  assertSchemaVersion,
  assertServiceRole,
  createAsyncTasksRepository,
  createCatalogRepository,
  createChannelHealthStore,
  createDatabase,
  createGatewayConfigNodeRepository,
  createInferenceRequestLogWriter,
  createLedgerEngine,
  createLedgerQueries,
  createTokenizerBoundStore,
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
import { createChannelHealthCollector } from "./channel-health-collector.ts";
import { recoveryTargets } from "./route-recovery-probe.ts";
import { createBackgroundChannelProbes } from "./background-channel-probes.ts";
import { createRouteQuarantine } from "./route-quarantine.ts";
import { createSupplierAccountingRepository } from "@gateway/ledger";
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
import { createPublicCors } from "./public-cors.ts";
import { publicRequestLogMiddleware, registerPublicInferenceRoutes } from "./public-inference.ts";
import { createPublicRequestLogging } from "./inference-request-log.ts";
import { registerPublicMetadataRoutes } from "./public-metadata.ts";
import { SnapshotManager } from "./snapshot.ts";

type GatewayRuntimeOptions = {
  config: GatewayConfig;
  db?: SQL;
  requestLogWriter?: ReturnType<typeof createInferenceRequestLogWriter>;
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
  const accountingObservations = createSupplierAccountingRepository(controlDb);
  const catalog = createCatalogRepository(snapshotDb);
  const checkConsoleAdmission = createConsoleAdmissionCheck(
    (snapshotDb === db ? catalog : createCatalogRepository(db)).getConsoleAdmission,
  );
  const queries = createLedgerQueries(db);
  const requestLogDb = options.requestLogWriter ? undefined : createDatabase(config.databaseUrl, 1);
  const requestLogs =
    options.requestLogWriter ?? createInferenceRequestLogWriter(requestLogDb ?? db);
  const cors = createPublicCors(config.publicCorsOrigins);
  const lifecycle = new Lifecycle(config.maxInFlight);
  const requestLogMode = config.requestLogMode ?? "sync";
  const logPublicRequest = createPublicRequestLogging(
    requestLogs,
    lifecycle,
    config.trustedProxyCidrs,
    cors?.decorate,
    requestLogMode,
  );
  const healthDb = config.healthDatabaseUrl
    ? createDatabase(config.healthDatabaseUrl, 1)
    : ownsDb
      ? createDatabase(config.databaseUrl, 1)
      : db;
  const ownsHealthDb = healthDb !== db;
  const healthStore = createChannelHealthStore(healthDb);
  const nodeId = crypto.randomUUID();
  const healthCollector = createChannelHealthCollector({
    store: healthStore,
    nodeId,
    flushIntervalMs: config.channelHealthFlushMs,
  });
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
        if (id && route.enabled && snap.channels.get(route.channel_id)?.state === "ACTIVE")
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

  let ledgerRef: ReturnType<typeof createLedgerEngine> | null = null;
  let lastAppliedEpoch: number | undefined;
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
        if (lastAppliedEpoch !== undefined && snap.epoch > lastAppliedEpoch) {
          ledgerRef?.invalidateFastCaches();
        }
        lastAppliedEpoch = snap.epoch;
      },
    },
  );

  let clusterRef: ClusterCoordinator | null = null;
  const routeQuarantine = createRouteQuarantine(
    db,
    (channelId) => {
      clusterRef?.publishCircuitEvent({
        channel_id: channelId,
        state: "CLOSED",
        circuit_id: null,
        issued_at_ms: Date.now(),
        open_duration_ms: 0,
        cooldown_duration_ms: 0,
        track: "route_quarantine_changed",
      });
    },
    ({ channelId, routeId, operation, scope, reason, recovered }) => {
      const eventType = recovered
        ? "CIRCUIT_SLOW_START"
        : reason === "auth_error"
          ? "AUTH_QUARANTINE"
          : reason === "upstream_quota_depleted"
            ? "QUOTA_QUARANTINE"
            : "CIRCUIT_OPEN";
      healthCollector.recordEvent({
        channel_id: channelId,
        event_type: eventType,
        severity: recovered ? "info" : "critical",
        reason: recovered ? "route_execution_verified" : reason,
        detail: {
          route_id: routeId,
          operation,
          scope,
          ...(recovered ? { slow_start_window_ms: 60_000 } : {}),
        },
      });
    },
  );
  const externalOnStateChange = options.routerOptions?.onStateChange;
  const router = new SmartRouter({
    slowStartWindowMs: 60_000,
    ...options.routerOptions,
    onStateChange(event) {
      externalOnStateChange?.(event);
      clusterRef?.publishCircuitEvent(event);
      healthCollector.recordCircuitTransition(event);
    },
  });

  const legacyImports = new Set<Promise<void>>();
  function importLegacyIsolation(event: import("@gateway/runtime").CircuitTransition) {
    if (event.track !== "auth_quarantine" && event.track !== "quota_quarantine") return;
    const track = event.track;
    const deadline =
      event.expires_at_epoch_ms ??
      event.issued_at_ms + Math.max(event.open_duration_ms, event.cooldown_duration_ms);
    const remaining = deadline - Date.now();
    if (remaining <= 0 || !snapshot.isLoaded()) return;
    const target = recoveryTargets(snapshot.get(), event.channel_id, true).next().value;
    if (!target) return;
    const pending = routeQuarantine
      .importLegacy(
        target,
        track === "auth_quarantine" ? "auth_error" : "upstream_quota_depleted",
        remaining,
        event.issued_at_ms,
      )
      .then(() => {
        router.clearCooldown(event.channel_id, track);
      })
      .finally(() => {
        legacyImports.delete(pending);
      });
    legacyImports.add(pending);
    void pending.catch(() => undefined);
  }

  const cluster = new ClusterCoordinator({
    nodeId,
    ...(config.redisUrl ? { redisUrl: config.redisUrl } : {}),
    ...(config.redisNamespace ? { namespace: config.redisNamespace } : {}),
    ...(config.redisSentinel ? { sentinel: config.redisSentinel } : {}),
    onCircuitEvent(event) {
      if (event.track === "route_quarantine_changed") {
        void routeQuarantine.refresh().catch(() => undefined);
        return;
      }
      router.applyRemoteEvent(event);
      importLegacyIsolation(event);
    },
    onSupplierFundingEvent: healthCollector.recordSupplierFunding,
    onActiveHealthReplay(events) {
      router.applyActiveAnomalySnapshot(events);
      for (const event of events) importLegacyIsolation(event);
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
    maxBatchConcurrency: Math.min(4, Math.max(1, Math.floor(config.dbMaxConnections / 4))),
    ...(config.walletLeaseIdleReleaseMs === undefined
      ? {}
      : { walletLeaseIdleReleaseMs: config.walletLeaseIdleReleaseMs }),
    ...(config.ledgerReservationMode === undefined
      ? {}
      : { reservationMode: config.ledgerReservationMode }),
    ...(config.leasedFastMinHeadroomMultiplier === undefined
      ? {}
      : { leasedFastMinHeadroomMultiplier: config.leasedFastMinHeadroomMultiplier }),
    ...(config.outboxCoalescingMode === undefined
      ? {}
      : { outboxCoalescingMode: config.outboxCoalescingMode }),
    compactSettlementEvidence: requestLogMode === "errors_only",
    nodeId: cluster.nodeId,
    onLeaseRenewalFailure() {
      metrics.leaseRenewalFailures++;
    },
  });
  ledgerRef = ledger;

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
    tokenizerBounds: createTokenizerBoundStore(
      db,
      Math.max(1, Math.floor(config.dbMaxConnections / 4)),
    ),
    snapshot,
    ledger,
    asyncTasks,
    router,
    routeQuarantine,
    cluster,
    transport,
    vertexTokens,
    pluginEngine,
    wasmExecutor: providerWasmExecutor,
    getTokenizerExecutor,
    lifecycle,
    metrics,
    healthCollector,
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
    metrics,
    recordInferenceRequest: requestLogs.record,
    cluster,
    transport,
    vertexTokens,
    lifecycle,
    state: proxyState,
  };

  const publicApp = new Hono();
  publicApp.use("*", publicRequestLogMiddleware(logPublicRequest));
  if (cors) {
    publicApp.use("*", async (c, next) => {
      const req = c.req.raw;
      if (req.method === "OPTIONS") return cors.preflight(req);
      await next();
      c.res = cors.decorate(req, c.res);
    });
  }

  publicApp.get("/livez", (c) => c.json({ status: "ok" }));

  let databaseProbe: Promise<string> | undefined;
  let databaseReadiness: { status: string; expiresAt: number } | undefined;

  function localReadinessFailure(): string | undefined {
    if (snapshot.isDiverged()) {
      return "config_diverged";
    }
    if (!lifecycle.accepting || !snapshot.isFresh() || !routeQuarantine.isFresh()) {
      return "not_ready";
    }
    if (config.redisUrl && !cluster.isRedisConnected()) {
      return "rate_limit_unavailable";
    }
  }

  async function probeDatabase(): Promise<string> {
    try {
      const [database] = await snapshotDb`SELECT NOT pg_is_in_recovery()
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
      ...healthCollector.metrics(),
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
    logPublicRequest,
    cors,
  );

  const runBackgroundChannelProbes = createBackgroundChannelProbes({
    db,
    config,
    snapshot,
    transport,
    vertexTokens,
    router,
    healthCollector,
    accountingObservations,
    routeQuarantine,
    wasmExecutor: providerWasmExecutor,
  });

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
    healthStore,
    healthCollector,
    runBackgroundChannelProbes,
    routeQuarantine,
    state: proxyState,
  });

  let nodeHealthTimer: ReturnType<typeof setInterval> | undefined;
  const workerDb =
    config.mode === "all-in-one" && config.workerDatabaseUrl
      ? createDatabase(config.workerDatabaseUrl, config.workerDbMaxConnections ?? 8)
      : db;
  const worker =
    config.mode === "all-in-one"
      ? createWorkerRunner({
          db: workerDb,
          ...(config.businessWebhookUrl ? { businessWebhookUrl: config.businessWebhookUrl } : {}),
          ...(config.businessWebhookToken
            ? { businessWebhookToken: config.businessWebhookToken }
            : {}),
          probeChannels: runBackgroundChannelProbes,
          healthDb: workerDb === db ? healthDb : workerDb,
          channelHealthRetentionDays: config.channelHealthRetentionDays ?? 30,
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
    healthStore,
    healthCollector,
    metricsResponse,
    publicApp,
    fetchPublic: fetchInference,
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
      if (healthDb !== db) await assertSchemaVersion(healthDb);
      if (workerDb !== db) {
        await assertSchemaVersion(workerDb);
        await assertServiceRole(workerDb, "stg_worker");
      }
      if (config.requireDbRoles) {
        await Promise.all([
          assertServiceRole(db, "stg_data"),
          assertServiceRole(controlDb, "stg_control"),
        ]);
      }
      await snapshot.load();
      await routeQuarantine.start();
      await cluster.start();
      await Promise.all(legacyImports);
      await snapshot.start();
      healthCollector.start();
      const reportMs = config.nodeHealthReportMs ?? 5_000;
      if (reportMs > 0) {
        nodeHealthTimer = setInterval(() => {
          if (cluster.isRedisConnected()) {
            void cluster.reportNodeChannelHealth(router.snapshot());
          }
        }, reportMs);
        nodeHealthTimer.unref();
      }
      if (worker) await worker.start();
      pressure?.start();
    },

    async close(drainMs = 5000): Promise<void> {
      pressure?.stop();
      if (nodeHealthTimer) {
        clearInterval(nodeHealthTimer);
        nodeHealthTimer = undefined;
      }
      const draining = lifecycle.drain(drainMs);
      await draining;
      if (worker) await worker.stop();
      if (workerDb !== db) await workerDb.close();
      await traceQueue?.close();
      await healthCollector.drain(drainMs);
      await requestLogs.drain(drainMs);
      await requestLogDb?.close();
      if (ownsHealthDb) await healthDb.close();
      proxyState.close();
      await snapshot.stop();
      await ledger.drain();
      if (controlDb !== db) {
        await controlLedger.drain();
        await controlDb.close();
      }
      await cluster.close();
      await Promise.allSettled(legacyImports);
      await routeQuarantine.close();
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
