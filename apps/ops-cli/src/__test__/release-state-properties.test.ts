import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compileDesiredState,
  computeConfigDiff,
  createDefaultConfig,
  createDeploymentStore,
  createDirectGitHubSource,
  createLocalHostExecutor,
  createStgRuntime,
  formatChecksums,
  generateEd25519KeyPair,
  generateInitialSecrets,
  parseReleaseManifest,
  planComponentUpdates,
  resolveStgPaths,
  sha256Bytes,
  signChecksums,
  verifyReleaseMetadataFiles,
  type HostExecutor,
  type ReleaseFlavor,
  type ReleaseManifest,
  type ServiceComponent,
} from "../index.ts";
import { writeCompiledFiles } from "../core/config/manager.ts";
import {
  aggregateGatewayMetrics,
  collectClusterStatus,
  parseSentinelEndpoints,
} from "../core/observe/status.ts";
import {
  checkForwardSchemaCompatibility,
  checkManifestRuntimeCompatibility,
  checkRollbackSchemaCompatibility,
  compareVersions,
} from "../core/release/manifest.ts";
import { unitsForConfig } from "../core/services/systemd.ts";
import {
  insertFlagBeforeDoubleDash,
  normalizeStgArgv,
  parseLogsFollowOptions,
  resolveToolForArgv,
} from "../runtime.ts";
import { collectProtectedReleaseKeys } from "../tools/deploy-relay.ts";
import { padBox } from "../tui/dashboard.ts";
import { splitEditorCommand } from "../tui/wizards.ts";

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

function makeManifest(overrides: {
  version?: string;
  cliMinVersion?: string;
  configSchemaVersion?: number;
  apiContractVersion?: number;
  gatewaySchema?: number;
  gatewayMinSchema?: number;
  gatewayStopWrite?: boolean;
  consoleSchema?: number;
  consoleMinSchema?: number;
  consoleStopWrite?: boolean;
  availableFlavors?: readonly ReleaseFlavor[];
  digests?: Partial<Record<ServiceComponent, string>>;
}): ReleaseManifest {
  const flavors = overrides.availableFlavors ?? ["aot", "standard"];
  const asset = (name: string) => ({ asset: name, sha256: "a".repeat(64), bytes: 1024 });
  const platMap = (prefix: string) => ({
    "linux-amd64": {
      ...(flavors.includes("aot") ? { aot: asset(`${prefix}-linux-amd64.tar.gz`) } : {}),
      ...(flavors.includes("standard")
        ? { standard: asset(`${prefix}-linux-amd64-standard.tar.gz`) }
        : {}),
    },
  });
  return parseReleaseManifest({
    manifest_version: 1,
    version: overrides.version ?? "1.2.0",
    channel: (overrides.version ?? "1.2.0").includes("-") ? "prerelease" : "stable",
    published_at: "2026-12-15T00:00:00Z",
    git_commit: "abcdef1",
    bun_version: "1.5.0",
    default_flavor: flavors[0]!,
    available_flavors: [...flavors],
    cli_min_version: overrides.cliMinVersion ?? "0.1.0",
    config_schema_version: overrides.configSchemaVersion ?? 1,
    schemas: {
      gateway: {
        version: overrides.gatewaySchema ?? 100,
        min_compatible_app_schema: overrides.gatewayMinSchema ?? 90,
        requires_stop_write: overrides.gatewayStopWrite ?? false,
        migrations_since_previous: [],
      },
      console: {
        version: overrides.consoleSchema ?? 50,
        min_compatible_app_schema: overrides.consoleMinSchema ?? 40,
        requires_stop_write: overrides.consoleStopWrite ?? false,
        migrations_since_previous: [],
      },
    },
    contracts: {
      gateway_console_api_version: overrides.apiContractVersion ?? 1,
    },
    components: {
      gateway: {
        content_digest: `sha256:${overrides.digests?.gateway ?? "1".repeat(64)}`,
        changelog: "gw",
        platforms: platMap("gateway"),
      },
      worker: {
        content_digest: `sha256:${overrides.digests?.worker ?? "2".repeat(64)}`,
        changelog: "wk",
        platforms: platMap("worker"),
      },
      "console-api": {
        content_digest: `sha256:${overrides.digests?.["console-api"] ?? "3".repeat(64)}`,
        changelog: "con",
        platforms: platMap("console-api"),
      },
      "front-admin": {
        content_digest: `sha256:${overrides.digests?.["front-admin"] ?? "4".repeat(64)}`,
        changelog: "fa",
        asset: "front-admin.tar.gz",
        sha256: "b".repeat(64),
        bytes: 512,
      },
      "front-client": {
        content_digest: `sha256:${overrides.digests?.["front-client"] ?? "5".repeat(64)}`,
        changelog: "fc",
        asset: "front-client.tar.gz",
        sha256: "c".repeat(64),
        bytes: 512,
      },
      cli: {
        platforms: platMap("stg"),
      },
    },
    config_changes: { added: [], deprecated: [], breaking: [] },
    signing: { algorithm: "ed25519", key_id: "stg-test-key" },
  });
}

