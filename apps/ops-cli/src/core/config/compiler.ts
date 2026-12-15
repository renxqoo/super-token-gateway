import { join } from "node:path";
import { geminiModelRoutePrefixes, publicInferencePaths } from "@gateway/contracts";
import type { ReleasePlatform } from "../release/manifest.ts";
import { sha256Bytes } from "../release/signing.ts";
import type { StgPaths } from "../state/store.ts";
import type { StgConfig } from "./schema.ts";
import { buildInternalAuthCredentials, type StgSecrets } from "./secrets.ts";

export type RenderedFile = {
  path: string;
  content: string;
  mode: number;
  ownerGroup?: string;
  component: "gateway" | "worker" | "console-api" | "caddy" | "monitoring";
  sha256: string;
};

export type CompiledDesiredState = {
  files: RenderedFile[];
};

export function encodePgUrl(params: {
  user: string;
  password?: string;
  host: string;
  port: number;
  database: string;
  sslmode: "disable" | "require" | "verify-full";
  caCert?: string;
}): string {
  const hostPart =
    params.host.includes(":") && !params.host.startsWith("[") ? `[${params.host}]` : params.host;
  const query = new URLSearchParams();
  if (params.sslmode !== "disable") {
    query.set("sslmode", params.sslmode);
  }
  if (params.caCert) {
    query.set("sslrootcert", params.caCert);
  }
  const qs = query.toString();
  const auth =
    params.password !== undefined && params.password.length > 0
      ? `${encodeURIComponent(params.user)}:${encodeURIComponent(params.password)}`
      : encodeURIComponent(params.user);
  return `postgres://${auth}@${hostPart}:${params.port}/${encodeURIComponent(params.database)}${qs ? `?${qs}` : ""}`;
}

function encodeRedisUrl(config: StgConfig, secrets: StgSecrets): string | undefined {
  if (config.redis.mode === "disabled") return undefined;
  const scheme = config.redis.tls ? "rediss" : "redis";
  const auth = secrets.redis_password ? `:${encodeURIComponent(secrets.redis_password)}@` : "";
  const hostPart =
    config.redis.host.includes(":") && !config.redis.host.startsWith("[")
      ? `[${config.redis.host}]`
      : config.redis.host;
  return `${scheme}://${auth}${hostPart}:${config.redis.port}`;
}

