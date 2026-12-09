import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  createIntelligentRoutingFixture,
  fetchChargeRow,
  internalCall,
  seedRoutingProperty,
  startMockUpstream,
} from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("routing_permit_rejection", true);

test.each([
  { reason: "rpm", at: "main", expectedChannel: 1, sent: [1] },
  { reason: "rpm", at: "backup", expectedChannel: 2, sent: [0, 2] },
  { reason: "rpm", at: "all", expectedChannel: null, sent: [] },
  { reason: "concurrency", at: "main", expectedChannel: 1, sent: [1] },
  { reason: "concurrency", at: "backup", expectedChannel: 2, sent: [0, 2] },
  { reason: "concurrency", at: "all", expectedChannel: null, sent: [] },
  { reason: "unavailable", at: "main", expectedChannel: null, sent: [] },
  { reason: "unavailable", at: "backup", expectedChannel: null, sent: [0] },
] as const)(
  "routing distinguishes $reason rejection at $at before retrying",
  async ({ reason, at, expectedChannel, sent }) => {
    const delivered: number[] = [];
    const costs = [10, 20, 40];
    const upstreams = costs.map((_, index) =>
      startMockUpstream(`permit-${index}`, () => {
        delivered.push(index);
        if (index === 0)
          return Response.json({ error: { message: "unavailable" } }, { status: 503 });
        return Response.json({
          id: `permit-${index}`,
          model: "m",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: `permit-${index}` },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        });
      }),
    );
    const runtime = createGatewayRuntime({
      config: fx.makeConfig({ redisUrl: fx.redisUrl, redisNamespace: crypto.randomUUID() }),
      db: fx.db,
      wasmExecutor: null,
    });
    const held: (() => void)[] = [];
    try {
      await runtime.start();
      const limits = {
        rpm: reason === "rpm" ? 1 : 100,
        concurrency: reason === "concurrency" ? 1 : 10,
      };
      const fixture = await seedRoutingProperty(
        runtime,
        upstreams.map((upstream, index) => ({
          upstream,
          cost: costs[index]!,
          ...limits,
          retryPolicy: {},
        })),
      );
      const scopes = fixture.channels.map((id) => `channel:${id}`);
      const denied = new Set(at === "all" ? scopes : [scopes[at === "main" ? 0 : 1]!]);
      const acquire = runtime.cluster.acquireRateLimit.bind(runtime.cluster);
      for (const scope of denied) {
        if (reason === "unavailable") continue;
        const permit = await acquire(scope, { ...limits, tpm: Number.MAX_SAFE_INTEGER }, 1, 30_000);
        if (!permit.ok) throw new Error(`Could not preoccupy the fixture permit: ${permit.reason}`);
        held.push(permit.release);
      }
      const checked: string[] = [];
      runtime.cluster.acquireRateLimit = async (scope, ...args) => {
        if (scopes.includes(scope)) checked.push(scope);
        if (reason === "unavailable" && denied.has(scope))
          return { ok: false, reason: "unavailable" };
        return acquire(scope, ...args);
      };
      const response = await fixture.request({}, {});
      const body = await response.json();
      const requestId = response.headers.get("x-request-id")!;
      expect(delivered).toEqual([...sent]);
      if (expectedChannel !== null) {
        expect(response.status, JSON.stringify(body)).toBe(200);
        expect(await fetchChargeRow(fx.db, requestId)).toMatchObject({
          outcome: "SETTLED",
          channel_id: fixture.channels[expectedChannel],
          customer_atoms: "100",
          supplier_cost_atoms: String(costs[expectedChannel]),
        });
      } else {
        expect(response.status, JSON.stringify(body)).toBe(reason === "unavailable" ? 503 : 429);
        expect(body).toMatchObject({
          error: {
            code: reason === "unavailable" ? "rate_limit_unavailable" : "channel_saturated",
          },
        });
        expect(await runtime.queries.getRequestBilling(requestId)).toMatchObject({
          hold: { state: "RELEASED" },
          charge: null,
        });
      }
      if (reason === "unavailable") {
        expect(checked).toEqual(scopes.slice(0, at === "main" ? 1 : 2));
      }
    } finally {
      for (const release of held) release();
      await runtime.close();
      await Promise.all(upstreams.map((upstream) => upstream.stop()));
    }
  },
);

test.each([
  {
    state: "ACTIVE",
    funded: false,
    backup: false,
    status: 503,
    code: "supplier_insufficient_balance",
  },
  { state: "RECONCILE_REQUIRED", funded: false, backup: false, status: 503, code: "no_route" },
  { state: "ACTIVE", funded: false, backup: true, status: 200, code: undefined },
  { state: "RECONCILE_REQUIRED", funded: false, backup: true, status: 200, code: undefined },
  { state: "ACTIVE", funded: true, backup: false, status: 200, code: undefined },
] as const)(
  "supplier admission with $state, funding $funded and backup $backup returns $status",
  async ({ state, funded, backup, status, code }) => {
    const head = startMockUpstream("supplier-admission-head");
    const tail = startMockUpstream("supplier-admission-tail");
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const fixture = await seedRoutingProperty(runtime, [
        { upstream: head, unfunded: !funded, cost: 10, retryPolicy: {} },
        ...(backup ? [{ upstream: tail, cost: 40, retryPolicy: {} }] : []),
      ]);
      if (state !== "ACTIVE") {
        const supplier = runtime.snapshot.get().channels.get(fixture.channels[0]!)!.account_id;
        const account = runtime.snapshot.get().accounts.get(supplier)!;
        const updated = await internalCall(
          runtime.internalApp,
          "PUT",
          "/internal/v1/upstream-accounts",
          {
            id: supplier,
            name: account.name,
            state,
          },
        );
        expect(updated.status).toBe(200);
      }
      const response = await fixture.request({}, {});
      const body = await response.json();
      expect(response.status, JSON.stringify(body)).toBe(status);
      expect(head.calls()).toBe(funded ? 1 : 0);
      expect(tail.calls()).toBe(backup ? 1 : 0);
      const requestId = response.headers.get("x-request-id")!;
      if (code) {
        expect(body).toMatchObject({ error: { code } });
        const billed = await runtime.queries.getRequestBilling(requestId);
        expect(billed.charge).toBeNull();
        expect(billed.hold).toBeNull();
      } else {
        expect(await fetchChargeRow(fx.db, requestId)).toMatchObject({
          channel_id: fixture.channels[backup ? 1 : 0],
          customer_atoms: "100",
          supplier_cost_atoms: backup ? "40" : "10",
        });
      }
    } finally {
      await runtime.close();
      await Promise.all([head.stop(), tail.stop()]);
    }
  },
);
