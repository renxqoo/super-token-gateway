import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { createMockApp } from "../../apps/mock-providers/src/app.ts";
import { seedProductionBenchmarkCatalog } from "../../scripts/bench-prod-catalog.ts";
import { localInternalCredentials } from "../../scripts/local-internal-auth.ts";
import { makeConfig } from "./cluster-and-media-fixture.ts";
import { withLedgerDb } from "./ledger-fixture.ts";

async function withBenchmarkCatalog(
  run: (fixture: {
    seed: () => ReturnType<typeof seedProductionBenchmarkCatalog>;
    infer: (key: string, model: string) => Promise<Response>;
    failProbe: () => Promise<void>;
  }) => Promise<void>,
) {
  await withLedgerDb(async (db, databaseUrl) => {
    const token = crypto.randomUUID() + crypto.randomUUID();
    const adminHeaders = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json" as const,
    };
    const config = makeConfig({
      databaseUrl,
      redisUrl: "",
      internalCredentials: localInternalCredentials(token),
    });
    const runtime = createGatewayRuntime({ db, config, wasmExecutor: null });
    await using primary = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: createMockApp(token).app.fetch,
    });
    await using peer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: createMockApp(token).app.fetch,
    });
    try {
      await runtime.start();
      await using admin = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: runtime.internalApp.fetch,
      });
      await run({
        seed: () =>
          seedProductionBenchmarkCatalog({
            internalPorts: [admin.port!],
            adminHeaders,
            mockPorts: [primary.port!, peer.port!],
            baseEnv: { MOCK_CONTROL_TOKEN: token },
            maxInFlight: 2000,
            mockNodes: 2,
            upstreamDelayMs: 0,
            longStreamMs: 2500,
            isMixed: false,
            billingAccountCount: 1,
            webhookOverlapBytes: null,
          }),
        async infer(key, model) {
          return runtime.publicApp.fetch(
            new Request("http://gateway.local/v1/chat/completions", {
              method: "POST",
              headers: { ...adminHeaders, authorization: `Bearer ${key}` },
              body: JSON.stringify({
                model,
                messages: [{ role: "user", content: "benchmark" }],
                max_tokens: 32,
              }),
            }),
          );
        },
        async failProbe() {
          const response = await fetch(new URL("/__control/probe", peer.url), {
            method: "POST",
            headers: adminHeaders,
            body: JSON.stringify({ status: 503 }),
          });
          expect(await response.json()).toEqual({ probe_status: 503 });
        },
      });
    } finally {
      await runtime.close();
    }
  });
}

test("property: benchmark primary and failover requests do not return no_route on a fresh catalog", () =>
  withBenchmarkCatalog(async ({ seed, infer }) => {
    const { keys } = await seed();
    for (const model of ["bprod-fast", "bprod-failover"]) {
      const response = await infer(keys[0]!, model);
      const result = await response.json();
      expect(response.status, JSON.stringify(result)).toBe(200);
      expect(result).toMatchObject({ model, choices: [{ finish_reason: "stop" }] });
    }
  }));

test("benchmark setup rejects an unverified peer before running load", () =>
  withBenchmarkCatalog(async ({ seed, failProbe }) => {
    await failProbe();
    await expect(seed()).rejects.toThrow(/bprod-primary-2.*503/);
  }));
