import { runManualRouteRecovery } from "../route-recovery-probe.ts";
import { compileProviderBinding, planInferenceProbe } from "@gateway/ai";
import { resolvePinnedProviderPlugin } from "@gateway/plugin-engine";
import { expect, test } from "bun:test";
import { SmartRouter } from "@gateway/runtime";
import { makeGatewayFixture } from "./output-clamping-fixture.ts";
import { probeChannelConnectivity } from "../channel-probe.ts";
import { addBuiltinPlugin, makeSnapshot } from "./proxy-fixture.ts";

function channelFixture(
  baseUrl: string,
  status: number,
  adapterConfig: Record<string, unknown> = {},
) {
  const snapshot = makeSnapshot(1, [], []);
  snapshot.channels.set("channel", {
    id: "channel",
    account_id: "account",
    name: "Compatible Anthropic",
    adapter_version_id: addBuiltinPlugin(snapshot, "anthropic"),
    base_url: baseUrl,
    secret_ciphertext: "fixture-ciphertext",
    rpm: 60,
    concurrency: 4,
    state: "ACTIVE",
    connection_revision: 1,
    verified_connection_revision: 1,
    routing_policy: {},
    adapter_config: adapterConfig,
    config_revision: 1,
  });
  const requests: Request[] = [];
  const deps = {
    config: { allowPrivateUpstreams: false, privateUpstreamCidrs: [] },
    snapshot: {
      isLoaded: () => true,
      get: () => snapshot,
      load: async () => snapshot,
      decryptChannelSecret: () => "fixture-key",
    },
    transport: {
      async fetch(url: URL, init: RequestInit) {
        requests.push(new Request(url, init));
        return Response.json({ object: "list", data: [{ id: "deepseek-flash" }] }, { status });
      },
    },
  };
  return { deps, requests };
}

test("a channel probe rejects an unavailable bound adapter without making a request", async () => {
  const { deps, requests } = channelFixture("https://proxy.example.test", 200);
  const channel = deps.snapshot.get().channels.get("channel")!;
  deps.snapshot.get().plugins.delete(channel.adapter_version_id);
  const result = await probeChannelConnectivity(deps, "channel", { timeout_ms: 1000 });
  expect(result).toMatchObject({ status: 400, body: { error: { code: "unknown_provider" } } });
  expect(requests).toHaveLength(0);
});

const originRelativeBearerProbe = {
  model_list_probe: {
    path: "/models",
    origin_relative: true,
    auth: { scheme: "bearer" },
  },
};

test.each(["https://proxy.example.test/anthropic", "https://proxy.example.test/anthropic/"])(
  "declarative model_list_probe resolves origin-relative path and auth override for %s",
  async (base) => {
    const { deps, requests } = channelFixture(base, 200, originRelativeBearerProbe);
    const result = await probeChannelConnectivity(deps, "channel", { timeout_ms: 1000 });

    expect(
      requests.map((request) => ({
        method: request.method,
        url: request.url,
        authorization: request.headers.get("authorization"),
        apiKey: request.headers.get("x-api-key"),
      })),
    ).toEqual([
      {
        method: "GET",
        url: "https://proxy.example.test/models",
        authorization: "Bearer fixture-key",
        apiKey: null,
      },
    ]);
    expect(result.body).toMatchObject({ ok: true, reachable: true, http_status: 200 });
  },
);

test.each([
  ["https://proxy.example.test/anthropic", "https://proxy.example.test/anthropic/v1/models"],
  ["https://proxy.example.test/custom", "https://proxy.example.test/custom/v1/models"],
] as const)(
  "an ordinary compatible channel keeps its configured model-list target at %s",
  async (base, url) => {
    const { deps, requests } = channelFixture(base, 200);
    await probeChannelConnectivity(deps, "channel", { timeout_ms: 1000 });

    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(url);
    expect(requests[0]!.headers.get("x-api-key")).toBe("fixture-key");
    expect(requests[0]!.headers.get("authorization")).toBeNull();
  },
);

