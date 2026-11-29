import type { createGatewayRuntime } from "@gateway/gateway";
import { internalCall, publishPlugins } from "./gateway-fixture.ts";
import { expect } from "bun:test";

export async function exerciseWasmProviderSetup({
  runtime,
  wasmProviderBytes,
  acc,
  upstream,
  custPrice,
  supPrice,
  apiKey,
  pauseNextVideoPoll,
}: {
  runtime: ReturnType<typeof createGatewayRuntime>;
  wasmProviderBytes: Uint8Array<ArrayBuffer>;
  acc: Record<string, unknown>;
  upstream: Bun.Server<undefined>;
  custPrice: Record<string, unknown>;
  supPrice: Record<string, unknown>;
  apiKey: string;
  pauseNextVideoPoll: () => { started: Promise<void>; resume: () => void };
}) {
  const wasiBadBytes = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 4, 1, 0x60, 0, 0, 2, 36, 1, 21, 0x77, 0x61, 0x73, 0x69,
    0x5f, 0x73, 0x6e, 0x61, 0x70, 0x73, 0x68, 0x6f, 0x74, 0x5f, 0x70, 0x72, 0x65, 0x76, 0x69, 0x65,
    0x77, 0x31, 9, 0x70, 0x72, 0x6f, 0x63, 0x5f, 0x65, 0x78, 0x69, 0x74, 0x00, 0,
  ]);
  const { status: wasiRejectStatus } = await internalCall(
    runtime.internalApp,
    "PUT",
    "/internal/v1/plugins",
    {
      name: "bad-wasi-provider",
      version: "1.0.0",
      capability: "PROVIDER",
      kind: "WASM",
      wasm_bytes_base64: Buffer.from(wasiBadBytes).toString("base64"),
      provider_config: {
        base_dialect: "passthrough",
        usage_dialect: "custom",
        auth: { scheme: "bearer" },
        hooks: ["adapt_request"],
      },
    },
  );
  expect(wasiRejectStatus).toBe(400);

  const { status: wasmRegStatus, data: wasmProvPlugin } = await internalCall(
    runtime.internalApp,
    "PUT",
    "/internal/v1/plugins",
    {
      name: "acme-proprietary",
      version: "1.0.0",
      capability: "PROVIDER",
      kind: "WASM",
      wasm_bytes_base64: Buffer.from(wasmProviderBytes).toString("base64"),
      provider_config: {
        base_dialect: "passthrough",
        usage_dialect: "custom",
        auth: { scheme: "bearer" },
        hooks: ["adapt_request", "adapt_response", "adapt_stream_event"],
        grants: ["extract_usage"],
        fuel_budget: 5_000_000,
        max_memory_bytes: 16 * 1024 * 1024,
      },
    },
  );
  expect(wasmRegStatus).toBe(200);
  const wasmRequestSample = { messages: [{ role: "user", content: "validation" }] };
  await publishPlugins(runtime, [
    [
      wasmProvPlugin.id,
      {
        request: wasmRequestSample,
        response: { answer: "validation", tok_in: 4, tok_out: 2 },
        event: { name: "message", data: '{"finish":true,"tok_in":4,"tok_out":2}' },
      },
    ],
  ]);

  const { data: chWasm } = await internalCall(runtime.internalApp, "PUT", "/internal/v1/channels", {
    account_id: acc.id,
    name: "acme-wasm-ch",
    kind: "acme-proprietary",
    provider_plugin_id: wasmProvPlugin.id,
    base_url: `http://127.0.0.1:${upstream.port}`,
    api_key: "sk-secret-acme-999",
  });
  await internalCall(runtime.internalApp, "PUT", "/internal/v1/models", {
    name: "acme-wasm-model",
    operations: ["chat"],
    max_output_tokens: 200,
  });
  await internalCall(runtime.internalApp, "PUT", "/internal/v1/routes", {
    model_name: "acme-wasm-model",
    channel_id: chWasm.id,
    upstream_model: "acme-engine-9",
    operations: ["chat"],
    billing_price_id: custPrice.id,
    cost_version_id: supPrice.id,
  });

  const wasmUnaryResp = await runtime.publicApp.fetch(
    new Request("http://gw.local/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: "acme-wasm-model",
        messages: [{ role: "user", content: "hello proprietary wasm" }],
      }),
    }),
  );
  expect(wasmUnaryResp.status).toBe(200);
  const wasmUnaryJson = (await wasmUnaryResp.json()) as {
    model: string;
    choices: { message: { content: string } }[];
  };
  expect(wasmUnaryJson.model).toBe("acme-wasm-model");
  expect(wasmUnaryJson.choices[0]!.message.content).toBe("wasm-echo:hello proprietary wasm");
  const wasmUnaryReqId = wasmUnaryResp.headers.get("x-request-id")!;
  const { data: wasmUnaryBill } = await internalCall(
    runtime.internalApp,
    "GET",
    `/internal/v1/requests/${wasmUnaryReqId}`,
  );
  expect((wasmUnaryBill.charge as { usage: Record<string, string> }).usage).toEqual({
    input_tokens: "10",
    output_tokens: "6",
    cached_input_tokens: "4",
  });

  const wasmStreamResp = await runtime.publicApp.fetch(
    new Request("http://gw.local/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: "acme-wasm-model",
        stream: true,
        messages: [{ role: "user", content: "stream proprietary" }],
      }),
    }),
  );
  expect(wasmStreamResp.status).toBe(200);
  const wasmStreamReqId = wasmStreamResp.headers.get("x-request-id")!;
  const wasmStreamWire = await wasmStreamResp.text();
  const streamedContent = wasmStreamWire
    .split("\n")
    .filter((l) => l.startsWith("data: ") && l !== "data: [DONE]")
    .map((l) => {
      const obj = JSON.parse(l.slice(6)) as { choices?: { delta?: { content?: string } }[] };
      return obj.choices?.[0]?.delta?.content ?? "";
    })
    .join("");
  expect(streamedContent).toBe("Hello WASM!");
  expect(wasmStreamWire).toContain("[DONE]");
  const { data: wasmStreamBill } = await internalCall(
    runtime.internalApp,
    "GET",
    `/internal/v1/requests/${wasmStreamReqId}`,
  );
  expect((wasmStreamBill.charge as { usage: Record<string, string> }).usage).toEqual({
    input_tokens: "8",
    output_tokens: "4",
  });

  const createVideoPlugin = async (
    version: string,
    queryPath: string,
    queryParam?: string,
    hooks = ["adapt_request"],
  ) => {
    const plugin = await internalCall(runtime.internalApp, "PUT", "/internal/v1/plugins", {
      name: "acme-video-wasm",
      version,
      capability: "PROVIDER",
      kind: "WASM",
      wasm_bytes_base64: Buffer.from(wasmProviderBytes).toString("base64"),
      provider_config: {
        base_dialect: "passthrough",
        usage_dialect: "custom",
        auth: { scheme: "bearer" },
        hooks,
        async_task_config: {
          task_id_path: "job.id",
          query_path: queryPath,
          ...(queryParam ? { query_param: queryParam } : {}),
          status_path: "job.phase",
          succeeded_values: ["rendered"],
        },
      },
    });
    expect(plugin.status, JSON.stringify(plugin.data)).toBe(200);
    return plugin;
  };
  const videoPlugin = await createVideoPlugin("1.0.0", "/v9/proprietary/video-status", "job_id");

  const firstRelease = await publishPlugins(runtime, [
    [videoPlugin.data.id, { request: { prompt: "validation" } }],
  ]);
  const channel = await internalCall(runtime.internalApp, "PUT", "/internal/v1/channels", {
    account_id: acc.id,
    name: "acme-video-channel",
    kind: "acme-video-wasm",
    provider_plugin_id: videoPlugin.data.id,
    base_url: `http://127.0.0.1:${upstream.port}`,
    api_key: "sk-secret-acme-999",
  });
  expect(channel.status, JSON.stringify(channel.data)).toBe(200);
  const model = "acme-video-model";
  expect(
    (
      await internalCall(runtime.internalApp, "PUT", "/internal/v1/models", {
        name: model,
        operations: ["videos"],
        max_output_tokens: 1,
      })
    ).status,
  ).toBe(200);
  const prices = [];
  for (const side of ["CUSTOMER", "SUPPLIER"]) {
    const price = await internalCall(runtime.internalApp, "POST", "/internal/v1/prices", {
      side,
      currency: "USD",
      basis: "REQUEST_COMPLETION",
      rates: { requests: { numerator: "1", denominator: "1" } },
      ceilings: { requests: "1" },
    });
    expect(price.status).toBe(201);
    prices.push(price.data.id);
  }
  const route = await internalCall(runtime.internalApp, "PUT", "/internal/v1/routes", {
    model_name: model,
    channel_id: channel.data.id,
    upstream_model: model,
    operations: ["videos"],
    billing_price_id: prices[0],
    cost_version_id: prices[1],
  });
  expect(route.status, JSON.stringify(route.data)).toBe(200);
  const headers = { authorization: `Bearer ${apiKey}`, "content-type": "application/json" };
  const submitVideo = async () => {
    const submit = await runtime.publicApp.fetch(
      new Request("http://gw.local/v1/videos", {
        method: "POST",
        headers,
        body: JSON.stringify({ model, prompt: "render a test video" }),
      }),
    );
    const task = (await submit.json()) as { gateway_task_id?: string };
    expect(submit.status, JSON.stringify(task)).toBe(200);
    expect(task.gateway_task_id).toMatch(/^vid_/);
    return task.gateway_task_id!;
  };
  const pollVideo = async (id: string) =>
    runtime.publicApp.fetch(new Request(`http://gw.local/v1/videos/${id}`, { headers }));
  const poll = await pollVideo(await submitVideo());
  expect(poll.status).toBe(200);
  expect(await poll.json()).toMatchObject({ upstream_task_id: "job/wasm-17", status: "SUCCEEDED" });

  const pinnedTask = await submitVideo();
  const interruptedId = await submitVideo();
  const bind = (revisionId: unknown, response?: Record<string, unknown>) =>
    internalCall(runtime.internalApp, "POST", "/internal/v1/plugin-releases", {
      id: crypto.randomUUID(),
      expected_epoch: runtime.snapshot.get().epoch,
      targets: [{ channel_id: channel.data.id, provider_plugin_id: revisionId }],
      samples: { [String(revisionId)]: { request: { prompt: "validation" }, response } },
    });
  const invalid = await createVideoPlugin("2.0.0", "/v9/proprietary/replacement-status");
  const rejected = await bind(invalid.data.id);
  expect(rejected.status).toBe(422);
  expect(rejected.data.error).toMatchObject({
    code: "plugin_preflight_failed",
    message: "Video adapter does not query by task ID",
  });
  const replacement = await createVideoPlugin(
    "3.0.0",
    "/v9/proprietary/replacement-status",
    "job_id",
  );
  const invalidSample = await bind(replacement.data.id, { job: { phase: "accepted" } });
  expect(invalidSample.status).toBe(422);
  expect(invalidSample.data.error).toMatchObject({
    code: "plugin_preflight_failed",
    message: "The video response sample must contain a valid task ID",
  });
  const rejectingProvider = await createVideoPlugin(
    "4.0.0",
    "/v9/proprietary/replacement-status",
    "job_id",
    ["adapt_request", "adapt_response"],
  );
  const failedSample = await bind(rejectingProvider.data.id, {
    job: { id: "job-17" },
    err_code: 9002,
  });
  expect(failedSample.status).toBe(422);
  expect(failedSample.data.error).toMatchObject({
    code: "plugin_preflight_failed",
    message: "The video response sample must represent an accepted task",
  });
  const rebound = await bind(replacement.data.id, { job: { id: "job-17" } });
  expect(rebound.status, JSON.stringify(rebound.data)).toBe(200);
  const disabled = await internalCall(
    runtime.internalApp,
    "POST",
    `/internal/v1/plugin-releases/${firstRelease.id}/rollback`,
    {
      id: crypto.randomUUID(),
      expected_epoch: runtime.snapshot.get().epoch,
      samples: {
        [String(videoPlugin.data.id)]: { request: { prompt: "validation" } },
      },
    },
  );
  expect(disabled.status, JSON.stringify(disabled.data)).toBe(200);
  const pinnedPoll = await pollVideo(pinnedTask);
  expect(
    pinnedPoll.status,
    "A channel rebind changed the query endpoint for an accepted task",
  ).toBe(200);
  expect(await pinnedPoll.json()).toMatchObject({
    status: "SUCCEEDED",
    result: { job: { phase: "rendered" } },
  });

  const pause = pauseNextVideoPoll();
  const pending = pollVideo(interruptedId);
  try {
    await Promise.race([
      pause.started,
      pending.then(() => {
        throw new Error("Poll did not reach the provider");
      }),
    ]);
    const revoked = await internalCall(
      runtime.internalApp,
      "POST",
      `/internal/v1/plugins/${videoPlugin.data.id}/revoke`,
      { reason: "stop in-flight video polling" },
    );
    expect(revoked.status).toBe(200);
  } finally {
    pause.resume();
  }
  const interrupted = await pending;
  expect(interrupted.status, "Revoked revision returned a successful in-flight poll").toBe(503);
  expect(await interrupted.json()).toMatchObject({ error: { code: "plugin_revoked" } });
  const persisted = await pollVideo(interruptedId);
  expect(persisted.status).toBe(200);
  expect(await persisted.json()).toMatchObject({ status: "QUEUED" });

  return { wasmRequestSample };
}
