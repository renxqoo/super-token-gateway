import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { SQL } from "bun";
import { createIntelligentRoutingFixture, internalCall } from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("irchtl", false);

test("timed runtime override expires_at does not expire early under non-UTC runtime timezone", async () => {
  const prevTz = process.env.TZ;
  process.env.TZ = "Asia/Shanghai";
  const tzDb = new SQL(fx.makeConfig().databaseUrl, {
    max: 2,
    connection: { TimeZone: "Asia/Shanghai" },
  });
  const runtime = createGatewayRuntime({
    config: fx.makeConfig(),
    db: tzDb,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const call = async (m: string, p: string, b?: unknown) => {
      const r = await internalCall(runtime.internalApp, m, p, b, runtime.db);
      expect(r.status, JSON.stringify(r.data)).toBe(200);
      return r.data;
    };
    const tag = crypto.randomUUID().slice(0, 6);
    const acc = await call("PUT", "/internal/v1/upstream-accounts", {
      name: `tz-acc-${tag}`,
      state: "ACTIVE",
    });
    const ch = await call("PUT", "/internal/v1/channels", {
      account_id: acc.id,
      name: `tz-ch-${tag}`,
      adapter_version_id: builtinAdapterVersionId("openai_compatible"),
      base_url: "http://127.0.0.1:19999/unused",
      api_key: "sk-tz",
      rpm: 600,
      concurrency: 10,
      enabled: true,
    });
    const expectedMs = Date.now() + 3_600_000;
    const expiresAt = new Date(expectedMs).toISOString();
    await call("PUT", `/internal/v1/channels/${ch.id}/runtime-override`, {
      mode: "DRAINED",
      expires_at: expiresAt,
      reason: "non-utc timezone regression",
    });
    const summary = await call(
      "GET",
      `/internal/v1/health/channels/summary?window=1h&channel_id=${ch.id}`,
    );
    const item = (
      summary.channels as Array<{
        channel_id: string;
        effective_status: string;
        runtime_override: { mode: string; expires_at: string | null } | null;
      }>
    )[0];
    expect(item?.effective_status).toBe("DRAINED");
    expect(item?.runtime_override?.mode).toBe("DRAINED");
    expect(item?.runtime_override?.expires_at).toBe(expiresAt);
  } finally {
    if (prevTz === undefined) delete process.env.TZ;
    else process.env.TZ = prevTz;
    await runtime.close();
    await tzDb.close();
  }
});

test("summary API returns aligned per-channel red/amber/green timeline slots from minute rollups", async () => {
  const runtime = createGatewayRuntime({
    config: fx.makeConfig(),
    db: fx.db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const call = async (m: string, p: string, b?: unknown) => {
      const r = await internalCall(runtime.internalApp, m, p, b, runtime.db);
      expect(r.status, JSON.stringify(r.data)).toBe(200);
      return r.data;
    };
    const tag = crypto.randomUUID().slice(0, 6);
    const acc = await call("PUT", "/internal/v1/upstream-accounts", {
      name: `tl-acc-${tag}`,
      state: "ACTIVE",
    });
    const ch = await call("PUT", "/internal/v1/channels", {
      account_id: acc.id,
      name: `tl-ch-${tag}`,
      adapter_version_id: builtinAdapterVersionId("openai_compatible"),
      base_url: "http://127.0.0.1:19999/unused",
      api_key: "sk-tl",
      rpm: 600,
      concurrency: 10,
      enabled: true,
    });
    const nowMin = Math.floor(Date.now() / 60_000) * 60_000;
    const baseRollup = {
      node_id: "tl-node",
      channel_id: String(ch.id),
      model: `tl-model-${tag}`,
      connect_failures: 0,
      funding_failures: 0,
      quota_depleted_failures: 0,
      auth_failures: 0,
      rate_limit_failures: 0,
      saturated_failures: 0,
      upstream_5xx_failures: 0,
      logical_stream_failures: 0,
      first_content_timeouts: 0,
      stream_interruptions: 0,
      client_errors: 0,
      client_aborts: 0,
      failover_out_total: 0,
      failover_in_success_total: 0,
      in_place_cache_retries: 0,
      ambiguous_retry_blocked: 0,
      margin_guard_blocked: 0,
      subsidy_loss_atoms: "0",
      ttft_buckets: Array.from({ length: 14 }, () => 0),
      ttft_sum_ms: 0,
      ttft_count: 0,
      output_tokens_total: 0,
      generation_ms_total: 0,
      input_tokens_total: 0,
      cached_input_tokens_total: 0,
      cache_write_tokens_total: 0,
    };
    await runtime.healthStore.flushMinuteRollups([
      {
        ...baseRollup,
        bucket_minute: new Date(nowMin - 10 * 60_000).toISOString(),
        attempts_total: 20,
        success_total: 20,
        complete_deliveries: 20,
      },
      {
        ...baseRollup,
        bucket_minute: new Date(nowMin - 6 * 60_000).toISOString(),
        attempts_total: 10,
        success_total: 8,
        complete_deliveries: 8,
        rate_limit_failures: 2,
        failover_out_total: 2,
      },
      {
        ...baseRollup,
        bucket_minute: new Date(nowMin - 2 * 60_000).toISOString(),
        attempts_total: 10,
        success_total: 2,
        complete_deliveries: 2,
        upstream_5xx_failures: 8,
        failover_out_total: 6,
      },
    ]);
    const summary = await call(
      "GET",
      `/internal/v1/health/channels/summary?window=1h&channel_id=${ch.id}`,
    );
    const item = (
      summary.channels as Array<{
        channel_id: string;
        timeline: Array<{
          status: string;
          attempts: number;
          channel_failures: number;
          rate_limited_429: number;
          failover_out: number;
        }>;
      }>
    )[0]!;
    expect(item.timeline).toHaveLength(60);
    const statuses = new Set(item.timeline.map((slot) => slot.status));
    expect(statuses.has("ok")).toBe(true);
    expect(statuses.has("degraded")).toBe(true);
    expect(statuses.has("outage")).toBe(true);
    expect(statuses.has("empty")).toBe(true);
    const outageSlot = item.timeline.find((slot) => slot.status === "outage");
    expect(outageSlot).toMatchObject({
      attempts: 10,
      channel_failures: 8,
      failover_out: 6,
    });
  } finally {
    await runtime.close();
  }
});
