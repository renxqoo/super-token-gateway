import { describe, expect, test } from "bun:test";
import { createPublicKey } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compileDesiredState,
  createDefaultConfig,
  generateInitialSecrets,
  resolveStgPaths,
  validateConfigObject,
} from "@gateway/ops-cli";
import { loadConsoleConfigFromEnv } from "@gateway/console-api";
import { loadConfigFromEnv } from "@gateway/gateway";

function makeRng(seed: number) {
  let state = seed >>> 0;
  return {
    next(): number {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 0x1_0000_0000;
    },
    int(min: number, max: number): number {
      return min + Math.floor(this.next() * (max - min + 1));
    },
    bool(): boolean {
      return this.next() < 0.5;
    },
    pick<T>(items: readonly T[]): T {
      return items[Math.floor(this.next() * items.length)]!;
    },
  };
}

function parseSystemdEnvironmentFile(content: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1);
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      const inner = val.slice(1, -1);
      val = val.startsWith('"') ? inner.replace(/\\(["\\])/g, "$1") : inner;
    }
    env[key] = val;
  }
  return env;
}

describe("cross-module CLI compiled env -> real Gateway & Console boot contract", () => {
  test("property: every valid compiled config boots real loadConfigFromEnv and loadConsoleConfigFromEnv (seed 0x2002)", async () => {
    const rng = makeRng(0x2002);
    const root = await mkdtemp(join(tmpdir(), "stg-boot-contract-"));
    try {
      for (let i = 0; i < 60; i++) {
        const profile = rng.pick(["production", "evaluation"] as const);
        const mode = rng.pick(["standalone", "multi-node", "data-plane", "control-plane"] as const);
        const remotePg = rng.bool();
        const postgresHost = remotePg ? `10.10.${rng.int(1, 200)}.${rng.int(1, 250)}` : "127.0.0.1";
        const redisMode =
          profile === "production"
            ? rng.pick(["external", "local", "sentinel"] as const)
            : rng.pick(["external", "local", "disabled"] as const);

        const cfg = createDefaultConfig({
          profile,
          mode,
          postgresMode: remotePg ? "external" : "local",
          postgresHost,
          postgresPort: rng.int(5432, 5450),
          redisMode,
          ...(redisMode === "sentinel"
            ? {
                redisSentinelUrls: [
                  `redis://10.20.0.1:${rng.int(26379, 26390)}`,
                  `redis://10.20.0.2:${rng.int(26379, 26390)}`,
                  `redis://10.20.0.3:${rng.int(26379, 26390)}`,
                ],
                redisSentinelMaster: `master-${i}`,
              }
            : {}),
          apiDomain: `api-${i}.example.com`,
          adminDomain: `admin-${i}.example.com`,
          clientDomain: `client-${i}.example.com`,
        });

        cfg.gateway.replicas = rng.int(1, 3);
        cfg.console.replicas = rng.int(1, 2);
        if (remotePg) {
          cfg.postgres.sslmode = "verify-full";
        }
        const usePoints = cfg.console.enabled && rng.bool();
        const useMail = cfg.console.enabled && rng.bool();
        if (usePoints) {
          cfg.console.self_service_billing_unit = "POINTS";
          cfg.console.points_checkout_url = `https://pay-${i}.example.com/checkout`;
        }
        if (useMail) {
          cfg.console.mail_url = `https://mail-${i}.example.com/send`;
          cfg.console.mail_from = `noreply-${i}@example.com`;
        }
        if (profile === "evaluation" && mode === "standalone" && rng.bool()) {
          cfg.worker.enabled = false;
        }

        const check = validateConfigObject(cfg);
        expect(check.valid, `iter=${i}: ${JSON.stringify(check.issues)}`).toBe(true);

        const { secrets } = generateInitialSecrets();
        if (usePoints) {
          secrets.console_points_payment_token = `pts-token-${String(i).padStart(4, "0")}-${"a".repeat(24)}`;
        }
        if (useMail) {
          secrets.console_mail_token = `mail-token-${i}-secret`;
          secrets.console_mail_encryption_key = `${String(i).padStart(4, "0")}${"b".repeat(60)}`;
        }

        const iterDir = join(root, `iter-${i}`);
        const paths = resolveStgPaths({
          optDir: join(iterDir, "opt"),
          etcDir: join(iterDir, "etc"),
          varDir: join(iterDir, "var"),
          systemdDir: join(iterDir, "systemd"),
          caddyConfigPath: join(iterDir, "caddy", "Caddyfile"),
        });

        const desired = compileDesiredState(cfg, secrets, paths);
        const internalAuthFile = desired.files.find((f) => f.path.endsWith("internal-auth.json"));
        if (internalAuthFile) {
          await Bun.write(internalAuthFile.path, internalAuthFile.content);
        }

        if (cfg.gateway.enabled) {
          for (let r = 1; r <= cfg.gateway.replicas; r++) {
            const envFile = desired.files.find((f) => f.path.endsWith(`gateway-${r}.env`));
            expect(envFile, `iter=${i} gateway-${r}.env`).toBeDefined();
            const env = parseSystemdEnvironmentFile(envFile!.content);
            expect(env.LOG_LEVEL).toBeUndefined();
            const gwCfg = loadConfigFromEnv(env);
            expect(gwCfg.port).toBe(cfg.gateway.port + (r - 1) * 2);
            expect(gwCfg.internalPort).toBe(cfg.gateway.internal_port + (r - 1) * 2);
            expect(gwCfg.mode).toBe(
              !cfg.worker.enabled && cfg.profile === "evaluation" ? "all-in-one" : "gateway",
            );
            if (gwCfg.mode === "all-in-one") {
              expect(env.WORKER_DATABASE_URL, `iter=${i}`).toBeDefined();
              expect(new URL(gwCfg.workerDatabaseUrl!).username).toBe("stg_worker_login");
              expect(gwCfg.workerDbMaxConnections).toBe(cfg.worker.db_max);
              expect(new URL(gwCfg.databaseUrl).username).toBe("stg_gateway_login");
            } else {
              expect(env.WORKER_DATABASE_URL).toBeUndefined();
            }
            expect(gwCfg.pluginSigningPublicKeyPem).toBeDefined();
            expect(() => createPublicKey(gwCfg.pluginSigningPublicKeyPem!)).not.toThrow();
          }
        }

        if (cfg.console.enabled) {
          for (let r = 1; r <= cfg.console.replicas; r++) {
            const envFile = desired.files.find((f) => f.path.endsWith(`console-${r}.env`));
            expect(envFile, `iter=${i} console-${r}.env`).toBeDefined();
            const env = parseSystemdEnvironmentFile(envFile!.content);
            const conCfg = loadConsoleConfigFromEnv(env);
            expect(conCfg.port).toBe(cfg.console.port + (r - 1) * 2);
            expect(conCfg.adminPort).toBe(cfg.console.admin_port + (r - 1) * 2);
            expect(conCfg.selfServiceBillingUnit).toBe(usePoints ? "POINTS" : "USD");
            expect(Boolean(conCfg.mail)).toBe(useMail);
          }
        }
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test.each([
    ["127.0.0.1", 32],
    ["::1", 128],
  ] as const)("CIDR masks for %s must fit the address family", (address, width) => {
    const config = createDefaultConfig();
    for (let bits = 0; bits <= width + 2; bits++) {
      config.proxy.trusted_proxy_cidrs = [address + "/" + bits];
      expect(validateConfigObject(config).valid, config.proxy.trusted_proxy_cidrs[0]).toBe(
        bits <= width,
      );
    }
  });

  test("negative control: incomplete console mail secrets are caught before boot would crash", async () => {
    const root = await mkdtemp(join(tmpdir(), "stg-boot-neg-"));
    try {
      const cfg = createDefaultConfig({ profile: "production", mode: "standalone" });
      const { secrets } = generateInitialSecrets();
      secrets.console_mail_token = "orphan-token";
      const paths = resolveStgPaths({
        optDir: join(root, "opt"),
        etcDir: join(root, "etc"),
        varDir: join(root, "var"),
        systemdDir: join(root, "systemd"),
        caddyConfigPath: join(root, "caddy", "Caddyfile"),
      });
      const desired = compileDesiredState(cfg, secrets, paths);
      const auth = desired.files.find((f) => f.path.endsWith("internal-auth.json"))!;
      await Bun.write(auth.path, auth.content);
      const conEnv = parseSystemdEnvironmentFile(
        desired.files.find((f) => f.path.endsWith("console-1.env"))!.content,
      );
      expect(() => loadConsoleConfigFromEnv(conEnv)).not.toThrow();
      expect(conEnv.CONSOLE_MAIL_TOKEN).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