test("a model-specific probe keeps the official Anthropic inference endpoint and auth even when model_list_probe is configured", async () => {
  const { deps, requests } = channelFixture(
    "https://proxy.example.test/anthropic",
    404,
    originRelativeBearerProbe,
  );
  const result = await probeChannelConnectivity(deps, "channel", {
    timeout_ms: 1000,
    operation: "messages",
    upstream_model: "test-chat-model",
  });

  expect(requests).toHaveLength(1);
  expect(requests[0]!.url).toBe("https://proxy.example.test/anthropic/v1/messages");
  expect(requests[0]!.method).toBe("POST");
  expect(requests[0]!.headers.get("x-api-key")).toBe("fixture-key");
  expect(requests[0]!.headers.get("authorization")).toBeNull();
  expect(await requests[0]!.json()).toMatchObject({ model: "test-chat-model" });
  expect(result.body).toMatchObject({ ok: false, http_status: 404, probe_method: "POST" });
});

test.each([404, 405])(
  "symptom: model-list HTTP %i is reported as a successful probe",
  async (status) => {
    const { deps, requests } = channelFixture("https://proxy.example.test/anthropic", status);
    const result = await probeChannelConnectivity(deps, "channel", { timeout_ms: 1000 });

    expect(requests.map((request) => request.url)).toEqual([
      "https://proxy.example.test/anthropic/v1/models",
    ]);
    expect(result.body).toMatchObject({ ok: false, reachable: true, http_status: status });
  },
);

test.each([undefined, "test-chat-model"])(
  "models mode sends an unbilled GET with model %s",
  async (upstream_model) => {
    const { deps, requests } = channelFixture(
      "https://proxy.example.test/anthropic",
      200,
      originRelativeBearerProbe,
    );
    const result = await probeChannelConnectivity(deps, "channel", {
      timeout_ms: 1000,
      mode: "models",
      upstream_model,
      operation: "messages",
    });
    expect(result.status).toBe(200);
    expect(requests.map(({ method, url }) => [method, url])).toEqual([
      ["GET", "https://proxy.example.test/models"],
    ]);
  },
);

test("chat_minimal without an inference model cannot recover from a models response", async () => {
  const { deps, requests } = channelFixture("https://api.deepseek.com/anthropic", 200);
  const router = new SmartRouter();
  router.recordCooldown("channel", "quota_quarantine", 60_000);
  const result = await probeChannelConnectivity({ ...deps, router }, "channel", {
    timeout_ms: 1000,
    mode: "chat_minimal",
    recover_on_success: true,
  });
  expect(result.status).toBe(400);
  expect(requests).toHaveLength(0);
  expect(router.peekAvailable("channel")).toBe(false);
});

test.each([false, true])(
  "probe recovery requires the original incident (new failure %s)",
  async (newFailure) => {
    const { deps } = channelFixture("https://api.deepseek.com/anthropic", 200);
    const router = new SmartRouter();
    router.recordCooldown("channel", "quota_quarantine", 60_000);
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const originalFetch = deps.transport.fetch;
    deps.transport.fetch = async (url, init) => {
      started.resolve();
      await finish.promise;
      await originalFetch(url, init);
      return Response.json({
        id: "verified",
        type: "message",
        role: "assistant",
        model: "deepseek-chat",
        content: [{ type: "text", text: "ready" }],
        stop_reason: "end_turn",
      });
    };
    const result = probeChannelConnectivity({ ...deps, router }, "channel", {
      timeout_ms: 1000,
      mode: "chat_minimal",
      operation: "messages",
      upstream_model: "deepseek-chat",
      recover_on_success: true,
    });
    await started.promise;
    if (newFailure) {
      router.recordCooldown("channel", "auth_quarantine", 60_000);
    }
    finish.resolve();
    expect((await result).body).toMatchObject({ recovered: !newFailure });
    expect(router.peekAvailable("channel")).toBe(!newFailure);
  },
);

