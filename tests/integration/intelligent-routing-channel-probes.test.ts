import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { expect, spyOn, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  createIntelligentRoutingFixture,
  internalCall,
  seedRoutingProperty,
  startMockUpstream,
} from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("irch_probes");

test.each([
  ["declared error", () => Response.json({ error: { code: "insufficient_quota" } })],
  ["provider rate limit", () => Response.json({ base_resp: { status_code: 1002 } })],
  ["provider auth rejection", () => Response.json({ base_resp: { status_code: 1004 } })],
  ["proxy login page", () => new Response("<html>Sign in</html>")],
  [
    "plain denial marked as JSON",
    () => new Response("Unauthorized", { headers: { "content-type": "application/json" } }),
  ],
  ["malformed JSON", () => new Response("{", { headers: { "content-type": "application/json" } })],
] as const)("symptom: a manual probe reports HTTP 200 %s as healthy", async (_kind, rejection) => {
  let respond = rejection;
  const upstream = startMockUpstream("manual-probe", () => respond());
  const runtime = createGatewayRuntime({ config: fx.makeConfig(), db: fx.db, wasmExecutor: null });
  try {
    await runtime.start();
    const account = await internalCall(
      runtime.internalApp,
      "PUT",
      "/internal/v1/upstream-accounts",
      {
        name: "manual-probe-" + crypto.randomUUID(),
      },
    );
    expect(account.status).toBe(200);
    const channel = await internalCall(runtime.internalApp, "PUT", "/internal/v1/channels", {
      account_id: account.data.id,
      name: "manual-probe-" + crypto.randomUUID(),
      base_url: upstream.url + "/minimax",
      adapter_version_id: builtinAdapterVersionId("minimax"),
      api_key: "fixture",
      concurrency: 1,
      rpm: 1,
    });
    expect(channel.status).toBe(200);
    const id = String(channel.data.id);
    const probe = () =>
      internalCall(runtime.internalApp, "POST", `/internal/v1/channels/${id}/probe`, {
        mode: "chat_minimal",
        upstream_model: "fixture",
        operation: "chat",
        timeout_ms: 1_000,
        recover_on_success: true,
      });
    runtime.router.recordCooldown(id, "quota_quarantine", 300_000);
    expect(await probe()).toMatchObject({
      status: 200,
      data: {
        http_status: 200,
        reachable: true,
        ok: false,
        recovered: false,
        probe_method: "POST",
      },
    });
    expect(runtime.router.peekAvailable(id)).toBe(false);

    respond = () =>
      Response.json({
        choices: [{ message: { content: "ready" } }],
        base_resp: { status_code: 0 },
      });
    expect(await probe()).toMatchObject({
      status: 200,
      data: { http_status: 200, reachable: true, ok: true, recovered: true },
    });
    expect(runtime.router.peekAvailable(id)).toBe(true);
  } finally {
    await runtime.close();
    await upstream.stop();
  }
});

test.each([
  { status: 402, code: "insufficient_quota" },
  { status: 429, code: "rate_limit_exceeded" },
  { status: 400, code: "insufficient_quota" },
  { status: 404, code: "model_not_found" },
  { status: 200, code: "body_timeout" },
  { status: 200, code: "long_insufficient_quota" },
])(
  "symptom: a reachable $status probe counts as recovery while the channel still rejects requests",
  async ({ status, code }) => {
    let probeResponse = () =>
      code === "body_timeout"
        ? new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode("{"));
              },
            }),
            { status },
          )
        : code === "long_insufficient_quota"
          ? Response.json({ error: { code: "insufficient_quota", message: "q".repeat(1200) } })
          : Response.json({ error: { code } }, { status });
    const upstream = startMockUpstream("probe-recovery", () => probeResponse());
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    let clock = Date.now();
    const time = spyOn(Date, "now").mockImplementation(() => clock);
    try {
      await runtime.start();
      const account = await internalCall(
        runtime.internalApp,
        "PUT",
        "/internal/v1/upstream-accounts",
        {
          name: "probe-recovery-" + crypto.randomUUID(),
        },
      );
      expect(account.status).toBe(200);
      const { data: channel, status: created } = await internalCall(
        runtime.internalApp,
        "PUT",
        "/internal/v1/channels",
        {
          account_id: account.data.id,
          name: "probe-channel-" + crypto.randomUUID(),
          base_url: upstream.url + "/openai",
          adapter_version_id: builtinAdapterVersionId("openai"),
          api_key: "fixture",
          concurrency: 1,
          rpm: 1,
          routing_policy: {
            health_probe: { success_threshold: 2, interval_ms: 5000, timeout_ms: 500 },
          },
        },
        runtime.db,
      );
      expect(created).toBe(200);
      const channelId = String(channel.id);
      runtime.router.recordCooldown(channelId, "quota_quarantine", 300_000);
      const probe = async (probed: number) => {
        const response = await internalCall(
          runtime.internalApp,
          "POST",
          "/internal/v1/health/channels/probe-due",
          {},
        );
        expect(response).toEqual({ status: 200, data: { probed } });
      };
      await probe(1);
      expect(runtime.router.peekAvailable(channelId)).toBe(false);
      probeResponse = () =>
        Response.json({
          object: "list",
          data: Array.from({ length: 120 }, (_, i) => ({ id: "model-" + i })),
        });
      await probe(0);
      clock += 5000;
      await probe(1);
      expect(runtime.router.peekAvailable(channelId)).toBe(false);
      clock += 5000;
      await probe(1);
      expect(runtime.router.snapshotChannelById(channelId)?.state).toBe("SLOW_START");
      expect(runtime.router.peekAvailable(channelId)).toBe(true);
    } finally {
      time.mockRestore();
      await runtime.close();
      await upstream.stop();
    }
  },
);

