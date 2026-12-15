import { isIP } from "node:net";
import { z } from "zod";
import { releaseFlavors, type ServiceComponent } from "../release/manifest.ts";

export const deploymentProfiles = ["production", "evaluation"] as const;
export type DeploymentProfile = (typeof deploymentProfiles)[number];

export const deploymentModes = ["standalone", "multi-node", "data-plane", "control-plane"] as const;
export type DeploymentMode = (typeof deploymentModes)[number];

function isValidHost(value: string): boolean {
  if (value.length === 0 || value.length > 255 || value.startsWith("-")) return false;
  if (/[\s{};"'`\\]/.test(value)) return false;
  if (value.includes(":")) {
    const inner = value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
    return inner.length > 0 && /^[0-9a-fA-F:]+$/.test(inner) && inner.includes(":");
  }
  return /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?))*$/.test(
    value,
  );
}

const hostSchema = z
  .string()
  .min(1)
  .max(255)
  .refine(isValidHost, "Must be a valid hostname, IPv4, or IPv6 address");
const safeFilePathSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (v) => !/[\s{};"'`\r\n\0]/.test(v),
    "Must be a valid file path without whitespace or control characters",
  );
const httpsUrlNoCredentialsSchema = z
  .string()
  .url()
  .refine((raw) => {
    try {
      const u = new URL(raw);
      return u.protocol === "https:" && !u.username && !u.password && !u.hash;
    } catch {
      return false;
    }
  }, "Must be an HTTPS URL without credentials or a fragment");
const portSchema = z.number().int().min(1).max(65535);
const cidrSchema = z.string().refine((value) => {
  const match = /^([a-fA-F0-9:.]+)\/(\d{1,3})$/.exec(value);
  if (!match) return false;
  const family = isIP(match[1]!);
  const width = family === 4 || /^::ffff:/i.test(match[1]!) ? 32 : 128;
  return family !== 0 && Number(match[2]) <= width;
}, "Must be a valid IPv4/IPv6 CIDR");

