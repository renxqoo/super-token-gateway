import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, spyOn, test } from "bun:test";
import type { ConfigSnapshot, PluginRecord } from "@gateway/ledger";
import { loadConfigFromEnv } from "../config.ts";
import { SnapshotManager } from "../snapshot.ts";
import { transformRequestTexts } from "@gateway/ai";

function emptySnapshot(
  epoch: number,
  lineageToken: string,
  revoked: string[] = [],
  plugins: PluginRecord[] = [],
): ConfigSnapshot {
  return {
    epoch,
    lineageToken,
    billingAccounts: new Map(),
    keysByVerifier: new Map(),
    accounts: new Map(),
    channels: new Map(),
    models: new Map(),
    prices: new Map(),
    pricingOverridesByBillingAccount: new Map(),
    routesByModel: new Map(),
    plugins: new Map(plugins.map((p) => [p.id, p])),
    revokedPlugins: new Set(revoked),
  };
}

test("SnapshotManager detects PITR epoch rollback, same-epoch lineage divergence, and revocation regression while preserving revokedPlugins", async () => {
  let remoteStamp = { version: 10, lineageToken: "11111111-1111-4111-8111-111111111111" };
  let remoteSnap = emptySnapshot(10, remoteStamp.lineageToken, ["revoked-plugin-1"]);
  const divergences: number[] = [];
  const passedPrevious: (ConfigSnapshot | undefined)[] = [];

  const catalog = {
    async getEpoch() {
      return remoteStamp.version;
    },
    async getEpochStamp() {
      return remoteStamp;
    },
    async loadSnapshot(previous?: ConfigSnapshot) {
      passedPrevious.push(previous);
      return remoteSnap;
    },
  };
  const nodeRepo = {
    async report() {},
    async stop() {},
    async pruneStaleNodes() {
      return 0;
    },
  };

  const mgr = new SnapshotManager(
    catalog,
    "ab".repeat(32),
    0,
    { id: "node-1", repository: nodeRepo },
    {
      onDivergence(info) {
        divergences.push(info.remoteEpoch);
      },
    },
  );

  await mgr.load();
  expect(mgr.isFresh()).toBe(true);
  expect(mgr.isDiverged()).toBe(false);
  expect(passedPrevious[0]).toBeUndefined();

  remoteStamp = { version: 10, lineageToken: "22222222-2222-4222-8222-222222222222" };
  await mgr.pollEpoch();
  expect(mgr.isDiverged()).toBe(true);
  expect(mgr.isFresh()).toBe(false);
  expect(mgr.get().revokedPlugins.has("revoked-plugin-1")).toBe(true);
  expect(divergences).toEqual([10]);

  const mgr2 = new SnapshotManager(catalog, "ab".repeat(32), 0, {
    id: "node-2",
    repository: nodeRepo,
  });
  remoteStamp = { version: 10, lineageToken: "11111111-1111-4111-8111-111111111111" };
  remoteSnap = emptySnapshot(10, remoteStamp.lineageToken, ["revoked-plugin-1"]);
  await mgr2.load();

  remoteStamp = { version: 12, lineageToken: "33333333-3333-4333-8333-333333333333" };
  remoteSnap = emptySnapshot(12, remoteStamp.lineageToken, []);
  await expect(mgr2.load()).rejects.toThrow("revocation history regressed");
  expect(mgr2.isDiverged()).toBe(true);
  expect(mgr2.isFresh()).toBe(false);
  expect(mgr2.get().revokedPlugins.has("revoked-plugin-1")).toBe(true);
  expect(passedPrevious.at(-1)?.epoch).toBe(10);
});

