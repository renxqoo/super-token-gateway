import { describe, expect, test } from "bun:test";
import { createPublicKey } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compileDesiredState,
  computeConfigDiff,
  createDefaultConfig,
  createDeploymentStore,
  createLocalHostExecutor,
  generateInitialSecrets,
  renderCaddyfile,
  resolveStgPaths,
  saveConfig,
  saveSecrets,
  setConfigKeyOnObject,
  setSecretValue,
  stgConfigSchema,
  validateConfigObject,
  type HostExecutor,
} from "../index.ts";
import { writeCompiledFiles } from "../core/config/manager.ts";
import { applyClusterConfig } from "../core/services/recovery.ts";

describe("config schema, secrets protection, and deterministic compiler", () => {
  test("enforces Gateway production guardrails while allowing evaluation overrides", () => {
    const prod = createDefaultConfig({ profile: "production", mode: "standalone" });
    expect(validateConfigObject(prod).valid).toBe(true);
    expect(prod.release.flavor).toBe("aot");

    const prodNoRedis = structuredClone(prod);
    prodNoRedis.redis.mode = "disabled";
    const checkNoRedis = validateConfigObject(prodNoRedis);
    expect(checkNoRedis.valid).toBe(false);
    expect(checkNoRedis.issues.some((i) => i.path === "redis.mode")).toBe(true);

    const prodNoWorker = structuredClone(prod);
    prodNoWorker.worker.enabled = false;
    expect(validateConfigObject(prodNoWorker).valid).toBe(false);

    const prodRemotePgNoTls = structuredClone(prod);
    prodRemotePgNoTls.postgres.host = "pg.internal.example";
    prodRemotePgNoTls.postgres.sslmode = "disable";
    expect(validateConfigObject(prodRemotePgNoTls).valid).toBe(false);

    const prodSharedDb = structuredClone(prod);
    prodSharedDb.postgres.console_db = prodSharedDb.postgres.ledger_db;
    expect(validateConfigObject(prodSharedDb).valid).toBe(false);

    const evaluation = createDefaultConfig({
      profile: "evaluation",
      mode: "standalone",
      redisMode: "disabled",
    });
    expect(validateConfigObject(evaluation).valid).toBe(true);
  });

  test("renders hardened systemd units, distinct DB logins, SHA-256 internal-auth, and isolated Caddy routes", () => {
    const cfg = stgConfigSchema.parse({
      ...createDefaultConfig({
        profile: "production",
        mode: "standalone",
        apiDomain: "api.stg.test",
        adminDomain: "admin.stg.test",
        clientDomain: "console.stg.test",
      }),
      gateway: {
        ...createDefaultConfig().gateway,
        replicas: 2,
      },
      proxy: {
        ...createDefaultConfig().proxy,
        admin_allow_cidrs: ["10.0.0.0/8"],
      },
    });
    const { secrets } = generateInitialSecrets({ bootstrapAdmin: true });
    const paths = resolveStgPaths({
      optDir: "/opt/stg",
      etcDir: "/etc/stg",
      varDir: "/var/lib/stg",
      systemdDir: "/etc/systemd/system",
      caddyConfigPath: "/etc/caddy/Caddyfile",
    });

    const compiled = compileDesiredState(cfg, secrets, paths);
    const byPath = new Map(compiled.files.map((f) => [f.path, f]));

    const gw1 = byPath.get("/etc/stg/rendered/gateway-1.env")!.content;
    const gw2 = byPath.get("/etc/stg/rendered/gateway-2.env")!.content;
    expect(gw1).toContain("GATEWAY_PORT=8080");
    expect(gw1).toContain("INTERNAL_PORT=8081");
    expect(gw2).toContain("GATEWAY_PORT=8082");
    expect(gw2).toContain("INTERNAL_PORT=8083");
    expect(gw1).toContain("stg_gateway_login:");
    expect(gw1).toContain("INTERNAL_DATABASE_URL=postgres://stg_control_login:");
    expect(gw1).toContain("PLUGIN_SIGNING_PUBLIC_KEY_PEM=");
    expect(gw1).toContain("GATEWAY_MODE=gateway");

    const authJson = JSON.parse(
      byPath.get("/etc/stg/rendered/internal-auth.json")!.content,
    ) as Array<{
      id: string;
      token_sha256: string;
      roles: string[];
      consumers: string[];
    }>;
    expect(authJson.some((c) => c.id === "stg-cli-observer" && c.roles.includes("auditor"))).toBe(
      true,
    );
    const eventsCred = authJson.find((c) => c.roles.includes("events"));
    expect(eventsCred?.consumers).toEqual(["console_api"]);
    expect(byPath.get("/etc/stg/rendered/internal-auth.json")!.content).not.toContain(
      secrets.gateway_cli_token,
    );

    const caddy = renderCaddyfile(cfg, paths, false);
    const apiIdx = caddy.indexOf("api.stg.test {");
    const clientIdx = caddy.indexOf("console.stg.test {");
    const adminIdx = caddy.indexOf("admin.stg.test {");
    expect(apiIdx).toBeGreaterThanOrEqual(0);
    expect(clientIdx).toBeGreaterThan(apiIdx);
    expect(adminIdx).toBeGreaterThan(clientIdx);
    const apiBlock = caddy.slice(apiIdx, clientIdx);
    const clientBlock = caddy.slice(clientIdx, adminIdx);
    const adminBlock = caddy.slice(adminIdx);
    expect(apiBlock).toContain("flush_interval -1");
    expect(apiBlock).toContain("127.0.0.1:8080 127.0.0.1:8082");
    expect(apiBlock).not.toMatch(/\/internal|\/admin|8081|8093/);
    expect(clientBlock).toContain("/api/v1/*");
    expect(clientBlock).not.toMatch(/\/internal|\/admin|8093/);
    expect(adminBlock).toContain("10.0.0.0/8");
    expect(adminBlock).toContain("handle /internal/*");
    expect(adminBlock).toContain("handle /metrics");
    expect(adminBlock).toContain("/admin/v1/*");

    for (const unitName of [
      "stg-gateway@.service",
      "stg-worker.service",
      "stg-console-api@.service",
    ]) {
      const unit = byPath.get(`/etc/systemd/system/${unitName}`)!.content;
      expect(unit).not.toContain("User=root");
      expect(unit).toContain("NoNewPrivileges=true");
      expect(unit).toContain("ProtectSystem=strict");
      expect(unit).toContain("ExecStart=/opt/stg/active/");
    }
  });

  test("protects immutable secrets after install and calculates selective component blast radius", async () => {
    const root = await mkdtemp(join(tmpdir(), "stg-cfg-test-"));
    try {
      const paths = resolveStgPaths({
        optDir: join(root, "opt"),
        etcDir: join(root, "etc"),
        varDir: join(root, "var"),
        systemdDir: join(root, "systemd"),
        caddyConfigPath: join(root, "caddy", "Caddyfile"),
      });
      const host = createLocalHostExecutor();
      const cfg = createDefaultConfig({ profile: "production", mode: "standalone" });
      const { secrets } = generateInitialSecrets();
      await saveConfig(host, paths.etcDir, cfg);
      await saveSecrets(paths.etcDir, secrets);

      await expect(
        setSecretValue({
          etcDir: paths.etcDir,
          key: "encryption_key",
          value: "f".repeat(64),
          installed: true,
        }),
      ).rejects.toThrow(/immutable/);

      const rotated = await setSecretValue({
        etcDir: paths.etcDir,
        key: "encryption_key",
        value: "f".repeat(64),
        installed: true,
        allowDestructiveRotation: true,
      });
      expect(rotated.updated).toBe(true);
      expect(rotated.immutableWarning).toBeTruthy();

      const initial = compileDesiredState(cfg, secrets, paths);
      await writeCompiledFiles({ host, paths, config: cfg, desired: initial });

      const cleanDiff = await computeConfigDiff({ paths, desiredConfig: cfg, secrets });
      expect(cleanDiff.diff.hasChanges).toBe(false);

      const { next: scaled } = setConfigKeyOnObject(cfg, "gateway.replicas", "2");
      const scaledDiff = await computeConfigDiff({ paths, desiredConfig: scaled, secrets });
      expect(scaledDiff.diff.hasChanges).toBe(true);
      expect(scaledDiff.diff.impacts.gateway).toBe("rolling-restart");
      expect(scaledDiff.diff.impacts.worker).toBe("none");
      expect(scaledDiff.diff.impacts["console-api"]).toBe("none");
      expect(scaledDiff.diff.impacts.caddy).toBe("reload");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("symptom: systemd EnvironmentFile PEM key breaks Gateway createPublicKey on boot and evaluation unit hardcodes --mode=gateway", () => {
    const cfg = createDefaultConfig({ profile: "production", mode: "standalone" });
    const { secrets } = generateInitialSecrets();
    const paths = resolveStgPaths({
      optDir: "/opt/stg",
      etcDir: "/etc/stg",
      varDir: "/var/lib/stg",
      systemdDir: "/etc/systemd/system",
      caddyConfigPath: "/etc/caddy/Caddyfile",
    });

    const compiled = compileDesiredState(cfg, secrets, paths);
    const gwEnv = compiled.files.find((f) => f.path === "/etc/stg/rendered/gateway-1.env")!.content;
    expect(gwEnv).toContain(
      "STG_WASMTIME_LIB=/opt/stg/active/gateway/native/libstg_plugin_wasmtime.so",
    );

    const pemLine = gwEnv
      .split("\n")
      .find((line) => line.startsWith("PLUGIN_SIGNING_PUBLIC_KEY_PEM="));
    expect(pemLine).toBeDefined();
    const rawAssigned = pemLine!.slice("PLUGIN_SIGNING_PUBLIC_KEY_PEM=".length);
    expect(rawAssigned.startsWith("'")).toBe(true);
    expect(rawAssigned.endsWith("'")).toBe(true);
    const systemdParsedValue = rawAssigned.slice(1, -1);
    const gatewayNormalizedPem = systemdParsedValue.replaceAll("\\n", "\n");
    const pubKey = createPublicKey(gatewayNormalizedPem);
    expect(pubKey.asymmetricKeyType).toBe("ed25519");

    const evalCfg = createDefaultConfig({
      profile: "evaluation",
      mode: "standalone",
      redisMode: "disabled",
      components: ["gateway"],
    });
    const evalCompiled = compileDesiredState(evalCfg, secrets, paths);
    const evalUnit = evalCompiled.files.find(
      (f) => f.path === "/etc/systemd/system/stg-gateway@.service",
    )!.content;
    expect(evalUnit).toContain("--mode=all-in-one");

    const prodDedicatedGwCfg = createDefaultConfig({
      profile: "production",
      mode: "multi-node",
      components: ["gateway"],
    });
    const prodDedicatedCompiled = compileDesiredState(prodDedicatedGwCfg, secrets, paths);
    const prodDedicatedUnit = prodDedicatedCompiled.files.find(
      (f) => f.path === "/etc/systemd/system/stg-gateway@.service",
    )!.content;
    const prodDedicatedEnv = prodDedicatedCompiled.files.find(
      (f) => f.path === "/etc/stg/rendered/gateway-1.env",
    )!.content;
    expect(prodDedicatedUnit).toContain("--mode=gateway");
    expect(prodDedicatedEnv).toContain("GATEWAY_MODE=gateway");
  });

  test("symptom: Caddyfile injection, duplicate domains, missing custom TLS files, and loopback sslmode=require pass validation", () => {
    const base = createDefaultConfig({ profile: "production", mode: "standalone" });

    const injected = structuredClone(base);
    injected.domain.api = "api.example.com {\n respond 200\n}";
    expect(validateConfigObject(injected).valid).toBe(false);

    const dupDomains = structuredClone(base);
    dupDomains.domain.admin = dupDomains.domain.api;
    const dupCheck = validateConfigObject(dupDomains);
    expect(dupCheck.valid).toBe(false);
    expect(dupCheck.issues.some((i) => i.path === "domain.admin")).toBe(true);

    const customTlsMissing = structuredClone(base);
    customTlsMissing.proxy.tls_mode = "custom";
    const customCheck = validateConfigObject(customTlsMissing);
    expect(customCheck.valid).toBe(false);
    expect(customCheck.issues.some((i) => i.path === "proxy.tls_cert_file")).toBe(true);
    expect(customCheck.issues.some((i) => i.path === "proxy.tls_key_file")).toBe(true);

    const customTlsValid = structuredClone(base);
    customTlsValid.proxy.tls_mode = "custom";
    customTlsValid.proxy.tls_cert_file = "/etc/stg/certificates/site.crt";
    customTlsValid.proxy.tls_key_file = "/etc/stg/certificates/site.key";
    expect(validateConfigObject(customTlsValid).valid).toBe(true);
    const paths = resolveStgPaths({ optDir: "/opt/stg", etcDir: "/etc/stg" });
    expect(renderCaddyfile(customTlsValid, paths)).toContain(
      "tls /etc/stg/certificates/site.crt /etc/stg/certificates/site.key",
    );

    const loopbackRequire = structuredClone(base);
    loopbackRequire.postgres.host = "127.0.0.1";
    loopbackRequire.postgres.sslmode = "require";
    const sslCheck = validateConfigObject(loopbackRequire);
    expect(sslCheck.valid).toBe(false);
    expect(sslCheck.issues.some((i) => i.path === "postgres.sslmode")).toBe(true);
  });

  test("symptom: config apply rollback clobbers file modes and drops ownerGroup chgrp", async () => {
    const root = await mkdtemp(join(tmpdir(), "stg-cfg-rb-"));
    const store = createDeploymentStore(join(root, "var"));
    try {
      const paths = resolveStgPaths({
        optDir: join(root, "opt"),
        etcDir: join(root, "etc"),
        varDir: join(root, "var"),
        systemdDir: join(root, "systemd"),
        caddyConfigPath: join(root, "caddy", "Caddyfile"),
      });
      const local = createLocalHostExecutor();
      const recordedWrites: Array<{ path: string; mode: number | undefined }> = [];
      const recordedChgrps: Array<{ group: string; path: string }> = [];
      const fakeRemoteHost: HostExecutor = {
        ...local,
        kind: "ssh",
        target: "root@10.0.0.9",
        async exec(command, args, options) {
          if (command === "id" && args[0] === "-u") {
            return { exitCode: 0, stdout: "0\n", stderr: "" };
          }
          if (command === "chgrp") {
            recordedChgrps.push({ group: args[0] ?? "", path: args[1] ?? "" });
            return { exitCode: 0, stdout: "", stderr: "" };
          }
          return local.exec(command, args, options);
        },
        async writeFileAtomic(path, content, mode) {
          recordedWrites.push({ path, mode });
          return local.writeFileAtomic(path, content, mode);
        },
      };

      const cfg = createDefaultConfig({ profile: "production", mode: "standalone" });
      const { secrets } = generateInitialSecrets();
      await saveConfig(fakeRemoteHost, paths.etcDir, cfg);
      await saveSecrets(paths.etcDir, secrets);
      const initial = compileDesiredState(cfg, secrets, paths);
      await writeCompiledFiles({ host: fakeRemoteHost, paths, config: cfg, desired: initial });

      const { next: scaled } = setConfigKeyOnObject(cfg, "gateway.max_in_flight", "500");
      await saveConfig(fakeRemoteHost, paths.etcDir, scaled);

      recordedWrites.length = 0;
      recordedChgrps.length = 0;

      await expect(
        applyClusterConfig({
          deps: {
            host: fakeRemoteHost,
            paths,
            store,
            trustedKeys: [],
            skipServiceManagement: true,
            skipDatabaseOperations: true,
            async healthChecker() {
              throw new Error("Simulated post-apply health failure");
            },
          },
        }),
      ).rejects.toThrow(/previous rendered files were restored/);

      const unitRestores = recordedWrites.filter((w) => w.path.endsWith("stg-gateway@.service"));
      expect(unitRestores.at(-1)?.mode).toBe(0o644);
      const envRestores = recordedWrites.filter((w) => w.path.endsWith("gateway-1.env"));
      expect(envRestores.at(-1)?.mode).toBe(0o640);
      expect(
        recordedChgrps.filter((c) => c.group === "stg-gateway" && c.path.endsWith("gateway-1.env"))
          .length,
      ).toBeGreaterThanOrEqual(2);
    } finally {
      store.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
