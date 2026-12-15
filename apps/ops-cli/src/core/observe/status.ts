import { join } from "node:path";
import type { StgConfig } from "../config/schema.ts";
import { validateConfigAndSecretsCompatibility, type StgSecrets } from "../config/secrets.ts";
import type { HostExecutor } from "../host/executor.ts";
import { commandExists, probeHostEnvironment, probeTcpPort } from "../host/probe.ts";
import { compareVersions } from "../release/manifest.ts";
import { queryLiveSchemaVersions } from "../services/db.ts";
import { queryUnitStatus, unitsForConfig } from "../services/systemd.ts";
import type { DeploymentStore, StgPaths } from "../state/store.ts";
import { createBillingClient } from "./billing.ts";

export type ServiceHealthRow = {
  name: string;
  status: string;
  port: number | null;
  version: string | null;
  flavor: string | null;
  detail?: string;
};

export type ClusterStatusReport = {
  environment: string;
  currentVersion: string | null;
  currentFlavor: string | null;
  latestVersion: string | null;
  updatesAvailable: number;
  services: ServiceHealthRow[];
  metrics: {
    inFlight: number | null;
    errorRatePercent: number | null;
    pendingHolds: number | null;
    conservationOk: boolean | null;
  };
};

function parsePrometheusGauge(metricsText: string, metricName: string): number | null {
  const regex = new RegExp(`^${metricName}(?:\\{[^}]*\\})?\\s+([0-9.eE+-]+)$`, "m");
  const match = regex.exec(metricsText);
  if (!match) return null;
  const val = Number(match[1]);
  return Number.isFinite(val) ? val : null;
}

function sumPrometheusCounter(metricsText: string, pattern: RegExp): number {
  let sum = 0;
  for (const line of metricsText.split(/\r?\n/)) {
    if (line.startsWith("#") || !pattern.test(line)) continue;
    const parts = line.trim().split(/\s+/);
    const val = Number(parts.at(-1));
    if (Number.isFinite(val)) sum += val;
  }
  return sum;
}

export function aggregateGatewayMetrics(metricsBodies: readonly string[]): {
  inFlight: number | null;
  errorRatePercent: number | null;
} {
  if (metricsBodies.length === 0) {
    return { inFlight: null, errorRatePercent: null };
  }
  let inFlightSum = 0;
  let hasInFlight = false;
  let totalSum = 0;
  let errorSum = 0;

  for (const body of metricsBodies) {
    const replicaInFlight = parsePrometheusGauge(body, "gateway_in_flight");
    if (replicaInFlight !== null) {
      inFlightSum += replicaInFlight;
      hasInFlight = true;
    }
    const httpTotal = sumPrometheusCounter(body, /^gateway_http_requests_total\{/);
    const reqTotal = sumPrometheusCounter(body, /^gateway_requests_total(?:\s|\{)/);
    totalSum += httpTotal > 0 ? httpTotal : reqTotal;
    errorSum += sumPrometheusCounter(body, /^gateway_http_requests_total\{[^}]*status_class="5xx"/);
  }

  return {
    inFlight: hasInFlight ? inFlightSum : null,
    errorRatePercent: totalSum > 0 ? Number(((errorSum / totalSum) * 100).toFixed(2)) : 0,
  };
}

export function parseSentinelEndpoints(
  urls: readonly string[],
): Array<{ host: string; port: number }> {
  const endpoints: Array<{ host: string; port: number }> = [];
  for (const raw of urls) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed.includes("://") ? trimmed : `redis://${trimmed}`);
      const host = parsed.hostname.replace(/^\[|\]$/g, "");
      const port = parsed.port ? Number(parsed.port) : 26379;
      if (host && Number.isInteger(port) && port >= 1 && port <= 65535) {
        endpoints.push({ host, port });
      }
    } catch {
      continue;
    }
  }
  return endpoints;
}

async function probeRedisHealth(
  host: HostExecutor,
  config: StgConfig,
): Promise<{ ok: boolean; port: number | null; detail?: string }> {
  if (config.redis.mode === "sentinel") {
    const endpoints = parseSentinelEndpoints(config.redis.sentinel_urls);
    if (endpoints.length === 0) {
      return { ok: false, port: null, detail: "no valid sentinel endpoints" };
    }
    const results = await Promise.all(endpoints.map((ep) => probeTcpPort(host, ep.host, ep.port)));
    const reachable = results.filter(Boolean).length;
    return {
      ok: reachable > 0,
      port: endpoints[0]?.port ?? null,
      detail: `${reachable}/${endpoints.length} sentinels`,
    };
  }
  const open = await probeTcpPort(host, config.redis.host, config.redis.port);
  return { ok: open, port: config.redis.port };
}