test("image editing recovery sends an actual bounded multipart sample", async () => {
  const { deps } = channelFixture("https://provider.example.test", 200);
  const snap = deps.snapshot.get();
  const channel = snap.channels.get("channel")!;
  const provider = resolvePinnedProviderPlugin(addBuiltinPlugin(snap, "openai"), snap)!;
  const binding = compileProviderBinding(provider, {
    baseUrl: channel.base_url,
    upstreamModel: "image-probe",
    channelAdapterConfig: {},
    routeAdapterOverrides: { path_override: "/test-edit" },
    requestPolicy: undefined,
  });
  const probe = await planInferenceProbe(binding, "image_edits", new AbortController().signal, {
    sample: {
      multipart: {
        prompt: "one pixel",
        image: {
          name: "pixel.png",
          type: "image/png",
          base64:
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jUPsAAAAASUVORK5CYII=",
        },
      },
    },
  });
  expect(probe.url.pathname).toBe("/test-edit");
  const form = await new Request(probe.url, {
    method: probe.method,
    headers: probe.headers,
    body: probe.payload as BodyInit,
  }).formData();
  expect(form.get("model")).toBe("image-probe");
  expect(form.get("prompt")).toBe("one pixel");
  expect((form.get("image") as File).name).toBe("pixel.png");
  expect(
    await probe.confirmsService({ data: [{ url: "https://provider.example.test/pixel.png" }] }),
  ).toBe(true);
  expect(await probe.confirmsService({ data: [] })).toBe(false);
});

function executionProbeFixture(operation: "chat" | "images" | "image_edits") {
  const { deps, requests } = channelFixture("https://provider.example.test", 200);
  const { snap, channelId, route } = makeGatewayFixture({
    model: "test-model",
    provider: "openai",
    maxOutputTokens: 100,
    customerRates: {},
    supplierRates: {},
    baseUrl: "https://provider.example.test",
  });
  route.operations = [operation];
  deps.snapshot.get = () => snap;
  deps.snapshot.load = async () => snap;
  return { deps, requests, channelId, route };
}

test.each([
  ["chat", { prompt_tokens: 3, completion_tokens: 0 }, false],
  ["chat", { prompt_tokens: 3, completion_tokens: 2, total_tokens: 4 }, false],
  ["chat", { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }, true],
  ["chat", undefined, true],
  ["images", [{ url: true }], false],
  ["images", [{ b64_json: "??" }], false],
  ["images", [{ b64_json: "AQID" }], true],
  ["images", ["https://provider.example.test/1.png"], true],
  ["images", { image_urls: ["https://provider.example.test/1.png"] }, true],
  [
    "images",
    ["https://provider.example.test/1.png", { url: "https://provider.example.test/1.png" }],
    false,
  ],
] as const)(
  "symptom: %s recovery disagrees with the inference evidence %j",
  async (operation, evidence, valid) => {
    const { deps, requests, channelId, route } = executionProbeFixture(operation);
    const body =
      operation === "images"
        ? { data: evidence }
        : {
            choices: [{ message: { role: "assistant", content: "hello" }, finish_reason: "stop" }],
            usage: evidence,
          };
    deps.transport.fetch = async (url, init) => {
      requests.push(new Request(url, init));
      return Response.json(body);
    };
    const result = await probeChannelConnectivity(
      deps,
      channelId,
      {
        timeout_ms: 1000,
        mode: "chat_minimal",
        operation,
        upstream_model: "test-model",
        ...(operation === "images" && { execution_sample: { prompt: "pixel" } }),
      },
      undefined,
      route,
    );
    expect(requests).toHaveLength(1);
    expect(result).toMatchObject({
      status: 200,
      recoverable: valid,
      body: { http_status: 200, ok: valid },
    });
  },
);

test.each(["images", "image_edits"] as const)(
  "symptom: %s stream recovery silently accepts a unary result",
  async (operation) => {
    const { deps, requests, channelId, route } = executionProbeFixture(operation);
    const event = operation === "images" ? "image_generation.completed" : "image_edit.completed";
    const sample =
      operation === "images"
        ? { prompt: "one pixel" }
        : {
            multipart: {
              prompt: "one pixel",
              image: { name: "1.png", type: "image/png", base64: "AQID" },
            },
          };
    for (const [body, valid] of [
      [{ data: [{ b64_json: "AQID" }] }, false],
      ["data: [DONE]\n\n", false],
      [`event: ${event}\ndata: {"type":"${event}","b64_json":"AQID"}\n\n`, true],
    ] as const) {
      deps.transport.fetch = async (url, init) => {
        requests.push(new Request(url, init));
        return typeof body === "string"
          ? new Response(body, { headers: { "content-type": "text/event-stream" } })
          : Response.json(body);
      };
      const result = await probeChannelConnectivity(
        deps,
        channelId,
        {
          mode: "chat_minimal",
          operation,
          execution_sample: sample,
          execution_stream: true,
          timeout_ms: 1000,
        },
        undefined,
        route,
      );
      expect(result).toMatchObject({ recoverable: valid, body: { http_status: 200, ok: valid } });
      const request = requests.pop()!;
      expect(request.headers.get("accept")).toBe("text/event-stream");
      if (operation === "images") expect(await request.json()).toMatchObject({ stream: true });
      else expect((await request.formData()).get("stream")).toBe("true");
    }
  },
);

