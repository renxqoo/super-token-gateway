import { describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CliIo } from "@renxqoo/toolkit/cli";
import {
  createDefaultConfig,
  createLocalHostExecutor,
  createOfflineBundleSource,
  createSshHostExecutor,
  createStgRuntime,
  createTarGz,
  detectHostPlatform,
  formatChecksums,
  generateEd25519KeyPair,
  generateInitialSecrets,
  loadSecrets,
  normalizeStgArgv,
  parseReleaseManifest,
  resolveStgPaths,
  saveConfig,
  sha256Bytes,
  sha256File,
  signChecksums,
  type HostExecutor,
} from "../index.ts";
import {
  applyDatabaseRolesAndLogins,
  buildRoleLoginSql,
  createDatabaseBackup,
  ensureDatabasesExist,
} from "../core/services/db.ts";
import { parseSshTarget } from "../tools/deploy-relay.ts";

function createMemoryIo(isTTY = false): { io: CliIo; stdout(): string; stderr(): string } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      stdout: { write: (chunk) => out.push(chunk), isTTY },
      stderr: { write: (chunk) => err.push(chunk), isTTY },
      stdin: { isTTY, readAll: async () => "" },
    },
    stdout: () => out.join(""),
    stderr: () => err.join(""),
  };
}

describe("stg @renxqoo/toolkit CLI runtime, write policy, audit, and live probes", () => {
  test("enforces WritePolicy confirmation, dry-run preview, secret redaction, audit log, and update --check alias", async () => {
    const root = await mkdtemp(join(tmpdir(), "stg-cli-rt-"));
    const stg = createStgRuntime({
      version: "1.2.3",
      paths: {
        optDir: join(root, "opt"),
        etcDir: join(root, "etc"),
        varDir: join(root, "var"),
        systemdDir: join(root, "systemd"),
        caddyConfigPath: join(root, "caddy", "Caddyfile"),
      },
      skipServiceManagement: true,
      skipDatabaseOperations: true,
    });
    try {
      expect(normalizeStgArgv(["update", "--check", "--json"])).toEqual(["update.check", "--json"]);

      const verIo = createMemoryIo();
      expect(await stg.cli.execute(["--version"], verIo.io)).toBe(0);
      expect(verIo.stdout().trim()).toBe("stg/1.2.3");

      const toolsIo = createMemoryIo();
      expect(await stg.cli.execute(["tools", "--json"], toolsIo.io)).toBe(0);
      const toolsJson = JSON.parse(toolsIo.stdout()) as {
        ok: boolean;
        data: Array<{ name: string }>;
      };
      expect(toolsJson.ok).toBe(true);
      const names = toolsJson.data.map((t) => t.name);
      expect(names).toContain("install");
      expect(names).toContain("update");
      expect(names).toContain("update.check");
      expect(names).toContain("rollback");
      expect(names).toContain("billing.check");

      const initIo = createMemoryIo();
      expect(await stg.cli.execute(["init", "--json"], initIo.io)).toBe(0);
      expect(JSON.parse(initIo.stdout()).data.initialized).toBe(true);

      const applyNoConfirm = createMemoryIo();
      const noConfirmCode = await stg.cli.execute(["config", "apply", "--json"], applyNoConfirm.io);
      expect(noConfirmCode).not.toBe(0);
      expect(JSON.parse(applyNoConfirm.stderr()).error.type).toBe("confirmation");

      const applyDryRun = createMemoryIo();
      expect(
        await stg.cli.execute(["config", "apply", "--dry-run", "--json"], applyDryRun.io),
      ).toBe(0);
      expect(JSON.parse(applyDryRun.stdout()).meta.dryRun).toBe(true);

      const applyOk = createMemoryIo();
      expect(await stg.cli.execute(["config", "apply", "--yes", "--json"], applyOk.io)).toBe(0);
      expect(JSON.parse(applyOk.stdout()).data.applied).toBe(true);

      const rawSecret = "super-secret-redis-pass-value-9999";
      const secretIo = createMemoryIo();
      expect(
        await stg.cli.execute(
          ["secret", "set", "redis_password", "--value", rawSecret, "--yes", "--json"],
          secretIo.io,
        ),
      ).toBe(0);
      expect(secretIo.stdout()).not.toContain(rawSecret);

      const historyIo = createMemoryIo();
      expect(await stg.cli.execute(["history", "--json"], historyIo.io)).toBe(0);
      expect(historyIo.stdout()).not.toContain(rawSecret);
      const historyData = JSON.parse(historyIo.stdout()).data as {
        operations: Array<{ tool: string }>;
      };
      expect(historyData.operations.some((op) => op.tool === "secret.set")).toBe(true);

      const nodeAddIo = createMemoryIo();
      expect(
        await stg.cli.execute(
          ["node", "add", "edge-1", "10.0.0.12", "--role", "gateway", "--json"],
          nodeAddIo.io,
        ),
      ).toBe(0);
      const nodeListIo = createMemoryIo();
      expect(await stg.cli.execute(["node", "list", "--json"], nodeListIo.io)).toBe(0);
      const nodes = JSON.parse(nodeListIo.stdout()).data.nodes as Array<{
        name: string;
        host: string;
      }>;
      expect(nodes).toHaveLength(1);
      expect(nodes[0]?.name).toBe("edge-1");
    } finally {
      stg.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("queries real HTTP status, Prometheus metrics, and Gateway private billing conservation endpoints", async () => {
    const root = await mkdtemp(join(tmpdir(), "stg-cli-obs-"));
    const stg = createStgRuntime({
      version: "1.2.3",
      paths: {
        optDir: join(root, "opt"),
        etcDir: join(root, "etc"),
        varDir: join(root, "var"),
        systemdDir: join(root, "systemd"),
        caddyConfigPath: join(root, "caddy", "Caddyfile"),
      },
      skipServiceManagement: true,
      skipDatabaseOperations: true,
    });

    const initRes = await stg.runtime.invoke({
      tool: "init",
      input: { profile: "evaluation", redisMode: "disabled" },
    });
    expect(initRes.ok).toBe(true);
    const secrets = await loadSecrets(stg.paths.etcDir);

    const publicGw = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname === "/readyz") {
          return Response.json({
            status: "ready",
            epoch: 7,
            redis_connected: true,
            wasm_runtime: "wasmtime",
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });
    let conservationBalanced = true;
    let lastHoldsQuery = "";
    const internalGw = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        const path = url.pathname;
        if (path === "/metrics") {
          return new Response(
            [
              "gateway_in_flight 42",
              "gateway_requests_total 1000",
              'gateway_http_requests_total{operation="chat",status_class="2xx",channel="c1"} 980',
              'gateway_http_requests_total{operation="chat",status_class="5xx",channel="c1"} 20',
            ].join("\n") + "\n",
          );
        }
        if (req.headers.get("authorization") !== `Bearer ${secrets.gateway_cli_token}`) {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
        if (path === "/internal/v1/audit/conservation") {
          return conservationBalanced
            ? Response.json({ ok: true, balanced: true, imbalance_atoms: "0" }, { status: 200 })
            : Response.json({ ok: false, balanced: false, imbalance_atoms: "42" }, { status: 500 });
        }
        if (path === "/internal/v1/holds") {
          lastHoldsQuery = url.search;
          return Response.json({
            items: [{ id: "h1" }, { id: "h2" }, { id: "h3" }],
            total: 17,
            limit: 100,
            offset: 0,
          });
        }
        if (path === "/internal/v1/finance/summary") {
          return Response.json({ total_charges: 120 });
        }
        return new Response("Not Found", { status: 404 });
      },
    });
    const workerSrv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname === "/readyz") {
          return Response.json({ status: "ready", leader: true });
        }
        return new Response("Not Found", { status: 404 });
      },
    });
    const consoleSrv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname === "/readyz") {
          return Response.json({ status: "ready" });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    try {
      const cfg = createDefaultConfig({ profile: "evaluation", redisMode: "disabled" });
      cfg.gateway.port = publicGw.port!;
      cfg.gateway.internal_port = internalGw.port!;
      cfg.worker.health_port = workerSrv.port!;
      cfg.console.port = consoleSrv.port!;
      cfg.console.admin_port = consoleSrv.port! + 1;
      await saveConfig(stg.deps.host, stg.paths.etcDir, cfg);

      const statusIo = createMemoryIo();
      expect(await stg.cli.execute(["status", "--json"], statusIo.io)).toBe(0);
      const report = JSON.parse(statusIo.stdout()).data as {
        services: Array<{ name: string; status: string }>;
        metrics: {
          inFlight: number;
          errorRatePercent: number;
          pendingHolds: number;
          conservationOk: boolean;
        };
      };
      expect(report.services.find((s) => s.name === "Gateway")?.status).toBe("Running");
      expect(report.services.find((s) => s.name === "Worker")?.status).toBe("Leader");
      expect(report.services.find((s) => s.name === "Console API")?.status).toBe("Running");
      expect(report.metrics.inFlight).toBe(42);
      expect(report.metrics.errorRatePercent).toBe(2);
      expect(report.metrics.pendingHolds).toBe(17);
      expect(lastHoldsQuery).toContain("state=HELD");
      expect(report.metrics.conservationOk).toBe(true);

      const billingIo = createMemoryIo();
      expect(await stg.cli.execute(["billing", "check", "--json"], billingIo.io)).toBe(0);
      expect(JSON.parse(billingIo.stdout()).data.balanced).toBe(true);

      conservationBalanced = false;
      const mismatchStatusIo = createMemoryIo();
      expect(await stg.cli.execute(["status", "--json"], mismatchStatusIo.io)).toBe(0);
      expect(JSON.parse(mismatchStatusIo.stdout()).data.metrics.conservationOk).toBe(false);

      const mismatchHumanIo = createMemoryIo(true);
      expect(await stg.cli.execute(["status"], mismatchHumanIo.io)).toBe(0);
      expect(mismatchHumanIo.stdout()).toContain("Conservation: MISMATCH");

      const mismatchBillingIo = createMemoryIo();
      expect(await stg.cli.execute(["billing", "check", "--json"], mismatchBillingIo.io)).toBe(0);
      expect(JSON.parse(mismatchBillingIo.stdout()).data.ok).toBe(false);
      expect(JSON.parse(mismatchBillingIo.stdout()).data.imbalance_atoms).toBe("42");
    } finally {
      await Promise.all([
        publicGw.stop(true),
        internalGw.stop(true),
        workerSrv.stop(true),
        consoleSrv.stop(true),
      ]);
      stg.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("symptom: non-root stg --version, tools, and mcp config crash when varDir is not writable", async () => {
    const stg = createStgRuntime({
      version: "1.2.3",
      paths: {
        varDir: "/dev/null/stg-unwritable-var",
        etcDir: "/dev/null/stg-unwritable-etc",
        optDir: "/dev/null/stg-unwritable-opt",
      },
    });
    try {
      const verIo = createMemoryIo();
      expect(await stg.cli.execute(["--version"], verIo.io)).toBe(0);
      expect(verIo.stdout().trim()).toBe("stg/1.2.3");

      const toolsIo = createMemoryIo();
      expect(await stg.cli.execute(["tools", "--json"], toolsIo.io)).toBe(0);
      expect(JSON.parse(toolsIo.stdout()).ok).toBe(true);

      const mcpIo = createMemoryIo();
      expect(await stg.cli.execute(["mcp", "config"], mcpIo.io)).toBe(0);
      expect(JSON.parse(mcpIo.stdout()).mcpServers.stg).toBeDefined();
    } finally {
      stg.close();
    }
  });

  test("symptom: SQL injection via $$ in DB password and plaintext password exposed in psql/pg_dump argv", async () => {
    const root = await mkdtemp(join(tmpdir(), "stg-db-sec-"));
    try {
      const paths = resolveStgPaths({ optDir: join(root, "opt"), etcDir: join(root, "etc") });
      const cfg = createDefaultConfig({ profile: "production", mode: "standalone" });
      cfg.postgres.ca_cert = "/etc/stg/certificates/pg-ca.pem";
      const { secrets } = generateInitialSecrets({ postgresAdminPassword: "admin$$secret'pass" });
      const evilRolePass = "p$$; DROP TABLE billing_holds; -- 'quote";
      secrets.postgres_gateway_password = evilRolePass;
      secrets.postgres_console_password = evilRolePass;

      const generatedSql = buildRoleLoginSql("stg_gateway_login", evilRolePass, "stg_data");
      expect(generatedSql).not.toContain("DROP TABLE");
      expect(generatedSql).toContain(Buffer.from(evilRolePass, "utf8").toString("base64"));

      const calls: Array<{
        cmd: string;
        args: readonly string[];
        env?: Record<string, string | undefined>;
        stdin?: string;
      }> = [];
      const local = createLocalHostExecutor();
      const recordingHost: HostExecutor = {
        ...local,
        async exec(cmd, args, options) {
          calls.push({
            cmd,
            args,
            ...(options?.env ? { env: options.env } : {}),
            ...(options?.stdin !== undefined ? { stdin: options.stdin } : {}),
          });
          if (cmd === "sh" && args[0] === "-c" && args[1]?.startsWith("command -v")) {
            return { exitCode: 0, stdout: "/usr/bin/psql\n", stderr: "" };
          }
          if (cmd === "psql" && args.includes("-tAc")) {
            return { exitCode: 0, stdout: "2026121410\n", stderr: "" };
          }
          if (cmd === "pg_dump") {
            const fileIdx = args.indexOf("--file");
            if (fileIdx >= 0 && args[fileIdx + 1]) {
              await writeFile(args[fileIdx + 1]!, "fake-dump-bytes");
            }
            return { exitCode: 0, stdout: "", stderr: "" };
          }
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      };

      await ensureDatabasesExist(recordingHost, cfg, secrets);
      await applyDatabaseRolesAndLogins({ host: recordingHost, paths, config: cfg, secrets });
      await createDatabaseBackup({
        host: recordingHost,
        paths,
        config: cfg,
        secrets,
        reason: "security-test",
      });

      const dbCalls = calls.filter((c) => c.cmd === "psql" || c.cmd === "pg_dump");
      expect(dbCalls.length).toBeGreaterThan(0);
      for (const call of dbCalls) {
        const joinedArgs = call.args.join(" ");
        expect(joinedArgs).not.toContain("admin$$secret");
        expect(joinedArgs).not.toContain("DROP TABLE");
        expect(joinedArgs).toContain("sslrootcert=%2Fetc%2Fstg%2Fcertificates%2Fpg-ca.pem");
        expect(call.env?.PGPASSWORD).toBe("admin$$secret'pass");
      }
      const stdinCalls = dbCalls.filter((c) => c.stdin !== undefined);
      expect(stdinCalls.length).toBeGreaterThanOrEqual(5);
      for (const call of stdinCalls) {
        expect(call.stdin).not.toContain("DROP TABLE");
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("symptom: SSH option injection, backupId path traversal, and init --force overwriting immutable secrets on installed host", async () => {
    expect(() => createSshHostExecutor({ host: "-oProxyCommand=id" })).toThrow(/SSH host/);
    expect(() => createSshHostExecutor({ host: "10.0.0.1", user: "-oProxyCommand=id" })).toThrow(
      /SSH user/,
    );
    expect(() => parseSshTarget("-oProxyCommand=id")).toThrow(/SSH host/);
    expect(() => parseSshTarget("-evil@10.0.0.1")).toThrow(/SSH user/);

    const root = await mkdtemp(join(tmpdir(), "stg-sec-tools-"));
    const stg = createStgRuntime({
      version: "1.2.3",
      paths: {
        optDir: join(root, "opt"),
        etcDir: join(root, "etc"),
        varDir: join(root, "var"),
        systemdDir: join(root, "systemd"),
        caddyConfigPath: join(root, "caddy", "Caddyfile"),
      },
      skipServiceManagement: true,
      skipDatabaseOperations: true,
    });
    try {
      const badNodeIo = createMemoryIo();
      expect(
        await stg.cli.execute(["node", "add", "bad1", "-oProxyCommand=id", "--json"], badNodeIo.io),
      ).not.toBe(0);

      const badBackupIo = createMemoryIo();
      expect(
        await stg.cli.execute(["backup", "verify", "../../etc/passwd", "--json"], badBackupIo.io),
      ).not.toBe(0);

      let stoppedOnBadRestore = false;
      const restoreGuardStg = createStgRuntime({
        version: "1.2.3",
        paths: {
          optDir: join(root, "opt-restore"),
          etcDir: join(root, "etc-restore"),
          varDir: join(root, "var-restore"),
          caddyConfigPath: join(root, "caddy-restore", "Caddyfile"),
        },
        host: {
          ...createLocalHostExecutor(),
          async exec(cmd) {
            if (cmd === "systemctl" || cmd === "caddy") {
              stoppedOnBadRestore = true;
            }
            return { exitCode: 0, stdout: "", stderr: "" };
          },
        },
        skipServiceManagement: false,
      });
      try {
        await restoreGuardStg.cli.execute(["init", "--json"], createMemoryIo().io);
        const badRestoreIo = createMemoryIo();
        expect(
          await restoreGuardStg.cli.execute(
            ["backup", "restore", "nonexistent-backup", "--yes", "--json"],
            badRestoreIo.io,
          ),
        ).not.toBe(0);
        expect(stoppedOnBadRestore).toBe(false);
      } finally {
        restoreGuardStg.close();
      }

      expect(await stg.cli.execute(["init", "--json"], createMemoryIo().io)).toBe(0);
      const beforeSecrets = await loadSecrets(stg.paths.etcDir);

      stg.store.recordGeneration({
        version: "1.0.0",
        flavor: "aot",
        releaseKey: "v1.0.0-aot",
        status: "committed",
        gatewaySchema: 2026121410,
        consoleSchema: 2026121401,
        components: {},
      });

      const blockedForceIo = createMemoryIo();
      expect(await stg.cli.execute(["init", "--force", "--json"], blockedForceIo.io)).not.toBe(0);
      expect(blockedForceIo.stderr()).toContain("immutable_secret_protected");
      const afterBlocked = await loadSecrets(stg.paths.etcDir);
      expect(afterBlocked.encryption_key).toBe(beforeSecrets.encryption_key);
      expect(afterBlocked.key_pepper).toBe(beforeSecrets.key_pepper);

      const allowedForceIo = createMemoryIo();
      expect(
        await stg.cli.execute(
          ["init", "--force", "--allow-destructive-rotation", "--json"],
          allowedForceIo.io,
        ),
      ).toBe(0);
      const afterAllowed = await loadSecrets(stg.paths.etcDir);
      expect(afterAllowed.encryption_key).not.toBe(beforeSecrets.encryption_key);
    } finally {
      stg.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("symptom: install --via-ssh ignores non-zero remote exit code and skips installing uploaded CLI binary", async () => {
    const root = await mkdtemp(join(tmpdir(), "stg-ssh-relay-"));
    const bundleDir = join(root, "bundle");
    const pkgSrc = join(root, "pkg-src");
    const keys = generateEd25519KeyPair();
    const platform = detectHostPlatform();
    await mkdir(bundleDir, { recursive: true });
    await mkdir(join(pkgSrc, "bin"), { recursive: true });
    await writeFile(join(pkgSrc, "bin", "stg-gateway"), "#!/bin/sh\necho ok\n");
    await chmod(join(pkgSrc, "bin", "stg-gateway"), 0o755);

    const gwAsset = `gateway-${platform}.tar.gz`;
    const gwPack = await createTarGz(pkgSrc, join(bundleDir, gwAsset));
    const cliAsset = `stg-${platform}`;
    await writeFile(join(bundleDir, cliAsset), "#!/bin/sh\necho stg/1.0.0\n");
    await chmod(join(bundleDir, cliAsset), 0o755);
    const cliPack = await sha256File(join(bundleDir, cliAsset));

    const manifest = parseReleaseManifest({
      manifest_version: 1,
      version: "1.0.0",
      channel: "stable",
      published_at: "2026-12-15T00:00:00Z",
      git_commit: "2a645d21",
      bun_version: "1.5.0",
      default_flavor: "aot",
      available_flavors: ["aot"],
      cli_min_version: "0.1.0",
      config_schema_version: 1,
      schemas: {
        gateway: {
          version: 2026121410,
          min_compatible_app_schema: 2026121410,
          requires_stop_write: true,
          migrations_since_previous: [],
        },
        console: {
          version: 2026121401,
          min_compatible_app_schema: 2026121401,
          requires_stop_write: false,
          migrations_since_previous: [],
        },
      },
      contracts: { gateway_console_api_version: 1 },
      components: {
        gateway: {
          content_digest: `sha256:${"1".repeat(64)}`,
          changelog: "gw",
          platforms: { [platform]: { aot: { asset: gwAsset, ...gwPack } } },
        },
        worker: {
          content_digest: `sha256:${"2".repeat(64)}`,
          changelog: "w",
          platforms: { [platform]: { aot: { asset: gwAsset, ...gwPack } } },
        },
        "console-api": {
          content_digest: `sha256:${"3".repeat(64)}`,
          changelog: "c",
          platforms: { [platform]: { aot: { asset: gwAsset, ...gwPack } } },
        },
        "front-admin": {
          content_digest: `sha256:${"4".repeat(64)}`,
          changelog: "a",
          asset: gwAsset,
          ...gwPack,
        },
        "front-client": {
          content_digest: `sha256:${"5".repeat(64)}`,
          changelog: "cl",
          asset: gwAsset,
          ...gwPack,
        },
        cli: {
          platforms: { [platform]: { aot: { asset: cliAsset, ...cliPack } } },
        },
      },
      config_changes: { added: [], deprecated: [], breaking: [] },
      signing: { algorithm: "ed25519", key_id: "stg-test-key" },
    });
    const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
    await writeFile(join(bundleDir, "manifest.json"), manifestText);
    const checksumsText = formatChecksums([
      { filename: "manifest.json", sha256: sha256Bytes(manifestText) },
      { filename: gwAsset, sha256: gwPack.sha256 },
      { filename: cliAsset, sha256: cliPack.sha256 },
    ]);
    await writeFile(join(bundleDir, "checksums.txt"), checksumsText);
    await writeFile(
      join(bundleDir, "checksums.sig"),
      signChecksums(checksumsText, keys.privateKeyPem, "stg-test-key"),
    );

    const remoteExecs: Array<{
      cmd: string;
      args: readonly string[];
      env?: Record<string, string | undefined>;
    }> = [];
    const uploadedPaths: string[] = [];
    const local = createLocalHostExecutor();
    const fakeRemote: HostExecutor = {
      ...local,
      kind: "ssh",
      target: "root@10.0.0.22",
      async uploadFile(_localPath, remotePath) {
        uploadedPaths.push(remotePath);
      },
      async mkdir() {
        return;
      },
      async exec(cmd, args, options) {
        remoteExecs.push({ cmd, args, ...(options?.env ? { env: options.env } : {}) });
        if (cmd === "sh" && args[0] === "-c" && args[1]?.includes("uname -s")) {
          const os = platform.startsWith("darwin") ? "Darwin" : "Linux";
          const arch = platform.endsWith("arm64") ? "arm64" : "x86_64";
          return {
            exitCode: 0,
            stdout: `${os}\n${arch}\n4\n8192\n4096\nUTC\n`,
            stderr: "",
          };
        }
        if (cmd.endsWith("/bin/stg") && args[0] === "install") {
          return { exitCode: 1, stdout: "", stderr: "remote install boom" };
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };

    const stg = createStgRuntime({
      version: "1.0.0",
      paths: {
        optDir: join(root, "opt"),
        etcDir: join(root, "etc"),
        varDir: join(root, "var"),
      },
      trustedKeys: [{ keyId: "stg-test-key", publicKeyPem: keys.publicKeyPem }],
      resolveSource: async () => createOfflineBundleSource(bundleDir),
      resolveRemoteHost: () => fakeRemote,
    });
    try {
      const cfg = createDefaultConfig({
        profile: "evaluation",
        mode: "data-plane",
        redisMode: "disabled",
        components: ["gateway"],
      });
      await saveConfig(local, stg.paths.etcDir, cfg);

      const io = createMemoryIo();
      const code = await stg.cli.execute(
        ["install", "--via-ssh", "root@10.0.0.22", "--yes", "--json"],
        io.io,
      );
      expect(code).not.toBe(0);
      expect(io.stderr()).toContain("remote_install_failed");
      expect(uploadedPaths.some((p) => p.endsWith(cliAsset))).toBe(true);
      expect(uploadedPaths.every((p) => p.includes("/shared/relay/"))).toBe(true);
      const copyIdx = remoteExecs.findIndex(
        (e) => e.cmd === "sh" && e.args.some((a) => a.includes("chmod 0755")),
      );
      const installIdx = remoteExecs.findIndex(
        (e) => e.cmd.endsWith("/bin/stg") && e.args[0] === "install",
      );
      expect(copyIdx).toBeGreaterThanOrEqual(0);
      expect(installIdx).toBeGreaterThan(copyIdx);
      expect(remoteExecs[installIdx]?.env?.STG_RELEASE_PUBLIC_KEY_PEM).toBe(
        keys.publicKeyPem.trim().replaceAll("\n", "\\n"),
      );

      const previewIo = createMemoryIo();
      const previewCode = await stg.cli.execute(
        ["install", "--via-ssh", "root@10.0.0.22", "--dry-run", "--json"],
        previewIo.io,
      );
      expect(previewCode).toBe(0);
      expect(previewIo.stdout()).toContain('"relayed":true');
      expect(previewIo.stdout()).toContain('"host":"root@10.0.0.22"');
      expect(previewIo.stdout()).toContain('"targetVersion":"1.0.0"');
    } finally {
      stg.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