test("SnapshotManager reports WASM plugin integrity mismatch without blocking unrelated reloads", async () => {
  const tampered: PluginRecord = {
    id: "wasm-tampered",
    name: "tampered",
    version: "1.0.0",
    capability: "CONTENT",
    kind: "WASM",
    digest: "0".repeat(64),
    wasm_bytes: new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]),
    webhook_config: null,
    provider_config: null,
    signature: null,
    signing_key_id: null,
    manifest: {},
    enabled: true,
  };
  const failures: [string, string][] = [];
  const snap = emptySnapshot(1, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", [], [tampered]);
  const mgr = new SnapshotManager(
    {
      async getEpoch() {
        return 1;
      },
      async getEpochStamp() {
        return { version: 1, lineageToken: snap.lineageToken! };
      },
      async loadSnapshot() {
        return snap;
      },
    },
    "ab".repeat(32),
    0,
    {
      id: "node-3",
      repository: {
        async report() {},
        async stop() {},
        async pruneStaleNodes() {
          return 0;
        },
      },
    },
    {
      onIntegrityFailure(id, reason) {
        failures.push([id, reason]);
      },
    },
  );
  await mgr.load();
  expect(failures).toEqual([["wasm-tampered", "digest_mismatch"]]);
});

test("Production config requires valid PLUGIN_SIGNING_PUBLIC_KEY_PEM", () => {
  const dir = mkdtempSync("/tmp/stg-cfg-");
  try {
    const authFile = join(dir, "auth.json");
    writeFileSync(
      authFile,
      JSON.stringify([{ id: "ops", roles: ["ops"], token_sha256: "a".repeat(64) }]),
    );
    const baseEnv = {
      NODE_ENV: "production",
      GATEWAY_MODE: "gateway",
      DATABASE_URL: "postgres://data_user@127.0.0.1:5432/stg",
      INTERNAL_DATABASE_URL: "postgres://control_user@127.0.0.1:5432/stg",
      INTERNAL_AUTH_FILE: authFile,
      KEY_PEPPER: "1234567890abcdef",
      ENCRYPTION_KEY: "ab".repeat(32),
      REDIS_URL: "redis://127.0.0.1:6379",
    };
    expect(() => loadConfigFromEnv(baseEnv, [])).toThrow("PLUGIN_SIGNING_PUBLIC_KEY_PEM");
    expect(() =>
      loadConfigFromEnv({ ...baseEnv, PLUGIN_SIGNING_PUBLIC_KEY_PEM: "not-a-pem" }, []),
    ).toThrow("not a valid public key");
    const { publicKey: rsaKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const rsaPem = rsaKey.export({ type: "spki", format: "pem" }).toString();
    expect(() =>
      loadConfigFromEnv({ ...baseEnv, PLUGIN_SIGNING_PUBLIC_KEY_PEM: rsaPem }, []),
    ).toThrow("Ed25519");
    const { publicKey } = generateKeyPairSync("ed25519");
    const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const cfg = loadConfigFromEnv({ ...baseEnv, PLUGIN_SIGNING_PUBLIC_KEY_PEM: pubPem }, []);
    expect(cfg.pluginSigningPublicKeyPem).toBe(pubPem.trim());
    const escapedPem = pubPem.trim().replaceAll("\n", "\\n");
    const cfgFromEnvFile = loadConfigFromEnv(
      { ...baseEnv, PLUGIN_SIGNING_PUBLIC_KEY_PEM: escapedPem },
      [],
    );
    expect(cfgFromEnvFile.pluginSigningPublicKeyPem).toBe(pubPem.trim());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Request helpers scan Anthropic array system and Gemini systemInstruction", async () => {
  const seen: string[] = [];
  const antRes = await transformRequestTexts(
    {
      system: [{ type: "text", text: "secret system sk-proj-01234567890123456789" }],
      messages: [{ role: "user", content: "hi" }],
    },
    "messages",
    async (text) => {
      seen.push(text);
      return { blocked: false, text: text.replace("sk-proj-01234567890123456789", "[MASKED]") };
    },
  );
  expect(seen).toContain("secret system sk-proj-01234567890123456789");
  expect(JSON.stringify(antRes.body)).toContain("[MASKED]");

  const gemRes = await transformRequestTexts(
    {
      systemInstruction: { parts: [{ text: "gem sys SECRET" }] },
      contents: [{ role: "user", parts: [{ text: "hello" }] }],
    },
    "gemini",
    async (text) => ({ blocked: false, text: text.replace("SECRET", "[REDACTED]") }),
  );
  expect(JSON.stringify(gemRes.body)).toContain("[REDACTED]");
});

function snapshotSource(initial: ConfigSnapshot) {
  const source = { snapshot: initial, readStamp: true, readSnapshot: true };
  const manager = new SnapshotManager(
    {
      getEpoch: async () => source.snapshot.epoch,
      getEpochStamp: async () => {
        if (!source.readStamp) throw new Error("catalog unavailable");
        return { version: source.snapshot.epoch, lineageToken: source.snapshot.lineageToken! };
      },
      loadSnapshot: async () => {
        if (!source.readSnapshot) throw new Error("snapshot unavailable");
        return source.snapshot;
      },
    },
    "ab".repeat(32),
    0,
    {
      id: "freshness-test",
      repository: { report: async () => {}, stop: async () => {}, pruneStaleNodes: async () => 0 },
    },
  );
  return { source, manager };
}

test("successful catalog verification renews the six-second snapshot window across epoch changes and outages", async () => {
  const { source, manager } = snapshotSource(emptySnapshot(4, "original", ["p1"]));
  let now = 10_000;
  const clock = spyOn(performance, "now").mockImplementation(() => now);
  try {
    expect(manager.isFresh()).toBe(false);
    await manager.load();
    const startingTime = manager.verifiedAtSeconds();
    for (const [age, fresh] of [
      [5999, true],
      [6000, true],
      [6001, false],
    ] as const) {
      now = 10_000 + age;
      expect(manager.isFresh(), `verified age ${age} ms`).toBe(fresh);
    }
    source.readStamp = false;
    await manager.pollEpoch();
    expect(manager.isFresh()).toBe(false);
    expect(manager.verifiedAtSeconds()).toBe(startingTime);

    source.readStamp = true;
    await manager.pollEpoch();
    const refreshedTime = manager.verifiedAtSeconds();
    expect(manager.isFresh()).toBe(true);
    expect(refreshedTime - startingTime).toBeCloseTo(6.001, 3);

    now += 6001;
    source.snapshot = emptySnapshot(7, "after-publish", ["p1", "p2"]);
    source.readSnapshot = false;
    await manager.pollEpoch();
    expect(manager.isFresh()).toBe(false);
    expect(manager.verifiedAtSeconds()).toBe(refreshedTime);
    expect(manager.get().epoch).toBe(4);
    source.readSnapshot = true;
    await manager.pollEpoch();
    expect(manager.isFresh()).toBe(true);
    expect(manager.get().epoch).toBe(7);
    expect(manager.get().revokedPlugins).toEqual(new Set(["p1", "p2"]));
  } finally {
    clock.mockRestore();
    await manager.stop();
  }
});

test.each(["load", "pollEpoch"] as const)(
  "%s latches rollback, same-epoch lineage forks and revocation loss even after a later healthy publication",
  async (entry) => {
    const original = emptySnapshot(8, "original", ["p1", "p2"]);
    const cases = [
      [emptySnapshot(6, "prior", ["p1", "p2"]), "epoch moved backwards"],
      [emptySnapshot(8, "fork", ["p1", "p2"]), "epoch lineage diverged"],
      [emptySnapshot(11, "next", ["p2", "p3"]), "revocation history regressed"],
    ] as const;
    for (const [next, error] of cases) {
      const { source, manager } = snapshotSource(original);
      try {
        await manager.load();
        source.snapshot = next;
        if (entry === "load") await expect(manager.load()).rejects.toThrow(error);
        else await manager.pollEpoch();
        expect(manager.isDiverged(), error).toBe(true);
        expect(manager.isFresh(), error).toBe(false);
        source.snapshot = emptySnapshot(15, "restored", ["p1", "p2", "p3"]);
        await manager.pollEpoch();
        await expect(manager.load()).rejects.toThrow("epoch lineage diverged");
        expect(manager.get().epoch).toBe(8);
        expect(manager.get().lineageToken).toBe("original");
        expect(manager.get().revokedPlugins).toEqual(new Set(["p1", "p2"]));
        expect(manager.isFresh()).toBe(false);
      } finally {
        await manager.stop();
      }
    }
  },
);