export const stgConfigSchema = z
  .strictObject({
    schema_version: z.literal(1).default(1),
    profile: z.enum(deploymentProfiles).default("production"),
    mode: z.enum(deploymentModes).default("standalone"),
    release: z
      .strictObject({
        repo: z
          .string()
          .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/)
          .default("renxqoo/super-token-gateway"),
        channel: z.enum(["stable", "prerelease"]).default("stable"),
        flavor: z.enum(releaseFlavors).default("aot"),
        mirror_url: z.string().url().optional(),
      })
      .default({
        repo: "renxqoo/super-token-gateway",
        channel: "stable",
        flavor: "aot",
      }),
    domain: z
      .strictObject({
        api: hostSchema.default("api.example.com"),
        admin: hostSchema.default("admin.example.com"),
        client: hostSchema.default("console.example.com"),
      })
      .default({
        api: "api.example.com",
        admin: "admin.example.com",
        client: "console.example.com",
      }),
    proxy: z
      .strictObject({
        enabled: z.boolean().default(true),
        tls_mode: z.enum(["auto", "internal", "custom", "http"]).default("auto"),
        tls_cert_file: safeFilePathSchema.optional(),
        tls_key_file: safeFilePathSchema.optional(),
        admin_allow_cidrs: z.array(cidrSchema).default([]),
        trusted_proxy_cidrs: z.array(cidrSchema).default(["127.0.0.1/32", "::1/128"]),
      })
      .default({
        enabled: true,
        tls_mode: "auto",
        admin_allow_cidrs: [],
        trusted_proxy_cidrs: ["127.0.0.1/32", "::1/128"],
      }),
    gateway: z
      .strictObject({
        enabled: z.boolean().default(true),
        port: portSchema.default(8080),
        internal_port: portSchema.default(8081),
        replicas: z.number().int().min(1).max(16).default(1),
        db_max_connections: z.number().int().min(2).max(256).default(32),
        internal_db_max_connections: z.number().int().min(1).max(32).default(4),
        max_in_flight: z.number().int().min(16).max(65535).default(2000),
        access_log: z.boolean().default(true),
        allow_private_upstreams: z.boolean().default(false),
        private_upstream_cidrs: z.array(cidrSchema).default([]),
        public_cors_origins: z.array(z.string().min(1)).default([]),
      })
      .default({
        enabled: true,
        port: 8080,
        internal_port: 8081,
        replicas: 1,
        db_max_connections: 32,
        internal_db_max_connections: 4,
        max_in_flight: 2000,
        access_log: true,
        allow_private_upstreams: false,
        private_upstream_cidrs: [],
        public_cors_origins: [],
      }),
    worker: z
      .strictObject({
        enabled: z.boolean().default(true),
        health_port: portSchema.default(8090),
        db_max: z.number().int().min(2).max(64).default(8),
        sweep_ms: z.number().int().min(200).max(60_000).default(2000),
        maintenance_ms: z.number().int().min(1000).max(300_000).default(15_000),
        outbox_ms: z.number().int().min(200).max(60_000).default(1000),
        monitor_ms: z.number().int().min(1000).max(300_000).default(15_000),
      })
      .default({
        enabled: true,
        health_port: 8090,
        db_max: 8,
        sweep_ms: 2000,
        maintenance_ms: 15_000,
        outbox_ms: 1000,
        monitor_ms: 15_000,
      }),
    console: z
      .strictObject({
        enabled: z.boolean().default(true),
        port: portSchema.default(8092),
        admin_port: portSchema.default(8093),
        replicas: z.number().int().min(1).max(8).default(1),
        db_max_connections: z.number().int().min(2).max(128).default(16),
        gateway_internal_url: z.string().url().optional(),
        self_service_billing_unit: z.enum(["USD", "CNY", "POINTS"]).default("USD"),
        points_checkout_url: httpsUrlNoCredentialsSchema.optional(),
        mail_url: httpsUrlNoCredentialsSchema.optional(),
        mail_from: z.string().min(1).optional(),
        outbox_pull_interval_ms: z.number().int().min(0).max(60_000).default(1000),
        reconcile_interval_ms: z.number().int().min(500).max(60_000).default(5000),
        bootstrap_admin_email: z.string().email().optional(),
        front_admin_enabled: z.boolean().default(true),
        front_client_enabled: z.boolean().default(true),
      })
      .default({
        enabled: true,
        port: 8092,
        admin_port: 8093,
        replicas: 1,
        db_max_connections: 16,
        self_service_billing_unit: "USD",
        outbox_pull_interval_ms: 1000,
        reconcile_interval_ms: 5000,
        front_admin_enabled: true,
        front_client_enabled: true,
      }),
    postgres: z
      .strictObject({
        mode: z.enum(["external", "local"]).default("external"),
        host: hostSchema.default("127.0.0.1"),
        port: portSchema.default(5432),
        ledger_db: z
          .string()
          .regex(/^[a-zA-Z0-9_]+$/)
          .default("stg_ledger"),
        console_db: z
          .string()
          .regex(/^[a-zA-Z0-9_]+$/)
          .default("stg_console"),
        sslmode: z.enum(["disable", "require", "verify-full"]).default("verify-full"),
        ca_cert: safeFilePathSchema.optional(),
        admin_user: z.string().min(1).default("postgres"),
      })
      .default({
        mode: "external",
        host: "127.0.0.1",
        port: 5432,
        ledger_db: "stg_ledger",
        console_db: "stg_console",
        sslmode: "verify-full",
        admin_user: "postgres",
      }),
    redis: z
      .strictObject({
        mode: z.enum(["external", "local", "sentinel", "disabled"]).default("external"),
        host: hostSchema.default("127.0.0.1"),
        port: portSchema.default(6379),
        tls: z.boolean().default(false),
        namespace: z
          .string()
          .regex(/^[A-Za-z0-9_.-]{1,64}$/)
          .default("stg_prod"),
        sentinel_urls: z.array(z.string().min(1)).default([]),
        sentinel_master: z.string().min(1).optional(),
      })
      .default({
        mode: "external",
        host: "127.0.0.1",
        port: 6379,
        tls: false,
        namespace: "stg_prod",
        sentinel_urls: [],
      }),
    monitoring: z
      .strictObject({
        enabled: z.boolean().default(true),
      })
      .default({
        enabled: true,
      }),
  })
  .superRefine((cfg, ctx) => {
    if (
      !cfg.console.enabled &&
      (cfg.console.front_admin_enabled || cfg.console.front_client_enabled)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["console", "enabled"],
        message: "Frontend components require console-api",
      });
    }
    if (!cfg.gateway.enabled && !cfg.worker.enabled && !cfg.console.enabled) {
      ctx.addIssue({
        code: "custom",
        path: ["mode"],
        message: "Enable gateway, worker, or console-api",
      });
    }
    const isLoopbackPg =
      cfg.postgres.host === "127.0.0.1" ||
      cfg.postgres.host === "::1" ||
      cfg.postgres.host === "[::1]";
    if (cfg.profile === "production") {
      if (cfg.gateway.enabled && !cfg.worker.enabled && cfg.mode === "standalone") {
        ctx.addIssue({
          code: "custom",
          path: ["worker", "enabled"],
          message:
            "Production standalone mode requires an independent Worker (Gateway rejects all-in-one in NODE_ENV=production)",
        });
      }
      if (cfg.gateway.enabled && cfg.redis.mode === "disabled") {
        ctx.addIssue({
          code: "custom",
          path: ["redis", "mode"],
          message:
            "Production Gateway requires Redis (REDIS_URL is mandatory when NODE_ENV=production); use profile=evaluation to disable Redis",
        });
      }
      if (!isLoopbackPg && cfg.postgres.sslmode !== "verify-full") {
        ctx.addIssue({
          code: "custom",
          path: ["postgres", "sslmode"],
          message: "Remote PostgreSQL in production requires sslmode=verify-full",
        });
      }
      if (isLoopbackPg && cfg.postgres.sslmode === "require") {
        ctx.addIssue({
          code: "custom",
          path: ["postgres", "sslmode"],
          message:
            "Loopback PostgreSQL in production only permits sslmode=disable or sslmode=verify-full",
        });
      }
      if (cfg.redis.mode === "sentinel" && cfg.redis.sentinel_urls.length < 3) {
        ctx.addIssue({
          code: "custom",
          path: ["redis", "sentinel_urls"],
          message: "Production Redis Sentinel requires at least 3 sentinel URLs",
        });
      }
    }
    if (cfg.proxy.enabled) {
      if (cfg.proxy.tls_mode === "custom") {
        if (!cfg.proxy.tls_cert_file) {
          ctx.addIssue({
            code: "custom",
            path: ["proxy", "tls_cert_file"],
            message: "proxy.tls_cert_file is required when proxy.tls_mode=custom",
          });
        }
        if (!cfg.proxy.tls_key_file) {
          ctx.addIssue({
            code: "custom",
            path: ["proxy", "tls_key_file"],
            message: "proxy.tls_key_file is required when proxy.tls_mode=custom",
          });
        }
      }
      const enabledDomains: Array<[string, string, (string | number)[]]> = [];
      if (cfg.gateway.enabled) {
        enabledDomains.push(["api", cfg.domain.api.toLowerCase(), ["domain", "api"]]);
      }
      if (cfg.console.enabled && cfg.console.front_admin_enabled) {
        enabledDomains.push(["admin", cfg.domain.admin.toLowerCase(), ["domain", "admin"]]);
      }
      if (cfg.console.enabled && cfg.console.front_client_enabled) {
        enabledDomains.push(["client", cfg.domain.client.toLowerCase(), ["domain", "client"]]);
      }
      const seenDomains = new Map<string, string>();
      for (const [label, domain, path] of enabledDomains) {
        const existing = seenDomains.get(domain);
        if (existing) {
          ctx.addIssue({
            code: "custom",
            path,
            message: `Domain "${domain}" conflicts between domain.${existing} and domain.${label}`,
          });
        } else {
          seenDomains.set(domain, label);
        }
      }
    }
    if (cfg.redis.mode === "sentinel") {
      if (cfg.redis.sentinel_urls.length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["redis", "sentinel_urls"],
          message:
            "redis.sentinel_urls must contain at least 1 sentinel URL when redis.mode=sentinel",
        });
      } else {
        const seenSentinelHosts = new Set<string>();
        for (let i = 0; i < cfg.redis.sentinel_urls.length; i++) {
          const rawUrl = cfg.redis.sentinel_urls[i]!;
          if (!/^rediss?:\/\//.test(rawUrl)) {
            ctx.addIssue({
              code: "custom",
              path: ["redis", "sentinel_urls", i],
              message: `Sentinel URL "${rawUrl}" must use redis:// or rediss:// scheme`,
            });
            continue;
          }
          try {
            const parsedUrl = new URL(rawUrl);
            if (!parsedUrl.host) {
              ctx.addIssue({
                code: "custom",
                path: ["redis", "sentinel_urls", i],
                message: `Sentinel URL "${rawUrl}" must include a valid host`,
              });
              continue;
            }
            if (seenSentinelHosts.has(parsedUrl.host)) {
              ctx.addIssue({
                code: "custom",
                path: ["redis", "sentinel_urls", i],
                message: `Duplicate Redis Sentinel host "${parsedUrl.host}"`,
              });
            } else {
              seenSentinelHosts.add(parsedUrl.host);
            }
          } catch {
            ctx.addIssue({
              code: "custom",
              path: ["redis", "sentinel_urls", i],
              message: `Invalid Redis Sentinel URL "${rawUrl}"`,
            });
          }
        }
      }
      if (
        !cfg.redis.sentinel_master ||
        !/^[a-zA-Z0-9_.-]{1,128}$/.test(cfg.redis.sentinel_master)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["redis", "sentinel_master"],
          message:
            "redis.sentinel_master is required and must match /^[a-zA-Z0-9_.-]{1,128}$/ when redis.mode=sentinel",
        });
      }
    }
    if (
      (cfg.gateway.enabled || cfg.worker.enabled) &&
      cfg.console.enabled &&
      cfg.postgres.ledger_db === cfg.postgres.console_db
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["postgres", "console_db"],
        message: "Console API requires a dedicated database separate from postgres.ledger_db",
      });
    }
    if (cfg.console.enabled) {
      if (cfg.console.self_service_billing_unit === "POINTS" && !cfg.console.points_checkout_url) {
        ctx.addIssue({
          code: "custom",
          path: ["console", "points_checkout_url"],
          message:
            "console.points_checkout_url is required when console.self_service_billing_unit=POINTS",
        });
      }
      if (Boolean(cfg.console.mail_url) !== Boolean(cfg.console.mail_from)) {
        ctx.addIssue({
          code: "custom",
          path: ["console", cfg.console.mail_url ? "mail_from" : "mail_url"],
          message: "console.mail_url and console.mail_from must be configured together",
        });
      }
      if (cfg.console.mail_url && cfg.proxy.tls_mode === "http") {
        ctx.addIssue({
          code: "custom",
          path: ["proxy", "tls_mode"],
          message: "Console mail requires an HTTPS public URL (proxy.tls_mode cannot be http)",
        });
      }
    }
    const usedPorts = new Map<number, string>();
    const claimPort = (port: number, label: string, path: (string | number)[]) => {
      if (port > 65535) {
        ctx.addIssue({
          code: "custom",
          path,
          message: `Computed port ${port} for ${label} exceeds maximum TCP port 65535`,
        });
        return;
      }
      const existing = usedPorts.get(port);
      if (existing) {
        ctx.addIssue({
          code: "custom",
          path,
          message: `Port ${port} conflicts between ${existing} and ${label}`,
        });
      } else {
        usedPorts.set(port, label);
      }
    };
    if (cfg.gateway.enabled) {
      for (let i = 0; i < cfg.gateway.replicas; i++) {
        claimPort(cfg.gateway.port + i * 2, `gateway[${i + 1}].port`, ["gateway", "port"]);
        claimPort(cfg.gateway.internal_port + i * 2, `gateway[${i + 1}].internal_port`, [
          "gateway",
          "internal_port",
        ]);
      }
    }
    if (cfg.worker.enabled) {
      claimPort(cfg.worker.health_port, "worker.health_port", ["worker", "health_port"]);
    }
    if (cfg.console.enabled) {
      for (let i = 0; i < cfg.console.replicas; i++) {
        claimPort(cfg.console.port + i * 2, `console[${i + 1}].port`, ["console", "port"]);
        claimPort(cfg.console.admin_port + i * 2, `console[${i + 1}].admin_port`, [
          "console",
          "admin_port",
        ]);
      }
    }
  });

