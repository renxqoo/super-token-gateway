import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  consumeChatStream,
  createIntelligentRoutingFixture,
  fetchChargeRow,
  internalCall,
  seedRoutingProperty,
} from "./intelligent-routing-fixture.ts";
import {
  listenLiveGateway,
  liveCatalogUrl,
  liveChat,
  liveRelay,
  liveRequestCap,
  seedDirectDeepSeek,
  smallChat,
} from "./helpers/live-deepseek-routing.ts";

const model = process.env.LIVE_DEEPSEEK_MODEL;
if (!model)
  throw new Error("Set LIVE_DEEPSEEK_MODEL before explicitly running this paid verification");
liveCatalogUrl();
const fx = createIntelligentRoutingFixture("live_deepseek_routing", true);

type Routed = Awaited<ReturnType<typeof seedRoutingProperty>>;
type Relay = ReturnType<typeof liveRelay>;

function quotaError() {
  return Response.json({ error: { code: "insufficient_quota" } }, { status: 402 });
}

async function expectSuccess(response: Response, channelId: string, stream = false) {
  if (response.status !== 200) {
    const body = (await response.json().catch(() => null)) as { error?: { code?: string } } | null;
    expect(response.status, body?.error?.code ?? "upstream returned no JSON error code").toBe(200);
  }
  const requestId = response.headers.get("x-request-id")!;
  if (stream) {
    const result = await consumeChatStream(response);
    expect(result.done).toBe(true);
    expect(result.errorCode).toBeNull();
    expect(result.text.trim().length > 0).toBe(true);
  } else {
    const body = (await response.json()) as { choices?: { message?: { content?: string } }[] };
    expect((body.choices?.[0]?.message?.content?.trim().length ?? 0) > 0).toBe(true);
  }
  const charge = await fetchChargeRow(fx.db, requestId);
  expect(charge.channel_id).toBe(channelId);
  expect(BigInt(charge.customer_atoms) > 0n).toBe(true);
}

async function expectError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  const body = (await response.json()) as { error?: { code?: string } };
  expect(body.error?.code).toBe(code);
  const requestId = response.headers.get("x-request-id");
  const [count] = await fx.db<{ charges: number }[]>`
    SELECT COUNT(*)::int AS charges FROM public.billing_charges WHERE request_id = ${requestId}::uuid
  `;
  expect(count?.charges).toBe(0);
  return requestId;
}

type Fault = NonNullable<Parameters<Relay["mock"]>[1]>;

const transientFaults: [string, Fault][] = [
  [
    "429 with Retry-After",
    () =>
      Response.json(
        { error: { code: "rate_limit" } },
        { status: 429, headers: { "retry-after": "1" } },
      ),
  ],
  ["503 from provider", () => Response.json({ error: { code: "overloaded" } }, { status: 503 })],
  [
    "529 with an opaque HTML body",
    () =>
      new Response("<h1>edge failure</h1>", {
        status: 529,
        headers: { "content-type": "text/html" },
      }),
  ],
  [
    "provider response timeout",
    async () => {
      await Bun.sleep(450);
      return new Response("late", { status: 503 });
    },
  ],
];

const sseQuota: Fault = () =>
  new Response('event: error\ndata: {"error":{"code":"insufficient_quota"}}\n\n', {
    headers: { "content-type": "text/event-stream" },
  });

const streamQuotaRule = {
  when_http_status: [200],
  path: "error.code",
  equals: "insufficient_quota",
  retry_kind: "quota_depleted",
  execution: "NOT_EXECUTED",
};