export async function collectClusterStatus(params: {
  host: HostExecutor;
  config: StgConfig;
  secrets: StgSecrets;
  store: DeploymentStore;
  latestVersion?: string | null;
}): Promise<ClusterStatusReport> {
  const current = params.store.getCurrentGeneration();
  const services: ServiceHealthRow[] = [];
  let inFlight: number | null = null;
  let errorRatePercent: number | null = null;
  let pendingHolds: number | null = null;
  let conservationOk: boolean | null = null;

  if (params.config.gateway.enabled) {
    const gwMeta = current?.components.gateway;
    const metricsBodies: string[] = [];
    for (let i = 0; i < params.config.gateway.replicas; i++) {
      const port = params.config.gateway.port + i * 2;
      const internalPort = params.config.gateway.internal_port + i * 2;
      const gwProbe = await params.host.probeHttp(`http://127.0.0.1:${port}/readyz`, {
        timeoutMs: 2500,
      });
      let detail: string | undefined;
      if (gwProbe.ok) {
        try {
          const body = JSON.parse(gwProbe.body) as { wasm_runtime?: string; epoch?: number };
          detail = `epoch=${body.epoch ?? 0} wasm=${body.wasm_runtime ?? "none"}`;
        } catch {
          detail = "ready";
        }
      } else {
        detail = gwProbe.error ?? `HTTP ${gwProbe.status}`;
      }
      services.push({
        name: params.config.gateway.replicas === 1 ? "Gateway" : `Gateway #${i + 1}`,
        status: gwProbe.ok ? "Running" : "Degraded",
        port,
        version: gwMeta ? `v${gwMeta.version}` : null,
        flavor: gwMeta?.flavor ?? null,
        detail,
      });

      const metricsProbe = await params.host.probeHttp(`http://127.0.0.1:${internalPort}/metrics`, {
        timeoutMs: 2500,
      });
      if (metricsProbe.ok) {
        metricsBodies.push(metricsProbe.body);
      }
    }

    const aggregated = aggregateGatewayMetrics(metricsBodies);
    inFlight = aggregated.inFlight;
    errorRatePercent = aggregated.errorRatePercent;

    const billing = createBillingClient(params.host, params.config, params.secrets);
    const [consResult, holdsResult] = await Promise.allSettled([
      billing.checkConservation(),
      billing.listHolds(100, "HELD"),
    ]);
    if (consResult.status === "fulfilled") {
      const cons = consResult.value;
      if (cons.ok === false || cons.balanced === false || cons.conserved === false) {
        conservationOk = false;
      } else if (cons.ok === true || cons.balanced === true || cons.conserved === true) {
        conservationOk = true;
      }
    }
    if (holdsResult.status === "fulfilled") {
      const holds = holdsResult.value;
      if (typeof holds.total === "number" && Number.isFinite(holds.total)) {
        pendingHolds = holds.total;
      } else {
        const items = Array.isArray(holds.items)
          ? holds.items
          : Array.isArray(holds.holds)
            ? holds.holds
            : null;
        pendingHolds = items ? items.length : null;
      }
    }
  }

  if (params.config.worker.enabled) {
    const workerProbe = await params.host.probeHttp(
      `http://127.0.0.1:${params.config.worker.health_port}/readyz`,
      { timeoutMs: 2500 },
    );
    let state = workerProbe.ok ? "Running" : "Stopped";
    if (workerProbe.ok) {
      try {
        const body = JSON.parse(workerProbe.body) as { leader?: boolean };
        state = body.leader ? "Leader" : "Standby";
      } catch {
        state = "Running";
      }
    }
    const wMeta = current?.components.worker;
    services.push({
      name: "Worker",
      status: state,
      port: params.config.worker.health_port,
      version: wMeta ? `v${wMeta.version}` : null,
      flavor: wMeta?.flavor ?? null,
    });
  }

  if (params.config.console.enabled) {
    const cMeta = current?.components["console-api"];
    let anyConsoleHealthy = false;
    for (let i = 0; i < params.config.console.replicas; i++) {
      const port = params.config.console.port + i * 2;
      const conProbe = await params.host.probeHttp(`http://127.0.0.1:${port}/readyz`, {
        timeoutMs: 2500,
      });
      if (conProbe.ok) anyConsoleHealthy = true;
      services.push({
        name: params.config.console.replicas === 1 ? "Console API" : `Console API #${i + 1}`,
        status: conProbe.ok ? "Running" : "Degraded",
        port,
        version: cMeta ? `v${cMeta.version}` : null,
        flavor: cMeta?.flavor ?? null,
      });
    }
    if (params.config.console.front_admin_enabled) {
      const aMeta = current?.components["front-admin"];
      services.push({
        name: "Admin",
        status: anyConsoleHealthy ? "Running" : "Degraded",
        port: null,
        version: aMeta ? `v${aMeta.version}` : null,
        flavor: null,
      });
    }
    if (params.config.console.front_client_enabled) {
      const clMeta = current?.components["front-client"];
      services.push({
        name: "Client",
        status: anyConsoleHealthy ? "Running" : "Degraded",
        port: null,
        version: clMeta ? `v${clMeta.version}` : null,
        flavor: null,
      });
    }
  }

  const pgOpen = await probeTcpPort(
    params.host,
    params.config.postgres.host,
    params.config.postgres.port,
  );
  services.push({
    name: "PostgreSQL",
    status: pgOpen ? "Healthy" : "Unreachable",
    port: params.config.postgres.port,
    version: null,
    flavor: null,
  });

  if (params.config.redis.mode !== "disabled") {
    const redisHealth = await probeRedisHealth(params.host, params.config);
    services.push({
      name: params.config.redis.mode === "sentinel" ? "Redis Sentinel" : "Redis",
      status: redisHealth.ok ? "Healthy" : "Unreachable",
      port: redisHealth.port,
      version: null,
      flavor: null,
      ...(redisHealth.detail ? { detail: redisHealth.detail } : {}),
    });
  }

  const currentVersion = current ? `v${current.version}` : null;
  const latestVersion = params.latestVersion ?? null;
  let updatesAvailable = 0;
  if (currentVersion && latestVersion) {
    try {
      updatesAvailable = compareVersions(latestVersion, currentVersion) > 0 ? 1 : 0;
    } catch {
      updatesAvailable = currentVersion !== latestVersion ? 1 : 0;
    }
  }

  return {
    environment: params.config.profile === "production" ? "Production" : "Evaluation",
    currentVersion,
    currentFlavor: current?.flavor ?? null,
    latestVersion,
    updatesAvailable,
    services,
    metrics: {
      inFlight,
      errorRatePercent,
      pendingHolds,
      conservationOk,
    },
  };
}