function formatEnvValue(raw: string): string {
  const singleLine = raw.replaceAll("\r\n", "\n").replaceAll("\n", "\\n");
  if (!/[\s"'$`\\#;]/.test(singleLine)) {
    return singleLine;
  }
  if (!singleLine.includes("'")) {
    return `'${singleLine}'`;
  }
  const escaped = singleLine
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("$", "\\$")
    .replaceAll("`", "\\`");
  return `"${escaped}"`;
}

function formatEnvFile(entries: Record<string, string | undefined>): string {
  return (
    Object.entries(entries)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${key}=${formatEnvValue(value!)}`)
      .join("\n") + "\n"
  );
}

function renderSiteAddress(domain: string, tlsMode: StgConfig["proxy"]["tls_mode"]): string {
  if (tlsMode === "http") return `http://${domain}`;
  return domain;
}

function renderTlsDirective(proxy: StgConfig["proxy"]): string {
  if (proxy.tls_mode === "internal") return "\ttls internal\n";
  if (proxy.tls_mode === "custom" && proxy.tls_cert_file && proxy.tls_key_file) {
    return `\ttls ${proxy.tls_cert_file} ${proxy.tls_key_file}\n`;
  }
  return "";
}

export function renderCaddyfile(config: StgConfig, paths: StgPaths, maintenance = false): string {
  const blocks: string[] = [];
  const tlsLine = renderTlsDirective(config.proxy);
  const gatewayUpstreams = Array.from(
    { length: config.gateway.replicas },
    (_, i) => `127.0.0.1:${config.gateway.port + i * 2}`,
  ).join(" ");
  const consoleClientUpstreams = Array.from(
    { length: config.console.replicas },
    (_, i) => `127.0.0.1:${config.console.port + i * 2}`,
  ).join(" ");
  const consoleAdminUpstreams = Array.from(
    { length: config.console.replicas },
    (_, i) => `127.0.0.1:${config.console.admin_port + i * 2}`,
  ).join(" ");

  if (config.gateway.enabled) {
    const postPaths = [
      ...Object.values(publicInferencePaths),
      "/v1/messages/count_tokens",
      "/v1/responses/input_tokens",
    ]
      .map((p) => `'${p}'`)
      .join(", ");
    const geminiGlobs = geminiModelRoutePrefixes.map((p) => `'${p}*'`).join(", ");
    const getMetadataPaths = [
      "'/v1/models'",
      "'/v1/models/*'",
      "'/v1/videos'",
      "'/v1/key'",
      "'/v1/auth/key'",
      "'/v1/credits'",
      "'/v1/generation'",
      "'/v1/generations/*'",
    ].join(", ");
    const apiBody = maintenance
      ? `\thandle {\n\t\theader Retry-After "30"\n\t\trespond "Gateway maintenance in progress" 503\n\t}\n`
      : `\t@public_api <<CEL
\t\t(method('GET') && (path(${getMetadataPaths}) || path_regexp('^/v1/videos/[^/]+$')))
\t\t|| (method('POST') && (
\t\t\tpath(${postPaths}, ${geminiGlobs})
\t\t\t|| path_regexp('^/v1/videos/[^/]+/cancel$')
\t\t))
\t\t|| (method('OPTIONS') && (
\t\t\tpath(${postPaths}, ${geminiGlobs}, ${getMetadataPaths})
\t\t\t|| path_regexp('^/v1/videos/[^/]+(?:/cancel)?$')
\t\t))
\t\tCEL

\t@health {
\t\tmethod GET
\t\tpath /livez /readyz
\t}

\thandle @public_api {
\t\treverse_proxy ${gatewayUpstreams} {
\t\t\tlb_policy least_conn
\t\t\tlb_try_duration 5s
\t\t\tfail_duration 10s
\t\t\thealth_uri /readyz
\t\t\thealth_interval 5s
\t\t\tflush_interval -1
\t\t}
\t}

\thandle @health {
\t\treverse_proxy ${gatewayUpstreams} {
\t\t\tlb_policy round_robin
\t\t}
\t}

\thandle {
\t\trespond "Not found" 404
\t}
`;
    blocks.push(
      `${renderSiteAddress(config.domain.api, config.proxy.tls_mode)} {\n${tlsLine}${apiBody}}`,
    );
  }

  if (config.console.enabled && config.console.front_client_enabled) {
    const clientRoot = join(paths.optDir, "active", "front-client");
    const clientBody = maintenance
      ? `\thandle {\n\t\theader Retry-After "30"\n\t\trespond "Console maintenance in progress" 503\n\t}\n`
      : `\thandle /api/v1/* {
\t\treverse_proxy ${consoleClientUpstreams} {
\t\t\tlb_try_duration 5s
\t\t\tfail_duration 10s
\t\t\thealth_uri /readyz
\t\t\thealth_interval 5s
\t\t}
\t}
\thandle /livez {
\t\treverse_proxy ${consoleClientUpstreams}
\t}
\thandle /readyz {
\t\treverse_proxy ${consoleClientUpstreams}
\t}
${
  config.gateway.enabled
    ? `\thandle /v1/* {
\t\treverse_proxy ${gatewayUpstreams} {
\t\t\tlb_try_duration 5s
\t\t\tfail_duration 10s
\t\t\tflush_interval -1
\t\t}
\t}
\thandle /v1beta/* {
\t\treverse_proxy ${gatewayUpstreams} {
\t\t\tlb_try_duration 5s
\t\t\tfail_duration 10s
\t\t\tflush_interval -1
\t\t}
\t}
`
    : ""
}\thandle {
\t\troot * ${clientRoot}
\t\ttry_files {path} /index.html
\t\tfile_server
\t}
`;
    blocks.push(
      `${renderSiteAddress(config.domain.client, config.proxy.tls_mode)} {\n${tlsLine}${clientBody}}`,
    );
  }

  if (config.console.enabled && config.console.front_admin_enabled) {
    const adminRoot = join(paths.optDir, "active", "front-admin");
    const allowBlock =
      config.proxy.admin_allow_cidrs.length > 0
        ? `\t@denied not remote_ip ${config.proxy.admin_allow_cidrs.join(" ")}\n\thandle @denied {\n\t\trespond "Forbidden" 403\n\t}\n`
        : "";
    const adminBody = maintenance
      ? `\thandle {\n\t\theader Retry-After "30"\n\t\trespond "Admin maintenance in progress" 503\n\t}\n`
      : `${allowBlock}\thandle /internal/* {
\t\trespond "Not found" 404
\t}
\thandle /metrics {
\t\trespond "Not found" 404
\t}
\thandle /admin/v1/* {
\t\treverse_proxy ${consoleAdminUpstreams} {
\t\t\tlb_try_duration 5s
\t\t\tfail_duration 10s
\t\t\thealth_uri /readyz
\t\t\thealth_interval 5s
\t\t}
\t}
\thandle {
\t\troot * ${adminRoot}
\t\ttry_files {path} /index.html
\t\tfile_server
\t}
`;
    blocks.push(
      `${renderSiteAddress(config.domain.admin, config.proxy.tls_mode)} {\n${tlsLine}${adminBody}}`,
    );
  }

  return `${blocks.join("\n\n")}\n`;
}

function resolveGatewayMode(config: StgConfig): "gateway" | "all-in-one" {
  return config.profile === "production" || config.worker.enabled ? "gateway" : "all-in-one";
}

function renderGatewayUnit(paths: StgPaths, config: StgConfig): string {
  const modeFlag = resolveGatewayMode(config);
  return `[Unit]
Description=Super Token Gateway Node %i
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
Type=simple
User=stg-gateway
Group=stg-gateway
WorkingDirectory=${join(paths.optDir, "active", "gateway")}
Environment=BUN_CONFIG_MAX_HTTP_REQUESTS=4096
EnvironmentFile=${join(paths.etcDir, "rendered", "gateway-%i.env")}
ExecStart=${join(paths.optDir, "active", "gateway", "bin", "stg-gateway")} --mode=${modeFlag}
Restart=always
RestartSec=2
LimitNOFILE=65536
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
`;
}

function renderWorkerUnit(paths: StgPaths): string {
  return `[Unit]
Description=Super Token Gateway Ledger Worker
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
Type=simple
User=stg-worker
Group=stg-worker
WorkingDirectory=${join(paths.optDir, "active", "worker")}
EnvironmentFile=${join(paths.etcDir, "rendered", "worker.env")}
ExecStart=${join(paths.optDir, "active", "worker", "bin", "stg-worker")}
Restart=always
RestartSec=2
LimitNOFILE=16384
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
`;
}

function renderConsoleUnit(paths: StgPaths): string {
  return `[Unit]
Description=Super Token Gateway Console API %i
After=network-online.target
Wants=network-online.target

[Service]
Type=exec
User=stg-console
Group=stg-console
WorkingDirectory=${join(paths.optDir, "active", "console-api")}
EnvironmentFile=${join(paths.etcDir, "rendered", "console-%i.env")}
ExecStart=${join(paths.optDir, "active", "console-api", "bin", "stg-console-api")}
Restart=on-failure
RestartSec=2
TimeoutStopSec=15
LimitNOFILE=16384
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
`;
}

function renderPrometheusConfig(config: StgConfig): string {
  const gatewayTargets = Array.from(
    { length: config.gateway.replicas },
    (_, i) => `127.0.0.1:${config.gateway.internal_port + i * 2}`,
  );
  const consoleTargets = Array.from(
    { length: config.console.replicas },
    (_, i) => `127.0.0.1:${config.console.admin_port + i * 2}`,
  );
  const lines = ["global:", "  scrape_interval: 15s", "scrape_configs:"];
  if (config.gateway.enabled) {
    lines.push(
      "  - job_name: stg-gateway",
      "    static_configs:",
      `      - targets: ${JSON.stringify(gatewayTargets)}`,
    );
  }
  if (config.worker.enabled) {
    lines.push(
      "  - job_name: stg-worker",
      "    static_configs:",
      `      - targets: ["127.0.0.1:${config.worker.health_port}"]`,
    );
  }
  if (config.console.enabled) {
    lines.push(
      "  - job_name: stg-console-api",
      "    static_configs:",
      `      - targets: ${JSON.stringify(consoleTargets)}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export function compileDesiredState(
  config: StgConfig,
  secrets: StgSecrets,
  paths: StgPaths,
  options?: { targetPlatform?: ReleasePlatform },
): CompiledDesiredState {
  const files: RenderedFile[] = [];
  const pushFile = (
    path: string,
    content: string,
    mode: number,
    component: RenderedFile["component"],
    ownerGroup?: string,
  ) => {
    files.push({
      path,
      content,
      mode,
      ...(ownerGroup ? { ownerGroup } : {}),
      component,
      sha256: sha256Bytes(content),
    });
  };

  const renderedDir = join(paths.etcDir, "rendered");
  const nodeEnv = config.profile === "production" ? "production" : "development";
  const redisUrl = encodeRedisUrl(config, secrets);
  const workerDbUrl = encodePgUrl({
    user: "stg_worker_login",
    password: secrets.postgres_worker_password,
    host: config.postgres.host,
    port: config.postgres.port,
    database: config.postgres.ledger_db,
    sslmode: config.postgres.sslmode,
    ...(config.postgres.ca_cert ? { caCert: config.postgres.ca_cert } : {}),
  });
  const internalAuthPath = join(renderedDir, "internal-auth.json");
  const publicScheme = config.proxy.tls_mode === "http" ? "http" : "https";
  const gatewayPublicUrl = `${publicScheme}://${config.domain.api}`;
  const consolePublicUrl = `${publicScheme}://${config.domain.client}`;
  const adminPublicUrl = `${publicScheme}://${config.domain.admin}`;
  const gatewayInternalUrl =
    config.console.gateway_internal_url ?? `http://127.0.0.1:${config.gateway.internal_port}`;

  if (config.gateway.enabled) {
    pushFile(
      internalAuthPath,
      `${JSON.stringify(buildInternalAuthCredentials(secrets), null, 2)}\n`,
      0o640,
      "gateway",
      "stg-gateway",
    );
    const dataDbUrl = encodePgUrl({
      user: "stg_gateway_login",
      password: secrets.postgres_gateway_password,
      host: config.postgres.host,
      port: config.postgres.port,
      database: config.postgres.ledger_db,
      sslmode: config.postgres.sslmode,
      ...(config.postgres.ca_cert ? { caCert: config.postgres.ca_cert } : {}),
    });
    const controlDbUrl = encodePgUrl({
      user: "stg_control_login",
      password: secrets.postgres_control_password,
      host: config.postgres.host,
      port: config.postgres.port,
      database: config.postgres.ledger_db,
      sslmode: config.postgres.sslmode,
      ...(config.postgres.ca_cert ? { caCert: config.postgres.ca_cert } : {}),
    });
    const targetPlatform = options?.targetPlatform ?? "linux-amd64";
    const wasmtimeLib = join(
      paths.optDir,
      "active",
      "gateway",
      "native",
      targetPlatform.startsWith("darwin")
        ? "libstg_plugin_wasmtime.dylib"
        : "libstg_plugin_wasmtime.so",
    );

    for (let i = 0; i < config.gateway.replicas; i++) {
      const idx = i + 1;
      const envText = formatEnvFile({
        NODE_ENV: nodeEnv,
        TZ: "UTC",
        GATEWAY_MODE: resolveGatewayMode(config),
        GATEWAY_HOST: "127.0.0.1",
        GATEWAY_PORT: String(config.gateway.port + i * 2),
        INTERNAL_HOST: "127.0.0.1",
        INTERNAL_PORT: String(config.gateway.internal_port + i * 2),
        DATABASE_URL: dataDbUrl,
        ...(resolveGatewayMode(config) === "all-in-one"
          ? { WORKER_DATABASE_URL: workerDbUrl, WORKER_DB_MAX: String(config.worker.db_max) }
          : {}),
        INTERNAL_DATABASE_URL: controlDbUrl,
        DB_MAX_CONNECTIONS: String(config.gateway.db_max_connections),
        INTERNAL_DB_MAX_CONNECTIONS: String(config.gateway.internal_db_max_connections),
        ...(redisUrl ? { REDIS_URL: redisUrl, REDIS_NAMESPACE: config.redis.namespace } : {}),
        ...(config.redis.mode === "sentinel"
          ? {
              REDIS_SENTINEL_URLS: config.redis.sentinel_urls.join(","),
              REDIS_SENTINEL_MASTER: config.redis.sentinel_master,
            }
          : {}),
        ACCESS_LOG: String(config.gateway.access_log),
        KEY_PEPPER: secrets.key_pepper,
        ENCRYPTION_KEY: secrets.encryption_key,
        INTERNAL_AUTH_FILE: internalAuthPath,
        PLUGIN_SIGNING_PUBLIC_KEY_PEM: secrets.plugin_signing_public_key_pem,
        STG_WASMTIME_LIB: wasmtimeLib,
        ALLOW_PRIVATE_UPSTREAMS: String(config.gateway.allow_private_upstreams),
        ...(config.gateway.private_upstream_cidrs.length > 0
          ? { PRIVATE_UPSTREAM_CIDRS: config.gateway.private_upstream_cidrs.join(",") }
          : {}),
        TRUSTED_PROXY_CIDRS: config.proxy.trusted_proxy_cidrs.join(","),
        ...(config.gateway.public_cors_origins.length > 0
          ? { PUBLIC_CORS_ORIGINS: config.gateway.public_cors_origins.join(",") }
          : {}),
        MAX_IN_FLIGHT: String(config.gateway.max_in_flight),
      });
      pushFile(join(renderedDir, `gateway-${idx}.env`), envText, 0o640, "gateway", "stg-gateway");
    }
    pushFile(
      join(paths.systemdDir, "stg-gateway@.service"),
      renderGatewayUnit(paths, config),
      0o644,
      "gateway",
    );
  }

  if (config.worker.enabled) {
    const envText = formatEnvFile({
      NODE_ENV: nodeEnv,
      TZ: "UTC",
      DATABASE_URL: workerDbUrl,
      WORKER_DB_MAX: String(config.worker.db_max),
      WORKER_SWEEP_MS: String(config.worker.sweep_ms),
      WORKER_MAINTENANCE_MS: String(config.worker.maintenance_ms),
      WORKER_OUTBOX_MS: String(config.worker.outbox_ms),
      WORKER_MONITOR_MS: String(config.worker.monitor_ms),
      WORKER_HEALTH_HOST: "127.0.0.1",
      WORKER_HEALTH_PORT: String(config.worker.health_port),
      GATEWAY_INTERNAL_URL: gatewayInternalUrl,
      GATEWAY_OPS_TOKEN: secrets.gateway_worker_ops_token,
    });
    pushFile(join(renderedDir, "worker.env"), envText, 0o640, "worker", "stg-worker");
    pushFile(
      join(paths.systemdDir, "stg-worker.service"),
      renderWorkerUnit(paths),
      0o644,
      "worker",
    );
  }

  if (config.console.enabled) {
    const consoleDbUrl = encodePgUrl({
      user: "stg_console_login",
      password: secrets.postgres_console_password,
      host: config.postgres.host,
      port: config.postgres.port,
      database: config.postgres.console_db,
      sslmode: config.postgres.sslmode,
      ...(config.postgres.ca_cert ? { caCert: config.postgres.ca_cert } : {}),
    });
    for (let i = 0; i < config.console.replicas; i++) {
      const idx = i + 1;
      const envText = formatEnvFile({
        NODE_ENV: nodeEnv,
        TZ: "UTC",
        CONSOLE_HOST: "127.0.0.1",
        CONSOLE_PORT: String(config.console.port + i * 2),
        CONSOLE_ADMIN_HOST: "127.0.0.1",
        CONSOLE_ADMIN_PORT: String(config.console.admin_port + i * 2),
        CONSOLE_DATABASE_URL: consoleDbUrl,
        CONSOLE_DB_MAX_CONNECTIONS: String(config.console.db_max_connections),
        CONSOLE_REGISTRATION_SIGNING_SECRET: secrets.console_registration_signing_secret,
        CONSOLE_SELF_SERVICE_BILLING_UNIT: config.console.self_service_billing_unit,
        CONSOLE_PUBLIC_URL: consolePublicUrl,
        GATEWAY_INTERNAL_URL: gatewayInternalUrl,
        GATEWAY_PUBLIC_URL: gatewayPublicUrl,
        GATEWAY_OPS_TOKEN: secrets.gateway_console_ops_token,
        GATEWAY_CATALOG_TOKEN: secrets.gateway_console_catalog_token,
        GATEWAY_SECURITY_TOKEN: secrets.gateway_console_security_token,
        GATEWAY_FINANCE_TOKEN: secrets.gateway_console_finance_token,
        GATEWAY_AUDITOR_TOKEN: secrets.gateway_console_auditor_token,
        GATEWAY_EVENTS_TOKEN: secrets.gateway_console_events_token,
        OUTBOX_WEBHOOK_TOKEN: secrets.outbox_webhook_token,
        OUTBOX_CONSUMER_NAME: "console_api",
        CONSOLE_OUTBOX_PULL_INTERVAL_MS: String(config.console.outbox_pull_interval_ms),
        CONSOLE_RECONCILE_INTERVAL_MS: String(config.console.reconcile_interval_ms),
        CONSOLE_TRUSTED_PROXY_CIDRS: config.proxy.trusted_proxy_cidrs.join(","),
        CONSOLE_CLIENT_CORS_ORIGINS: consolePublicUrl,
        CONSOLE_ADMIN_CORS_ORIGINS: adminPublicUrl,
        ...(config.console.bootstrap_admin_email && secrets.bootstrap_admin_token
          ? {
              BOOTSTRAP_ADMIN_EMAIL: config.console.bootstrap_admin_email,
              BOOTSTRAP_ADMIN_TOKEN: secrets.bootstrap_admin_token,
            }
          : {}),
        ...(config.console.mail_url &&
        config.console.mail_from &&
        secrets.console_mail_token &&
        secrets.console_mail_encryption_key &&
        publicScheme === "https"
          ? {
              CONSOLE_MAIL_URL: config.console.mail_url,
              CONSOLE_MAIL_FROM: config.console.mail_from,
              CONSOLE_MAIL_TOKEN: secrets.console_mail_token,
              CONSOLE_MAIL_ENCRYPTION_KEY: secrets.console_mail_encryption_key,
            }
          : {}),
        ...(config.console.points_checkout_url && secrets.console_points_payment_token
          ? {
              CONSOLE_POINTS_CHECKOUT_URL: config.console.points_checkout_url,
              CONSOLE_POINTS_PAYMENT_TOKEN: secrets.console_points_payment_token,
            }
          : {}),
      });
      pushFile(
        join(renderedDir, `console-${idx}.env`),
        envText,
        0o640,
        "console-api",
        "stg-console",
      );
    }
    pushFile(
      join(paths.systemdDir, "stg-console-api@.service"),
      renderConsoleUnit(paths),
      0o644,
      "console-api",
    );
  }

  if (config.proxy.enabled) {
    const caddyContent = renderCaddyfile(config, paths, false);
    pushFile(join(renderedDir, "Caddyfile"), caddyContent, 0o644, "caddy");
    pushFile(paths.caddyConfigPath, caddyContent, 0o644, "caddy");
  }

  if (config.monitoring.enabled) {
    pushFile(
      join(renderedDir, "monitoring", "prometheus.yml"),
      renderPrometheusConfig(config),
      0o644,
      "monitoring",
    );
  }

  return { files };
}