const hardFaults: { label: string; scope: string; reason: string; stream?: true; fault: Fault }[] =
  [
    {
      label: "invalid upstream credential (401)",
      scope: "channel",
      reason: "auth_error",
      fault: () => Response.json({ error: { code: "invalid_api_key" } }, { status: 401 }),
    },
    {
      label: "quota error inside JSON HTTP 200",
      scope: "route",
      reason: "upstream_quota_depleted",
      fault: () => Response.json({ error: { code: "insufficient_quota" } }),
    },
    {
      label: "missing upstream model (404)",
      scope: "route",
      reason: "model_unavailable",
      fault: () => Response.json({ error: { code: "model_not_found" } }, { status: 404 }),
    },
    {
      label: "quota SSE error before content",
      scope: "route",
      reason: "upstream_quota_depleted",
      stream: true,
      fault: sseQuota,
    },
  ];

const invalidBodies: [label: string, code: string, fault: Fault][] = [
  [
    "unexpected JSON schema behind HTTP 200",
    "invalid_upstream",
    () => Response.json({ arbitrary: ["unknown_response"] }),
  ],
  [
    "truncated JSON",
    "invalid_upstream_json",
    () => new Response('{"choices": [', { headers: { "content-type": "application/json" } }),
  ],
];

test("local gateway and fault-injection channels route to configured live DeepSeek with auditable outcomes", async () => {
  await using resources = new AsyncDisposableStack();
  const config = fx.makeConfig({
    redisUrl: fx.redisUrl,
    attemptTimeoutMs: 12_000,
    defaultFirstContentTimeoutMs: 12_000,
  });
  const runtime = createGatewayRuntime({
    config,
    db: fx.db,
    wasmExecutor: null,
    routerOptions: { failureThreshold: 1 },
  });
  resources.defer(() => runtime.close());
  await runtime.start();
  const server = listenLiveGateway(runtime);
  resources.defer(() => server.stop(true));
  expect((await fetch(new URL("/readyz", server.url))).status).toBe(200);
  const direct = await seedDirectDeepSeek(runtime, model);
  const relay = liveRelay(server.url, direct);
  const send = (routed: Routed, payload: object = {}, origin = server.url) =>
    liveChat(origin, routed.apiKey, { ...smallChat, model: routed.model, ...payload });
  const mock = (...args: Parameters<Relay["mock"]>) => {
    const instance = relay.mock(...args);
    resources.defer(instance.stop);
    return instance;
  };
  const outbound = (upstream: ReturnType<Relay["mock"]>, retryPolicy: object = {}) => ({
    upstream,
    cost: 1,
    retryPolicy: {
      retry_on_ambiguous: true,
      ambiguous_retry_max_input_tokens: 256,
      ambiguous_retry_max_cost_atoms: "1000",
      ...retryPolicy,
    },
  });
  const check = (label: string) =>
    console.log(JSON.stringify({ verified: label, live_calls: relay.sent() }));

  await expectSuccess(await relay.send(smallChat), direct.channelId);
  check("direct live Chat and usage settlement");

  const primary = mock("live-quota", quotaError);
  const secondary = mock("live-healthy");
  const fallback = await seedRoutingProperty(runtime, [outbound(primary), outbound(secondary)]);
  await expectSuccess(await send(fallback), fallback.channels[1]!);
  const [hard] = await fx.db<{ scope: string; reason: string }[]>`
    SELECT scope, reason FROM public.route_quarantines WHERE origin_channel_id = ${fallback.channels[0]}::uuid
  `;
  expect(hard).toEqual({ scope: "route", reason: "upstream_quota_depleted" });
  const initialPrimary = primary.calls();
  await expectSuccess(
    await send(fallback, { stream: true, stream_options: { include_usage: true } }),
    fallback.channels[1]!,
    true,
  );
  expect(primary.calls()).toBe(initialPrimary);
  check("402 isolates the primary, live backup succeeds in JSON and SSE");

  const solo = mock("live-only", quotaError);
  const single = await seedRoutingProperty(runtime, [outbound(solo)]);
  await expectError(await send(single), 502, "upstream_quota_depleted");
  const route = runtime.snapshot.get().routesByModel.get(single.model)![0]!;
  await fx.db`UPDATE public.route_quarantines SET retry_at = clock_timestamp() - interval '1 second' WHERE scope_id = ${route.id}::uuid`;
  const cold = createGatewayRuntime({ config, db: fx.db, wasmExecutor: null });
  resources.defer(() => cold.close());
  await cold.start();
  const coldServer = listenLiveGateway(cold);
  resources.defer(() => coldServer.stop(true));
  const probePath = `/internal/v1/channels/${single.channels[0]}/probe`;
  expect(
    await internalCall(cold.internalApp, "POST", probePath, {
      mode: "models",
      recover_on_success: true,
    }),
  ).toMatchObject({ status: 200, data: { ok: true, recovered: false } });
  await expectError(await send(single, {}, coldServer.url), 503, "no_route");
  expect(solo.calls()).toBe(2);
  const verify = () =>
    internalCall(cold.internalApp, "POST", probePath, {
      mode: "chat_minimal",
      route_id: route.id,
      operation: "chat",
      recover_on_success: true,
    });
  expect(await verify()).toMatchObject({
    status: 200,
    data: { ok: false, recovered: false, http_status: 402 },
  });
  await expectError(await send(single, {}, coldServer.url), 503, "no_route");
  await fx.db`UPDATE public.route_quarantines SET retry_at = clock_timestamp() - interval '1 second' WHERE scope_id = ${route.id}::uuid`;
  solo.setFault();
  expect(await verify()).toMatchObject({ status: 200, data: { ok: true, recovered: true } });
  await expectSuccess(await send(single, {}, coldServer.url), single.channels[0]!);
  check(
    "single-route 502 then 503, cold node and GET models stay blocked, real POST reopens the route",
  );

  for (const { label, fault, reason, scope, stream } of hardFaults) {
    const failing = mock(label, fault);
    const transparent = mock("live-hard-backup");
    const automatic = reason === "auth_error";
    const seeded = await seedRoutingProperty(runtime, [
      {
        ...outbound(failing),
        ...(automatic && { channelPolicy: { health_probe: { mode: "chat_minimal" } } }),
        ...(stream && { adapterOverrides: { error_rules: [streamQuotaRule] } }),
      },
      outbound(transparent),
    ]);
    await expectSuccess(
      await send(seeded, stream ? { stream, stream_options: { include_usage: true } } : {}),
      seeded.channels[1]!,
      stream,
    );
    const [row] = await fx.db<{ scope: string; reason: string }[]>`
      SELECT scope, reason FROM public.route_quarantines WHERE origin_channel_id = ${seeded.channels[0]}::uuid
    `;
    expect(row).toEqual({ scope, reason });
    check(`${label} sets ${scope} quarantine and fails over to the live model`);
    if (automatic) {
      await fx.db`UPDATE public.route_quarantines SET retry_at = clock_timestamp() - interval '1 second' WHERE origin_channel_id = ${seeded.channels[0]}::uuid`;
      const health = "/internal/v1/health/channels/probe-due";
      failing.setFault();
      const probeNode = createGatewayRuntime({ config, db: fx.db, wasmExecutor: null });
      resources.defer(() => probeNode.close());
      await probeNode.start();
      const probeServer = listenLiveGateway(probeNode);
      resources.defer(() => probeServer.stop(true));
      expect(await internalCall(probeNode.internalApp, "POST", health, {})).toMatchObject({
        status: 200,
        data: { probed: 1 },
      });
      await expectSuccess(await send(seeded, {}, probeServer.url), seeded.channels[0]!);
      check("Worker probe executes the real model before restoring the credential scope");
    }
  }

  const noRule = mock("unconfigured-sse-quota", sseQuota);
  const noSseBackup = mock("unused-sse-backup");
  const unconfigured = await seedRoutingProperty(runtime, [
    outbound(noRule),
    outbound(noSseBackup),
  ]);
  const unconfiguredStream = await send(unconfigured, { stream: true });
  expect(unconfiguredStream.status).toBe(200);
  const quotaStream = await consumeChatStream(unconfiguredStream);
  expect(quotaStream.text).toBe("");
  expect(quotaStream.done).toBe(false);
  expect(quotaStream.errorCode).toBe("upstream_quota_depleted");
  expect(noSseBackup.calls()).toBe(0);
  const [streamIncident] = await fx.db<{ reason: string }[]>`
    SELECT reason FROM public.route_quarantines WHERE origin_channel_id = ${unconfigured.channels[0]}::uuid
  `;
  expect(streamIncident?.reason).toBe("upstream_quota_depleted");
  check("SSE quota without an error rule is quarantined, but fallback is not attempted");

  for (const [label, fault] of transientFaults) {
    const failing = mock(label, fault);
    const transparent = mock("live-backup");
    const seeded = await seedRoutingProperty(runtime, [
      outbound(
        failing,
        label === "provider response timeout" ? { first_content_timeout_ms: 250 } : {},
      ),
      outbound(transparent),
    ]);
    await expectSuccess(await send(seeded), seeded.channels[1]!);
    expect(failing.calls()).toBe(1);
    expect(transparent.calls()).toBe(1);
    const records =
      await fx.db`SELECT reason FROM public.route_quarantines WHERE origin_channel_id = ${seeded.channels[0]}::uuid`;
    expect(records).toHaveLength(0);
    check(`${label} fails over once without hard quarantine`);
  }

  for (const [label, code, fault] of invalidBodies) {
    const failing = mock(label, fault);
    const transparent = mock("live-unused-backup");
    const seeded = await seedRoutingProperty(runtime, [outbound(failing), outbound(transparent)]);
    const requestId = await expectError(await send(seeded), 502, code);
    const [hold] = await fx.db<{ state: string }[]>`
      SELECT state FROM public.billing_holds WHERE request_id = ${requestId}::uuid
    `;
    expect(hold?.state).toBe("UNKNOWN");
    expect(failing.calls()).toBe(1);
    expect(transparent.calls()).toBe(0);
    check(`${label} returns ${code}, holds reconciliation and does not replay`);
  }

  const clientReject = mock("live-client-input", () =>
    Response.json({ error: { code: "invalid_request_error" } }, { status: 400 }),
  );
  const neverSent = mock("live-must-not-dispatch");
  const invalid = await seedRoutingProperty(runtime, [outbound(clientReject), outbound(neverSent)]);
  await expectError(await send(invalid), 400, "upstream_client_error");
  expect(neverSent.calls()).toBe(0);
  check("client rejection does not replay");

  const broken = mock("live-broken-stream", undefined, {
    output: "visible-before-interruption",
    truncate: true,
    firstEventDelayMs: 15,
    chunkDelayMs: 15,
  });
  const streaming = await seedRoutingProperty(runtime, [outbound(broken), outbound(neverSent)]);
  const streamed = await send(streaming, { stream: true });
  expect(streamed.status).toBe(200);
  const interrupted = await consumeChatStream(streamed);
  expect(interrupted.text).toContain("visible-before-interruption");
  expect(interrupted.done).toBe(false);
  expect(interrupted.errorCode).toBeTruthy();
  expect(neverSent.calls()).toBe(0);
  check("SSE interruption after client output does not replay");

  const usable = relay.calls.filter((item) => item.status === 200);
  expect(usable).toHaveLength(relay.sent());
  expect(relay.sent()).toBeLessThanOrEqual(liveRequestCap);
  for (const call of usable) {
    const charge = await fetchChargeRow(fx.db, call.requestId!);
    expect(charge.channel_id).toBe(direct.channelId);
    expect(BigInt(charge.usage.output_tokens!) > 0n).toBe(true);
  }
  const [conservation] = await fx.db<{ unbalanced: number }[]>`
    SELECT COUNT(*)::int AS unbalanced FROM (
      SELECT journal_id FROM public.ledger_entries GROUP BY journal_id HAVING SUM(atoms) <> 0
    ) AS groups
  `;
  expect(conservation?.unbalanced).toBe(0);
  check("all live attempts and both levels of ledger are balanced");
}, 120_000);