test.each([
  ["zero", 0, false],
  ["positive", 1, true],
  ["absent", undefined, true],
] as const)(
  "property: visible chat stream output with %s completion count",
  async (_, completion_tokens, accepted) => {
    const { deps, channelId, route } = executionProbeFixture("chat");
    const body =
      [
        { choices: [{ index: 0, delta: { role: "assistant", content: "hi" } }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        { choices: [], usage: { prompt_tokens: 3, completion_tokens } },
      ]
        .map((value) => "data: " + JSON.stringify(value) + "\n\n")
        .join("") + "data: [DONE]\n\n";
    deps.transport.fetch = async () =>
      new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8" } });
    const result = await probeChannelConnectivity(
      deps,
      channelId,
      { operation: "chat", mode: "chat_minimal", execution_stream: true, timeout_ms: 1000 },
      undefined,
      route,
    );
    expect(result).toMatchObject({ recoverable: accepted, body: { http_status: 200 } });
  },
);

test("symptom: malformed UTF-8 inside a JSON string restores an unusable channel", async () => {
  const { deps, channelId, route } = executionProbeFixture("chat");
  for (const byte of [0x58, 0xff, 0xc3, 0x80]) {
    const body = Buffer.from(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content: "X" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 3, completion_tokens: 1 },
      }),
    );
    body[body.indexOf("X")] = byte;
    deps.transport.fetch = async () =>
      new Response(body, { headers: { "content-type": "application/json" } });
    const result = await probeChannelConnectivity(
      deps,
      channelId,
      { mode: "chat_minimal", operation: "chat", timeout_ms: 1000 },
      undefined,
      route,
    );
    expect(result, String(byte)).toMatchObject({
      recoverable: byte === 0x58,
      body: { ok: byte === 0x58 },
    });
  }
});

test.each([true, false])(
  "symptom: a Chat incident on a shared route forces SSE on healthy embeddings (stream=%s)",
  async (origin_stream) => {
    const { deps, channelId, route, requests } = executionProbeFixture("chat");
    const snap = deps.snapshot.get();
    route.operations = ["chat", "embeddings"];
    snap.models.get("test-model")!.operations = route.operations;
    const incident = {
      scope: "channel",
      scope_id: channelId,
      operation: "",
      reason: "auth_error",
      origin_channel_id: channelId,
      origin_route_id: route.id,
      origin_operation: "chat",
      origin_stream,
      configuration: "initial",
      incident_id: "incident",
      retry_at_ms: 0,
      lease_until_ms: null,
      probe_target: null,
      consecutive_successes: 0,
      verified_routes: {},
      resolved_at_ms: null,
    } as const;
    const control = new AbortController();
    const service = {
      refresh: async () => {},
      incidents: () => [incident],
      claim: async () => "lease",
      complete: async (
        _incident: unknown,
        _target: unknown,
        _lease: string,
        epoch: number | null,
      ) => epoch === snap.epoch,
    };
    deps.transport.fetch = async (url, init) => {
      requests.push(new Request(url, init));
      return Response.json({
        data: [{ embedding: [1, 2, 3], index: 0, object: "embedding" }],
        usage: { prompt_tokens: 4, total_tokens: 4 },
      });
    };
    const result = await runManualRouteRecovery(
      {
        ...deps,
        snapshot: { ...deps.snapshot, pluginRevisionSignal: () => control.signal },
        wasmExecutor: null,
        routeQuarantine: service,
      } as unknown as Parameters<typeof runManualRouteRecovery>[0],
      channelId,
      { operation: "embeddings", route_id: route.id, timeout_ms: 1000 },
      control.signal,
    );
    expect(requests).toHaveLength(1);
    expect(new URL(requests[0]!.url).pathname).toBe("/v1/embeddings");
    expect((await requests[0]!.json()).stream).not.toBe(true);
    expect(result).toMatchObject({ recoverable: true, body: { recovered: true } });
  },
);