export type StgConfig = z.output<typeof stgConfigSchema>;

export function enabledComponentsForConfig(config: StgConfig): ServiceComponent[] {
  const list: ServiceComponent[] = [];
  if (config.gateway.enabled) list.push("gateway");
  if (config.worker.enabled) list.push("worker");
  if (config.console.enabled) {
    list.push("console-api");
    if (config.console.front_admin_enabled) list.push("front-admin");
    if (config.console.front_client_enabled) list.push("front-client");
  }
  return list;
}

export function createDefaultConfig(overrides?: {
  profile?: DeploymentProfile | undefined;
  mode?: DeploymentMode | undefined;
  gatewayInternalUrl?: string | undefined;
  bootstrapAdminEmail?: string | undefined;
  apiDomain?: string | undefined;
  adminDomain?: string | undefined;
  clientDomain?: string | undefined;
  postgresMode?: "external" | "local" | undefined;
  postgresHost?: string | undefined;
  postgresPort?: number | undefined;
  redisMode?: "external" | "local" | "sentinel" | "disabled" | undefined;
  redisSentinelUrls?: string[] | undefined;
  redisSentinelMaster?: string | undefined;
  flavor?: "aot" | "standard" | undefined;
  components?: readonly ServiceComponent[] | undefined;
}): StgConfig {
  const mode = overrides?.mode ?? "standalone";
  const selected = overrides?.components ? new Set(overrides.components) : null;
  const gatewayEnabled = selected ? selected.has("gateway") : mode !== "control-plane";
  const workerEnabled = selected ? selected.has("worker") : mode !== "control-plane";
  const consoleEnabled = selected ? selected.has("console-api") : mode !== "data-plane";
  const frontAdminEnabled = selected ? selected.has("front-admin") : consoleEnabled;
  const frontClientEnabled = selected ? selected.has("front-client") : consoleEnabled;
  const profile = overrides?.profile ?? "production";
  const postgresMode = overrides?.postgresMode ?? "external";
  const redisMode = overrides?.redisMode ?? (profile === "production" ? "external" : "disabled");

  return stgConfigSchema.parse({
    profile,
    mode,
    release: {
      flavor: overrides?.flavor ?? "aot",
    },
    domain: {
      api: overrides?.apiDomain ?? "api.example.com",
      admin: overrides?.adminDomain ?? "admin.example.com",
      client: overrides?.clientDomain ?? "console.example.com",
    },
    gateway: {
      enabled: gatewayEnabled,
    },
    worker: {
      enabled: workerEnabled,
    },
    console: {
      enabled: consoleEnabled,
      ...(overrides?.gatewayInternalUrl
        ? { gateway_internal_url: overrides.gatewayInternalUrl }
        : {}),
      ...(overrides?.bootstrapAdminEmail
        ? { bootstrap_admin_email: overrides.bootstrapAdminEmail }
        : {}),
      front_admin_enabled: frontAdminEnabled,
      front_client_enabled: frontClientEnabled,
    },
    postgres: {
      mode: postgresMode,
      ...(overrides?.postgresHost ? { host: overrides.postgresHost } : {}),
      ...(overrides?.postgresPort ? { port: overrides.postgresPort } : {}),
      sslmode: postgresMode === "local" ? "disable" : "verify-full",
    },
    redis: {
      mode: redisMode,
      ...(overrides?.redisSentinelUrls ? { sentinel_urls: overrides.redisSentinelUrls } : {}),
      ...(overrides?.redisSentinelMaster ? { sentinel_master: overrides.redisSentinelMaster } : {}),
    },
  });
}