test.each([false, true])(
  "symptom: gateways duplicate billable probes or share a recovery streak across faults (new fault %s)",
  async (newFault) => {
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const upstream = startMockUpstream("billed-probe", async (request, call) => {
      expect(new URL(request.url).pathname.endsWith("/chat/completions")).toBe(true);
      if (call === 1) {
        started.resolve();
        await finish.promise;
      }
      return call === 2
        ? Response.json({ error: { code: "insufficient_quota" } }, { status: 429 })
        : Response.json({ choices: [{ message: { content: "ready" } }] });
    });
    const config = fx.makeConfig();
    const nodeB = createGatewayRuntime({ config, db: fx.db, wasmExecutor: null });
    const nodeA = createGatewayRuntime({
      config,
      db: fx.db,
      wasmExecutor: null,
      routerOptions: { onStateChange: (event) => nodeB.router.applyRemoteEvent(event) },
    });
    try {
      await nodeA.start();
      const created = await seedRoutingProperty(nodeA, [
        {
          upstream,
          cost: 1,
          retryPolicy: {},
          channelPolicy: {
            health_probe: {
              mode: "chat_minimal",
              timeout_ms: 5000,
              interval_ms: 5000,
              success_threshold: 2,
            },
          },
        },
      ]);
      const id = created.channels[0]!;
      await nodeB.start();
      nodeA.router.recordCooldown(id, "quota_quarantine", 30_000);
      expect(nodeB.router.peekAvailable(id)).toBe(false);
      const probe = (runtime: typeof nodeA) =>
        internalCall(runtime.internalApp, "POST", "/internal/v1/health/channels/probe-due", {});
      const first = probe(nodeA);
      try {
        await Promise.race([
          started.promise,
          first.then(({ status }) => {
            throw new Error(`Initial probe returned ${status} before reaching the upstream`);
          }),
        ]);
        expect(await probe(nodeB)).toEqual({ status: 200, data: { probed: 0 } });
        expect(upstream.calls()).toBe(1);
      } finally {
        finish.resolve();
        await first.catch(() => undefined);
      }
      expect(await first).toEqual({ status: 200, data: { probed: 1 } });
      expect(await probe(nodeB)).toEqual({ status: 200, data: { probed: 0 } });
      expect(upstream.calls()).toBe(1);
      const probeNext = async (node: typeof nodeA, calls: number, recovered: boolean) => {
        await fx.db`UPDATE public.channel_probe_claims
        SET next_probe_at = clock_timestamp() WHERE channel_id = ${id}::uuid`;
        expect(await probe(node)).toEqual({ status: 200, data: { probed: 1 } });
        expect(upstream.calls()).toBe(calls);
        expect(node.router.peekAvailable(id)).toBe(recovered);
      };
      await probeNext(nodeB, 2, false);
      await probeNext(nodeA, 3, false);
      if (newFault) nodeB.router.recordCooldown(id, "quota_quarantine", 30_000);
      await probeNext(nodeB, 4, !newFault);
      if (newFault) await probeNext(nodeB, 5, true);
    } finally {
      finish.resolve();
      await Promise.all([nodeA.close(), nodeB.close(), upstream.stop()]);
    }
  },
);

test.each([false, true])(
  "a billable probe streak requires two successes in one incident (new incident %s)",
  async (newIncident) => {
    const upstream = startMockUpstream("probe-incident", () =>
      Response.json({ choices: [{ message: { content: "ready" } }] }),
    );
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const {
        channels: [id],
      } = await seedRoutingProperty(runtime, [
        {
          upstream,
          cost: 1,
          retryPolicy: {},
          channelPolicy: {
            health_probe: {
              mode: "chat_minimal",
              timeout_ms: 5000,
              interval_ms: 5000,
              success_threshold: 2,
            },
          },
        },
      ]);
      expect(id).toBeDefined();
      const channelId = id!;
      runtime.router.recordCooldown(channelId, "quota_quarantine", 30_000);
      const probe = async () => {
        await fx.db`UPDATE public.channel_probe_claims
          SET next_probe_at = clock_timestamp() WHERE channel_id = ${channelId}::uuid`;
        expect(
          await internalCall(
            runtime.internalApp,
            "POST",
            "/internal/v1/health/channels/probe-due",
            {},
          ),
        ).toEqual({ status: 200, data: { probed: 1 } });
      };
      await probe();
      expect(runtime.router.peekAvailable(channelId)).toBe(false);
      if (newIncident) {
        runtime.router.resetChannel(channelId);
        runtime.router.recordCooldown(channelId, "quota_quarantine", 30_000);
      }
      await probe();
      expect(upstream.calls()).toBe(2);
      expect(runtime.router.peekAvailable(channelId)).toBe(!newIncident);
      if (newIncident) {
        await probe();
        expect(upstream.calls()).toBe(3);
        expect(runtime.router.peekAvailable(channelId)).toBe(true);
      }
    } finally {
      await Promise.all([runtime.close(), upstream.stop()]);
    }
  },
);