export type DoctorCheckItem = {
  id: string;
  ok: boolean;
  severity: "info" | "warn" | "error";
  message: string;
  hint?: string;
};

export async function runSystemDoctor(params: {
  host: HostExecutor;
  paths: StgPaths;
  config: StgConfig | null;
  secrets: StgSecrets | null;
}): Promise<{ ok: boolean; checks: DoctorCheckItem[] }> {
  const checks: DoctorCheckItem[] = [];
  const env = await probeHostEnvironment(params.host);

  checks.push({
    id: "host.resources",
    ok: env.cpuCount >= 2 && env.totalMemoryMb >= 2048,
    severity: env.totalMemoryMb >= 2048 ? "info" : "warn",
    message: `Host ${env.platform}: ${env.cpuCount} CPU, ${env.totalMemoryMb} MB RAM (${env.freeMemoryMb} MB free)`,
    ...(env.totalMemoryMb < 2048
      ? { hint: "Production deployment recommends at least 4 GB RAM" }
      : {}),
  });

  checks.push({
    id: "host.timezone",
    ok: true,
    severity: env.timezone === "UTC" ? "info" : "warn",
    message: `Host timezone is ${env.timezone} (services enforce TZ=UTC)`,
  });

  checks.push({
    id: "host.systemd",
    ok: env.hasSystemd,
    severity: env.hasSystemd ? "info" : "warn",
    message: env.hasSystemd ? "systemd available" : "systemd not detected on this host",
  });

  checks.push({
    id: "host.caddy",
    ok: env.hasCaddy,
    severity: env.hasCaddy ? "info" : "warn",
    message: env.hasCaddy ? "caddy binary available" : "caddy not found on PATH",
    ...(!env.hasCaddy ? { hint: "Install Caddy for reverse proxy and automatic TLS" } : {}),
  });

  checks.push({
    id: "host.pg_tools",
    ok: env.hasPsql && env.hasPgDump,
    severity: env.hasPsql && env.hasPgDump ? "info" : "warn",
    message: `PostgreSQL CLI tools: psql=${env.hasPsql}, pg_dump=${env.hasPgDump}`,
    ...(!env.hasPsql || !env.hasPgDump
      ? { hint: "Install postgresql-client-17 for migrations, roles, and backups" }
      : {}),
  });

  if (!params.config || params.config.gateway.enabled) {
    const wasmtimeLib = join(
      params.paths.optDir,
      "active",
      "gateway",
      "native",
      env.platform.startsWith("darwin")
        ? "libstg_plugin_wasmtime.dylib"
        : "libstg_plugin_wasmtime.so",
    );
    const hasWasmtime = await params.host.exists(wasmtimeLib);
    checks.push({
      id: "release.wasmtime",
      ok: hasWasmtime,
      severity: hasWasmtime ? "info" : "warn",
      message: hasWasmtime
        ? `Wasmtime library present at ${wasmtimeLib}`
        : `Wasmtime library not staged yet at ${wasmtimeLib}`,
    });
  }

  if (params.config) {
    if (params.secrets) {
      const secretIssues = validateConfigAndSecretsCompatibility(params.config, params.secrets);
      checks.push({
        id: "config.secrets_compatibility",
        ok: secretIssues.length === 0,
        severity: secretIssues.length === 0 ? "info" : "error",
        message:
          secretIssues.length === 0
            ? "Configuration and secrets satisfy all runtime contracts"
            : secretIssues.map((i) => `${i.path}: ${i.message}`).join("; "),
      });
    }

    const pgReachable = await probeTcpPort(
      params.host,
      params.config.postgres.host,
      params.config.postgres.port,
    );
    checks.push({
      id: "postgres.connectivity",
      ok: pgReachable,
      severity: pgReachable ? "info" : "error",
      message: pgReachable
        ? `PostgreSQL reachable at ${params.config.postgres.host}:${params.config.postgres.port}`
        : `PostgreSQL unreachable at ${params.config.postgres.host}:${params.config.postgres.port}`,
    });

    if (params.config.redis.mode !== "disabled") {
      const redisHealth = await probeRedisHealth(params.host, params.config);
      checks.push({
        id: "redis.connectivity",
        ok: redisHealth.ok,
        severity: redisHealth.ok ? "info" : "error",
        message:
          params.config.redis.mode === "sentinel"
            ? `Redis Sentinel: ${redisHealth.detail ?? (redisHealth.ok ? "reachable" : "unreachable")}`
            : redisHealth.ok
              ? `Redis reachable at ${params.config.redis.host}:${params.config.redis.port}`
              : `Redis unreachable at ${params.config.redis.host}:${params.config.redis.port}`,
      });
    }

    if (params.secrets && pgReachable) {
      try {
        const schemas = await queryLiveSchemaVersions(params.host, params.config, params.secrets, {
          allowUninitialized: true,
        });
        const ledgerRequired = params.config.gateway.enabled || params.config.worker.enabled;
        const ledgerOk =
          !ledgerRequired || (schemas.gatewaySchema !== null && schemas.gatewaySchema > 0);
        const consoleOk =
          !params.config.console.enabled ||
          (schemas.consoleSchema !== null && schemas.consoleSchema > 0);
        checks.push({
          id: "postgres.schemas",
          ok: ledgerOk && consoleOk,
          severity: ledgerOk && consoleOk ? "info" : "warn",
          message: `Live schemas: gateway=${schemas.gatewaySchema ?? "disabled"}, console=${schemas.consoleSchema ?? "disabled"}`,
        });
      } catch (error) {
        checks.push({
          id: "postgres.schemas",
          ok: false,
          severity: "error",
          message: `Failed to query live PostgreSQL schema versions: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }

    if (await commandExists(params.host, "systemctl")) {
      const serviceUnits = unitsForConfig(params.config, "all").filter(
        (u) => u !== "caddy.service",
      );
      for (const unitName of serviceUnits) {
        const unit = await queryUnitStatus(params.host, unitName);
        checks.push({
          id: `systemd.${unitName}`,
          ok: unit.activeState === "active",
          severity: unit.activeState === "active" ? "info" : "warn",
          message: `${unitName} state=${unit.activeState}/${unit.subState}`,
        });
      }
    }
  } else {
    checks.push({
      id: "config.present",
      ok: false,
      severity: "warn",
      message: `No config.yaml found at ${join(params.paths.etcDir, "config.yaml")}`,
      hint: "Run `stg init` to initialize configuration",
    });
  }

  return {
    ok: !checks.some((c) => !c.ok && c.severity === "error"),
    checks,
  };
}
