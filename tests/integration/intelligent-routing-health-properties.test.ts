import { expect, spyOn, test } from "bun:test";
import { RedisClient } from "bun";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  createIntelligentRoutingFixture,
  internalCall,
  seedRoutingProperty,
  startMockUpstream,
  waitUntil,
} from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("irch_props", true);

test.each([
  { probe: undefined, quarantine: "quota", probeStatus: 200, probes: 0, recovered: false },
  { probe: "models", quarantine: "quota", probeStatus: 200, probes: 0, recovered: false },
  { probe: "models", quarantine: "auth", probeStatus: 200, probes: 1, recovered: true },
  { probe: "chat_minimal", quarantine: "quota", probeStatus: 402, probes: 1, recovered: false },
  { probe: "chat_minimal", quarantine: "quota", probeStatus: 429, probes: 1, recovered: false },
  { probe: "chat_minimal", quarantine: "quota", probeStatus: 400, probes: 1, recovered: false },
  { probe: "chat_minimal", quarantine: "quota", probeStatus: 200, probes: 1, recovered: true },
] as const)(
  "background probe mode=$probe after a $quarantine quarantine with probe HTTP $probeStatus recovers=$recovered",
  async ({ probe, quarantine, probeStatus, probes, recovered }) => {
    const upstream = startMockUpstream("probe", (_request, call) => {
      if (call === 1) {
        return quarantine === "auth"
          ? Response.json({ error: { code: "invalid_api_key" } }, { status: 401 })
          : Response.json({ error: { code: "insufficient_quota" } }, { status: 402 });
      }
      if (probeStatus !== 200) {
        return Response.json({ error: { code: "insufficient_quota" } }, { status: probeStatus });
      }
      return probe === "models"
        ? Response.json({ object: "list", data: [{ id: "m" }] })
        : Response.json({
            id: "probe",
            model: "m",
            choices: [
              { index: 0, message: { role: "assistant", content: "." }, finish_reason: "stop" },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          });
    });
    const runtime = createGatewayRuntime({
      config: fx.makeConfig({ mode: "all-in-one" }),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const { channels, request } = await seedRoutingProperty(runtime, [
        {
          upstream,
          cost: 2,
          ...(probe ? { routingPolicy: { health_probe: { enabled: true, mode: probe } } } : {}),
        },
      ]);
      const [channel] = channels;
      const track = quarantine === "auth" ? "auth_quarantine" : "quota_quarantine";
      const response = await request();
      expect(response.ok).toBe(false);
      await response.text();
      expect(runtime.router.snapshotChannelById(channel!)?.cooldown_reason).toBe(track);
      expect((await runtime.worker!.runOnce(false)).is_leader).toBe(true);
      expect(upstream.calls()).toBe(1 + probes);
      const health = runtime.router.snapshotChannelById(channel!)!;
      expect(health.cooldown_reason).toBe(recovered ? null : track);
      if (recovered) expect(health.state).toBe("SLOW_START");
    } finally {
      await runtime.close();
      await upstream.stop();
    }
  },
);

test.each([2, 4, 8])(
  "shared subsidy budget keeps its TTL after %i successful debits",
  async (count) => {
    const ns = `irch-sub-${crypto.randomUUID()}`;
    const runtime = createGatewayRuntime({
      config: fx.makeConfig({ redisUrl: fx.redisUrl, redisNamespace: ns }),
      db: fx.db,
      wasmExecutor: null,
    });
    const redis = new RedisClient(fx.redisUrl, { autoReconnect: false });
    try {
      await runtime.start();
      await waitUntil(() => runtime.cluster.isRedisConnected());
      const now = Date.UTC(2026, 11, 7, 12, 15);
      const limit = BigInt(count) * 100n;
      for (let index = 0; index < count; index++) {
        expect(
          (await runtime.cluster.consumeHourlySubsidyBudget("property", 100n, limit, now)).allowed,
        ).toBe(true);
      }
      const keys = (await redis.send("KEYS", [`${ns}:subsidy:property:*`])) as string[];
      expect(keys).toHaveLength(1);
      const key = keys[0]!;
      expect(Number(await redis.send("TTL", [key]))).toBeGreaterThan(0);
      expect(await redis.send("GET", [key])).toBe(limit.toString());
    } finally {
      redis.close();
      await runtime.close();
    }
  },
);

test.each(["minute", "hour"] as const)(
  "health timeseries aggregates every input row before emitting %s buckets",
  async (granularity) => {
    const channel = crypto.randomUUID();
    const from = "2026-01-03T10:00:00.000Z";
    const to = "2026-01-03T11:00:00.000Z";
    await fx.db`
      INSERT INTO public.channel_health_minute_rollups
        (bucket_minute, node_id, channel_id, model, attempts_total, success_total, complete_deliveries, subsidy_loss_atoms)
      SELECT ${from}::timestamptz, 'node', ${channel}::uuid, 'model-' || n, 2, 1, 1, 17
      FROM generate_series(1, 50001) AS n
      UNION ALL
      SELECT ${to}::timestamptz, 'node', ${channel}::uuid, 'model-last', 3, 2, 2, 31
    `;
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const query = new URLSearchParams({ channel_id: channel, from, to, granularity });
      const result = await internalCall(
        runtime.internalApp,
        "GET",
        `/internal/v1/health/channels/timeseries?${query}`,
      );
      expect(result.status).toBe(200);
      expect(result.data.items).toMatchObject([
        {
          bucket: from,
          attempts_total: 100002,
          success_total: 50001,
          subsidy_loss_atoms: "850017",
        },
        { bucket: to, attempts_total: 3, success_total: 2, subsidy_loss_atoms: "31" },
      ]);
      expect(result.data.items).toHaveLength(2);
    } finally {
      await fx.db`DELETE FROM public.channel_health_minute_rollups WHERE channel_id = ${channel}::uuid`;
      await runtime.close();
    }
  },
);

test.each([false, true])(
  "standalone background probes obey the enabled=%s policy, interval, and recovery threshold",
  async (enabled) => {
    const observations: { method: string; body: unknown }[] = [];
    const source = startMockUpstream("policy-probe", async (request) => {
      const body = request.method === "POST" ? await request.json() : null;
      observations.push({ method: request.method, body });
      if (observations.length === 1) {
        return Response.json({ error: { code: "insufficient_quota" } }, { status: 402 });
      }
      return Response.json({ ok: true });
    });
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    let clock: ReturnType<typeof spyOn<typeof Date, "now">> | undefined;
    try {
      await runtime.start();
      const {
        channels: [channelId],
        request,
      } = await seedRoutingProperty(runtime, [
        {
          upstream: source,
          cost: 2,
          routingPolicy: {
            health_probe: {
              enabled,
              interval_ms: 5_000,
              success_threshold: 2,
              mode: "chat_minimal",
            },
          },
        },
      ]);
      const response = await request();
      expect(response.ok).toBe(false);
      await response.text();
      expect(runtime.router.snapshotChannelById(channelId!)?.cooldown_reason).toBe(
        "quota_quarantine",
      );
      const now = Date.now();
      clock = spyOn(Date, "now").mockReturnValue(now);
      const path = "/internal/v1/health/channels/probe";
      expect(await internalCall(runtime.internalApp, "GET", path)).toMatchObject({
        status: 200,
        data: { due: enabled },
      });
      expect(await internalCall(runtime.internalApp, "POST", path, {})).toMatchObject({
        status: 200,
        data: { probed: Number(enabled) },
      });
      expect(runtime.router.snapshotChannelById(channelId!)?.cooldown_reason).toBe(
        "quota_quarantine",
      );
      clock.mockReturnValue(now + 4_999);
      expect(await internalCall(runtime.internalApp, "GET", path)).toMatchObject({
        data: { due: false },
      });
      clock.mockReturnValue(now + 5_000);
      expect(await internalCall(runtime.internalApp, "GET", path)).toMatchObject({
        data: { due: enabled },
      });
      expect(await internalCall(runtime.internalApp, "POST", path, {})).toMatchObject({
        status: 200,
        data: { probed: Number(enabled) },
      });
      expect(observations.slice(1)).toEqual(
        enabled
          ? [
              { method: "POST", body: expect.objectContaining({ max_completion_tokens: 1 }) },
              { method: "POST", body: expect.objectContaining({ max_completion_tokens: 1 }) },
            ]
          : [],
      );
      expect(runtime.router.snapshotChannelById(channelId!)?.cooldown_reason).toBe(
        enabled ? null : "quota_quarantine",
      );
    } finally {
      clock?.mockRestore();
      await runtime.close();
      await source.stop();
    }
  },
);

test.each([120, 220])(
  "SSE TTFT includes the %i ms wait for real content after headers",
  async (delay) => {
    const content = Promise.withResolvers<void>();
    const encoder = new TextEncoder();
    const source = startMockUpstream(
      "timing",
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            async start(controller) {
              controller.enqueue(encoder.encode(": ping\n\n"));
              await content.promise;
              controller.enqueue(
                encoder.encode(
                  'data: {"id":"timing","model":"m","choices":[{"index":0,"delta":{"content":"hello"},"finish_reason":null}]}\n\n' +
                    'data: {"id":"timing","model":"m","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":4,"completion_tokens":1,"total_tokens":5}}\n\n' +
                    "data: [DONE]\n\n",
                ),
              );
              controller.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const { channels, request } = await seedRoutingProperty(runtime, [
        { upstream: source, cost: 2 },
      ]);
      const response = await request({ stream: true });
      await Bun.sleep(delay);
      content.resolve();
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("[DONE]");
      await runtime.healthCollector.flush();
      const summary = await internalCall(
        runtime.internalApp,
        "GET",
        `/internal/v1/health/channels/summary?channel_id=${channels[0]}`,
      );
      expect(summary.status).toBe(200);
      expect(summary.data.overall).toMatchObject({ attempts_total: 1, complete_deliveries: 1 });
      expect((summary.data.overall as { avg_ttft_ms: number }).avg_ttft_ms).toBeGreaterThanOrEqual(
        delay - 10,
      );
    } finally {
      content.resolve();
      await runtime.close();
      await source.stop();
    }
  },
);