describe("property-based invariants: supply chain, schema monotonicity, and state machine", () => {
  test("property I5: crypto verify-before-parse, anti-replay version pinning, mirror auth isolation, and manifest bounds (seed 0x5005)", async () => {
    const rng = makeRng(0x5005);
    const root = await mkdtemp(join(tmpdir(), "stg-crypto-prop-"));
    try {
      for (let i = 0; i < 20; i++) {
        const major = rng.int(1, 5);
        const minor = rng.int(0, 9);
        const patch = rng.int(0, 9);
        const ver = `${major}.${minor}.${patch}`;
        const otherVer = `${major}.${minor}.${patch + 1}`;
        const manifest = makeManifest({ version: ver });
        const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
        const checksumsText = formatChecksums([
          { filename: "manifest.json", sha256: sha256Bytes(manifestJson) },
        ]);
        const keys = generateEd25519KeyPair();
        const sigText = signChecksums(checksumsText, keys.privateKeyPem, "stg-test-key");

        const iterDir = join(root, `iter-${i}`);
        const manifestPath = join(iterDir, "manifest.json");
        const checksumsPath = join(iterDir, "checksums.txt");
        const sigPath = join(iterDir, "checksums.sig");
        await Bun.write(manifestPath, manifestJson);
        await Bun.write(checksumsPath, checksumsText);
        await Bun.write(sigPath, sigText);

        const ok = await verifyReleaseMetadataFiles({
          manifestPath,
          checksumsPath,
          signaturePath: sigPath,
          trustedKeys: [{ keyId: "stg-test-key", publicKeyPem: keys.publicKeyPem }],
          expectedVersion: ver,
        });
        expect(ok.manifest.version).toBe(ver);

        await expect(
          verifyReleaseMetadataFiles({
            manifestPath,
            checksumsPath,
            signaturePath: sigPath,
            trustedKeys: [{ keyId: "stg-test-key", publicKeyPem: keys.publicKeyPem }],
            expectedVersion: otherVer,
          }),
        ).rejects.toThrow(/does not match requested version/i);

        await expect(
          verifyReleaseMetadataFiles({
            manifestPath,
            checksumsPath,
            signaturePath: join(iterDir, "missing.sig"),
            trustedKeys: [{ keyId: "stg-test-key", publicKeyPem: keys.publicKeyPem }],
            expectedVersion: ver,
          }),
        ).rejects.toThrow(/missing/i);

        const garbageManifest = join(iterDir, "bad-manifest.json");
        await writeFile(garbageManifest, "{not valid json!!!");
        const badSigPath = join(iterDir, "bad.sig");
        await writeFile(badSigPath, sigText.replace("signature=", "signature=AA"));
        await expect(
          verifyReleaseMetadataFiles({
            manifestPath: garbageManifest,
            checksumsPath,
            signaturePath: badSigPath,
            trustedKeys: [{ keyId: "stg-test-key", publicKeyPem: keys.publicKeyPem }],
            expectedVersion: ver,
          }),
        ).rejects.toThrow(/checksums\.sig|signature|invalid/i);

        expect(() =>
          makeManifest({
            version: ver,
            gatewaySchema: 100,
            gatewayMinSchema: 101,
          }),
        ).toThrow();
        expect(() =>
          makeManifest({
            version: ver,
            availableFlavors: ["aot", "aot"] as unknown as ReleaseFlavor[],
          }),
        ).toThrow();
      }

      for (let i = 0; i < 30; i++) {
        const cliVer = `${rng.int(0, 3)}.${rng.int(0, 5)}.${rng.int(0, 5)}`;
        const minVer = `${rng.int(0, 3)}.${rng.int(0, 5)}.${rng.int(0, 5)}`;
        const m = makeManifest({ cliMinVersion: minVer });
        const shouldPass = compareVersions(cliVer, minVer) >= 0;
        const ctx = {
          cliVersion: cliVer,
          configSchemaVersion: 1,
          peerGatewayConsoleApiVersion: 1,
        };
        if (shouldPass) {
          expect(() => checkManifestRuntimeCompatibility(m, ctx)).not.toThrow();
        } else {
          expect(() => checkManifestRuntimeCompatibility(m, ctx)).toThrow(/requires stg/i);
        }
      }

      const badCfgSchema = makeManifest({ configSchemaVersion: 2 });
      expect(() =>
        checkManifestRuntimeCompatibility(badCfgSchema, {
          cliVersion: "9.9.9",
          configSchemaVersion: 1,
          peerGatewayConsoleApiVersion: 1,
        }),
      ).toThrow(/config schema/i);
      const badContract = makeManifest({ apiContractVersion: 2 });
      expect(() =>
        checkManifestRuntimeCompatibility(badContract, {
          cliVersion: "9.9.9",
          configSchemaVersion: 1,
          peerGatewayConsoleApiVersion: 1,
        }),
      ).toThrow(/contract/i);

      for (let i = 0; i < 20; i++) {
        const seenAuth: Array<string | null> = [];
        const mirrorSource = createDirectGitHubSource({
          repo: "org/repo",
          token: `ghp_secret_${rng.int(1000, 9999)}`,
          mirrorUrl: `https://mirror-${i}.internal/releases`,
          fetchImpl: (async (_url, init) => {
            const h = new Headers(init?.headers);
            seenAuth.push(h.get("authorization"));
            return Response.json([]);
          }) as typeof fetch,
        });
        await mirrorSource.listReleases();
        expect(seenAuth).toEqual([null]);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("property I6: schema monotonicity, rollback inequalities, semver weak ordering, and mixed-flavor planning (seed 0x6006)", () => {
    const rng = makeRng(0x6006);

    for (let i = 0; i < 200; i++) {
      const targetGw = rng.int(10, 100);
      const minGw = rng.int(1, targetGw);
      const liveGw = rng.int(1, 110);
      const stopGw = rng.bool();
      const targetCon = rng.int(10, 100);
      const minCon = rng.int(1, targetCon);
      const liveCon = rng.int(1, 110);
      const stopCon = rng.bool();
      const incGw = rng.bool();
      const incCon = rng.bool();

      const m = makeManifest({
        gatewaySchema: targetGw,
        gatewayMinSchema: minGw,
        gatewayStopWrite: stopGw,
        consoleSchema: targetCon,
        consoleMinSchema: minCon,
        consoleStopWrite: stopCon,
      });

      const fwd = checkForwardSchemaCompatibility(
        { gatewaySchema: liveGw, consoleSchema: liveCon },
        m,
        { includeGateway: incGw, includeConsole: incCon },
      );
      const expectedFwdOk = !((incGw && liveGw > targetGw) || (incCon && liveCon > targetCon));
      expect(fwd.compatible).toBe(expectedFwdOk);
      if (fwd.compatible) {
        const gwMig = incGw && liveGw < targetGw;
        const conMig = incCon && liveCon < targetCon;
        expect(fwd.gatewayDelta > 0).toBe(gwMig);
        expect(fwd.consoleDelta > 0).toBe(conMig);
        expect(fwd.requiresMigration).toBe(gwMig || conMig);
        expect(fwd.requiresStopWrite).toBe((gwMig && stopGw) || (conMig && stopCon));
      }

      const rb = checkRollbackSchemaCompatibility(
        { gatewaySchema: liveGw, consoleSchema: liveCon },
        m,
        { includeGateway: incGw, includeConsole: incCon },
      );
      const expectedRbOk =
        (!incGw || (liveGw <= targetGw && liveGw >= minGw)) &&
        (!incCon || (liveCon <= targetCon && liveCon >= minCon));
      expect(rb.compatible).toBe(expectedRbOk);
    }

    const versions: string[] = [];
    for (let i = 0; i < 40; i++) {
      const base = `${rng.int(0, 3)}.${rng.int(0, 3)}.${rng.int(0, 3)}`;
      const pre = rng.pick(["", "-alpha.1", "-beta.2", "-rc.1"]);
      versions.push(`${base}${pre}`);
    }
    for (const a of versions) {
      expect(compareVersions(a, a)).toBe(0);
      if (a.includes("-")) {
        const stable = a.split("-")[0]!;
        expect(compareVersions(stable, a)).toBeGreaterThan(0);
      }
      for (const b of versions) {
        const expectedNeg = -Math.sign(compareVersions(b, a)) || 0;
        expect(Math.sign(compareVersions(a, b)) || 0).toBe(expectedNeg);
      }
    }
    const sorted = [...versions].sort(compareVersions);
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        expect(compareVersions(sorted[i]!, sorted[j]!)).toBeLessThanOrEqual(0);
      }
    }

    const allComps: ServiceComponent[] = [
      "gateway",
      "worker",
      "console-api",
      "front-admin",
      "front-client",
    ];
    for (let i = 0; i < 50; i++) {
      const m = makeManifest({});
      const installedDigests: Partial<Record<ServiceComponent, string>> = {};
      const installedFlavors: Partial<Record<ServiceComponent, ReleaseFlavor>> = {};
      const targetFlavor = rng.pick(["aot", "standard"] as const);
      for (const comp of allComps) {
        installedDigests[comp] = rng.bool()
          ? m.components[comp].content_digest
          : `sha256:${"f".repeat(64)}`;
        installedFlavors[comp] = rng.pick(["aot", "standard"] as const);
      }
      const plan = planComponentUpdates({
        installedDigests,
        installedFlavors,
        manifest: m,
        flavor: targetFlavor,
        enabledComponents: allComps,
        platform: "linux-amd64",
      });
      for (const item of plan.items) {
        const digestChanged =
          installedDigests[item.component] !== m.components[item.component].content_digest;
        const flavorChanged =
          item.component !== "front-admin" &&
          item.component !== "front-client" &&
          installedFlavors[item.component] !== targetFlavor;
        expect(item.changed).toBe(digestChanged || flavorChanged);
      }
    }
  });

  test("property I7: store state machine, scale-down diff algebra, metrics aggregation, CJK box width, and CLI argv resolution (seed 0x7007)", async () => {
    const rng = makeRng(0x7007);
    const root = await mkdtemp(join(tmpdir(), "stg-state-prop-"));
    const store = createDeploymentStore(join(root, "var"));
    try {
      for (let i = 0; i < 40; i++) {
        const op = rng.pick(["commit", "commit", "fail", "uninstall"] as const);
        if (op === "uninstall") {
          store.recordUninstalled(`uninstalled-${i}`);
          expect(store.getCurrentGeneration()).toBeNull();
          expect(store.getPreviousGeneration()).toBeNull();
        } else {
          const ver = `1.${rng.int(0, 3)}.${rng.int(0, 2)}`;
          const flavor = rng.pick(["aot", "standard"] as const);
          const rk = `v${ver}-${flavor}`;
          const gen = store.recordGeneration({
            version: ver,
            flavor,
            releaseKey: rk,
            status: op === "commit" ? "committed" : "failed",
            gatewaySchema: 100,
            consoleSchema: 50,
            components: {
              gateway: {
                version: ver,
                flavor,
                digest: `sha256:${"a".repeat(64)}`,
                releaseKey: rk,
              },
            },
          });
          const cur = store.getCurrentGeneration();
          const prev = store.getPreviousGeneration();
          if (op === "commit") {
            expect(cur?.id).toBe(gen.id);
          }
          if (cur && prev) {
            expect(`${prev.releaseKey}|${JSON.stringify(prev.components)}`).not.toBe(
              `${cur.releaseKey}|${JSON.stringify(cur.components)}`,
            );
          }
          const protectedKeys = collectProtectedReleaseKeys(store);
          if (cur) {
            expect(protectedKeys.has(cur.releaseKey)).toBe(true);
            for (const c of Object.values(cur.components)) {
              if (c) expect(protectedKeys.has(c.releaseKey)).toBe(true);
            }
          }
          if (prev) {
            expect(protectedKeys.has(prev.releaseKey)).toBe(true);
            for (const c of Object.values(prev.components)) {
              if (c) expect(protectedKeys.has(c.releaseKey)).toBe(true);
            }
          }
        }
      }

      const local = createLocalHostExecutor();
      const { secrets } = generateInitialSecrets();
      for (let i = 0; i < 20; i++) {
        const iterPaths = resolveStgPaths({
          optDir: join(root, `opt-${i}`),
          etcDir: join(root, `etc-${i}`),
          varDir: join(root, `var-diff-${i}`),
          systemdDir: join(root, `systemd-${i}`),
          caddyConfigPath: join(root, `caddy-${i}`, "Caddyfile"),
        });
        const before = createDefaultConfig({
          profile: "evaluation",
          mode: "standalone",
          redisMode: "disabled",
        });
        const after = createDefaultConfig({
          profile: "evaluation",
          mode: "standalone",
          redisMode: "disabled",
        });
        before.gateway.replicas = rng.int(1, 3);
        after.gateway.replicas = rng.int(1, 3);
        before.console.replicas = rng.int(1, 3);
        after.console.replicas = rng.int(1, 3);
        before.worker.enabled = rng.bool();
        after.worker.enabled = rng.bool();
        before.console.enabled = rng.bool();
        after.console.enabled = rng.bool();
        if (!before.console.enabled) {
          before.console.front_admin_enabled = false;
          before.console.front_client_enabled = false;
        }
        if (!after.console.enabled) {
          after.console.front_admin_enabled = false;
          after.console.front_client_enabled = false;
        }

        const beforeCompiled = compileDesiredState(before, secrets, iterPaths);
        await writeCompiledFiles({
          host: local,
          paths: iterPaths,
          config: before,
          desired: beforeCompiled,
        });
        const afterCompiled = compileDesiredState(after, secrets, iterPaths);
        const { diff } = await computeConfigDiff({
          desiredConfig: after,
          secrets,
          paths: iterPaths,
        });

        const beforeFileSet = new Set(beforeCompiled.files.map((f) => f.path));
        const afterFileSet = new Set(afterCompiled.files.map((f) => f.path));
        const expectedRemovedFiles = [...beforeFileSet].filter((p) => !afterFileSet.has(p)).sort();
        expect([...diff.removedFiles].sort()).toEqual(expectedRemovedFiles);

        const beforeUnitSet = new Set(unitsForConfig(before, "all"));
        const afterUnitSet = new Set(unitsForConfig(after, "all"));
        const expectedAddedUnits = [...afterUnitSet].filter((u) => !beforeUnitSet.has(u)).sort();
        const expectedRemovedUnits = [...beforeUnitSet].filter((u) => !afterUnitSet.has(u)).sort();
        expect([...diff.addedUnits].sort()).toEqual(expectedAddedUnits);
        expect([...diff.removedUnits].sort()).toEqual(expectedRemovedUnits);
      }

      const multiCfg = createDefaultConfig({ profile: "production", mode: "standalone" });
      multiCfg.gateway.replicas = 3;
      multiCfg.console.replicas = 2;
      const probedUrls: string[] = [];
      const multiProbeHost: HostExecutor = {
        ...local,
        async probeHttp(url) {
          probedUrls.push(url);
          if (url.endsWith("/readyz")) {
            return { ok: true, status: 200, body: '{"ok":true}', latencyMs: 1 };
          }
          if (url.endsWith("/metrics")) {
            return {
              ok: true,
              status: 200,
              body: 'gateway_in_flight 4\ngateway_http_requests_total{status_class="2xx"} 100\n',
              latencyMs: 1,
            };
          }
          if (url.includes("/conservation")) {
            return { ok: true, status: 200, body: '{"ok":true}', latencyMs: 1 };
          }
          if (url.includes("/holds")) {
            return { ok: true, status: 200, body: '{"total":2}', latencyMs: 1 };
          }
          return { ok: false, status: 404, body: "", latencyMs: 1 };
        },
        async probeTcp() {
          return true;
        },
      };
      const multiStatus = await collectClusterStatus({
        host: multiProbeHost,
        config: multiCfg,
        secrets,
        store,
      });
      expect(probedUrls).toContain("http://127.0.0.1:8080/readyz");
      expect(probedUrls).toContain("http://127.0.0.1:8082/readyz");
      expect(probedUrls).toContain("http://127.0.0.1:8084/readyz");
      expect(probedUrls).toContain("http://127.0.0.1:8081/metrics");
      expect(probedUrls).toContain("http://127.0.0.1:8083/metrics");
      expect(probedUrls).toContain("http://127.0.0.1:8085/metrics");
      expect(probedUrls).toContain("http://127.0.0.1:8092/readyz");
      expect(probedUrls).toContain("http://127.0.0.1:8094/readyz");
      expect(multiStatus.metrics.inFlight).toBe(12);

      for (let i = 0; i < 50; i++) {
        const replicas = rng.int(1, 5);
        const bodies: string[] = [];
        let expectedInFlight = 0;
        let expectedTotal = 0;
        let expectedErrors = 0;
        for (let r = 0; r < replicas; r++) {
          const inf = rng.int(0, 50);
          const ok2xx = rng.int(0, 500);
          const err5xx = rng.int(0, 50);
          expectedInFlight += inf;
          expectedTotal += ok2xx + err5xx;
          expectedErrors += err5xx;
          bodies.push(
            [
              `gateway_in_flight ${inf}`,
              `gateway_http_requests_total{status_class="2xx"} ${ok2xx}`,
              `gateway_http_requests_total{status_class="5xx"} ${err5xx}`,
            ].join("\n"),
          );
        }
        const agg = aggregateGatewayMetrics(bodies);
        expect(agg.inFlight).toBe(expectedInFlight);
        expect(agg.errorRatePercent).toBe(
          expectedTotal > 0 ? Number(((expectedErrors / expectedTotal) * 100).toFixed(2)) : 0,
        );
      }

      expect(
        parseSentinelEndpoints([
          "redis://10.0.0.1:26379",
          "rediss://10.0.0.2:26380",
          "10.0.0.3",
          "not a url :::",
        ]),
      ).toEqual([
        { host: "10.0.0.1", port: 26379 },
        { host: "10.0.0.2", port: 26380 },
        { host: "10.0.0.3", port: 26379 },
      ]);

      const chars = ["A", "b", "0", " ", "中", "文", "更", "新", "●", "v"];
      for (let i = 0; i < 80; i++) {
        const width = rng.int(20, 70);
        let text = "";
        const len = rng.int(0, 90);
        for (let j = 0; j < len; j++) text += rng.pick(chars);
        const box = padBox(text, width);
        expect(Bun.stringWidth(box), `width=${width} text=${text}`).toBe(width + 4);
      }

      expect(splitEditorCommand('code --wait "my arg"')).toEqual(["code", "--wait", "my arg"]);
      expect(splitEditorCommand("   ")).toEqual(["vi"]);

      const stg = createStgRuntime({
        paths: {
          optDir: join(root, "opt"),
          etcDir: join(root, "etc"),
          varDir: join(root, "var3"),
        },
      });
      try {
        const tools = stg.runtime.listLocalOfflineTools();
        for (const t of tools) {
          expect(resolveToolForArgv([t.name], tools)?.name).toBe(t.name);
          if (t.name.includes(".")) {
            const parts = t.name.split(".");
            expect(resolveToolForArgv(parts, tools)?.name).toBe(t.name);
          }
        }
        expect(resolveToolForArgv(["update", "check"], tools)?.policy.mode).toBe("read");
        expect(
          resolveToolForArgv(normalizeStgArgv(["update", "--check"]), tools)?.policy.mode,
        ).toBe("read");
        const nodeRemove = resolveToolForArgv(["node", "remove", "n1"], tools);
        expect(nodeRemove?.policy.mode).toBe("write");
        if (nodeRemove?.policy.mode === "write") {
          expect(nodeRemove.policy.confirmation).toBe("required");
        }
        const secretSet = resolveToolForArgv(["secret", "set", "k"], tools);
        expect(secretSet?.policy.mode).toBe("write");
        if (secretSet?.policy.mode === "write") {
          expect(secretSet.policy.confirmation).toBe("required");
        }
        expect(insertFlagBeforeDoubleDash(["config", "apply", "--", "x"], "--yes")).toEqual([
          "config",
          "apply",
          "--yes",
          "--",
          "x",
        ]);
        expect(
          parseLogsFollowOptions([
            "logs",
            "-f",
            "gateway",
            "--lines",
            "50",
            "--since",
            "10m",
            "--level",
            "err",
          ]),
        ).toEqual({ ok: true, service: "gateway", lines: 50, since: "10m", level: "err" });
        expect(parseLogsFollowOptions(["logs", "-f", "--since"]).ok).toBe(false);
        expect(parseLogsFollowOptions(["logs", "-f", "--since", "--level", "err"]).ok).toBe(false);
        expect(parseLogsFollowOptions(["logs", "-f", "--level"]).ok).toBe(false);
        expect(parseLogsFollowOptions(["logs", "-f", "gateway", "extra"]).ok).toBe(false);
      } finally {
        stg.close();
      }
    } finally {
      store.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
