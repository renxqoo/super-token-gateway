import { start, textBlock, sourceFrames } from "./conversation-moderation-fixture.ts";
import { makeGatewayFixture } from "./output-clamping-fixture.ts";
import { probeChannelConnectivity } from "../channel-probe.ts";
import { expect, test } from "bun:test";
import { getBuiltinProvider } from "@gateway/plugin-engine";
import { getProviderStreamFraming, SSEParser, prepareUpstreamRequest } from "@gateway/ai";
import { createKey, VertexTokens } from "@gateway/runtime";
import type { ProxyDependencies } from "../inference/types.ts";
import { createChannelSigner } from "../inference/ai.ts";
import { handleInferenceRequest } from "../proxy.ts";
import {
  makeApiKey,
  makeBillingAccount,
  makeConfig,
  makeFakeDeps,
  makeSnapshot,
} from "./proxy-fixture.ts";
import { bindProvider } from "../inference/provider-binding.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

function encodeBedrockEventFrame(
  event: Record<string, unknown> | string,
  headersBytes = new Uint8Array(0),
): Uint8Array {
  const payload = enc.encode(
    JSON.stringify({
      bytes: Buffer.from(typeof event === "string" ? event : JSON.stringify(event)).toString(
        "base64",
      ),
    }),
  );
  const totalLen = 12 + headersBytes.byteLength + payload.byteLength + 4;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, totalLen, false);
  view.setUint32(4, headersBytes.byteLength, false);
  out.set(headersBytes, 12);
  out.set(payload, 12 + headersBytes.byteLength);
  view.setUint32(8, Bun.hash.crc32(out.subarray(0, 8)), false);
  view.setUint32(totalLen - 4, Bun.hash.crc32(out.subarray(0, totalLen - 4)), false);
  return out;
}

test.each(["prelude", "message"])(
  "symptom: Bedrock accepts an otherwise valid frame with a bad %s checksum",
  (part) => {
    const first = { type: "content_block_delta", delta: { type: "text_delta", text: "before" } };
    const corrupted = encodeBedrockEventFrame({ type: "message_stop" });
    const messageCrc = corrupted.length - 4;
    corrupted[part === "prelude" ? 8 : messageCrc]! ^= 1;
    if (part === "prelude")
      new DataView(corrupted.buffer).setUint32(
        messageCrc,
        Bun.hash.crc32(corrupted.subarray(0, messageCrc)),
        false,
      );
    const clean = encodeBedrockEventFrame(first);
    const detectAt = clean.length + (part === "prelude" ? 12 : corrupted.length);
    const wire = Buffer.concat([
      clean,
      corrupted,
      encodeBedrockEventFrame({ type: "message_stop" }),
    ]);
    for (let cut = 0; cut <= wire.length; cut++) {
      const decoder = getProviderStreamFraming("bedrock_eventstream").createDecoder();
      const before = decoder.read(wire.subarray(0, cut));
      const after = decoder.read(wire.subarray(cut), true);
      expect(Boolean(before.error), `cut=${cut} detectAt=${detectAt}`).toBe(cut >= detectAt);
      expect(
        [...before.events, ...after.events].map(({ data }) => JSON.parse(data)),
        `cut=${cut}`,
      ).toEqual([first]);
      expect(before.error ?? after.error, `cut=${cut}`).toMatchObject({ code: "invalid_upstream" });
    }
  },
);

test("BedrockEventStreamDecoder handles split frames, incomplete tails, and malformed frames", () => {
  const frames = Buffer.concat([
    encodeBedrockEventFrame({
      type: "message_start",
      message: { id: "m1", usage: { input_tokens: 18, output_tokens: 1 } },
    }),
    encodeBedrockEventFrame({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "hi" },
    }),
  ]);
  const decoder = getProviderStreamFraming("bedrock_eventstream").createDecoder();
  const decoded = [];
  for (let offset = 0; offset < frames.length; offset += 7) {
    decoded.push(...decoder.feed(frames.subarray(offset, Math.min(offset + 7, frames.length))));
  }
  expect(decoder.incomplete).toBe(false);
  expect(decoded.map((e) => e.event)).toEqual(["message_start", "content_block_delta"]);

  const partial = getProviderStreamFraming("bedrock_eventstream").createDecoder();
  expect(partial.feed(frames.subarray(0, 10))).toEqual([]);
  expect(partial.incomplete).toBe(true);

  const badLen = new Uint8Array(16);
  new DataView(badLen.buffer).setUint32(0, 8, false);
  expect(() =>
    getProviderStreamFraming("bedrock_eventstream").createDecoder().feed(badLen),
  ).toThrow(expect.objectContaining({ status: 502, code: "invalid_upstream" }));
});

test.each([255, 256, 257, 513])(
  "property: Bedrock yields all %i events across a frame boundary and a partial header or payload",
  (count) => {
    const expected = Array.from({ length: count }, (_, index) => ({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: `第${index}段` },
    }));
    const frames = expected.map((event) => encodeBedrockEventFrame(event));
    const wire = Buffer.concat(frames);
    const boundary = frames.slice(0, 254).reduce((length, frame) => length + frame.length, 0);
    for (const cuts of [[], [boundary], [boundary - 5, boundary + 7, wire.length - 6]]) {
      const decoder = getProviderStreamFraming("bedrock_eventstream").createDecoder();
      let consumed = 0;
      const decoded = [...cuts, wire.length].flatMap((cut) => {
        const events = decoder.feed(wire.subarray(consumed, cut));
        consumed = cut;
        return events;
      });
      expect(decoded.map(({ data }) => JSON.parse(data))).toEqual(expected);
      expect(decoder.incomplete).toBe(false);
    }
  },
);

test("property: Bedrock retains valid frames before a malformed frame in every transport partition", () => {
  const text = {
    type: "content_block_delta",
    index: 0,
    delta: { type: "text_delta", text: "第一个" },
  };
  for (const malformed of [new Uint8Array(16), encodeBedrockEventFrame("not json")]) {
    const bytes = Buffer.concat([
      encodeBedrockEventFrame(text),
      malformed,
      encodeBedrockEventFrame({ type: "message_stop" }),
    ]);
    for (let cut = 0; cut <= bytes.length; cut++) {
      const decoder = getProviderStreamFraming("bedrock_eventstream").createDecoder();
      const first = decoder.read(bytes.subarray(0, cut));
      const last = decoder.read(bytes.subarray(cut), true);
      const events = [...first.events, ...last.events];
      expect(
        events.map(({ data }) => JSON.parse(data)),
        `cut=${cut}`,
      ).toEqual([text]);
      expect(first.error ?? last.error).toMatchObject({ status: 502, code: "invalid_upstream" });
    }
  }
});

test("symptom: multiline Bedrock payloads lose fields when forwarded as SSE", () => {
  for (const newline of ["\n", "\r\n"]) {
    for (const indent of ["", "  ", "\t"]) {
      const data = [
        "{",
        indent + '"type": "image_generation.completed",',
        indent + '"count": 9007199254740993',
        "}",
      ].join(newline);
      const bytes = encodeBedrockEventFrame(data);
      for (let cut = 0; cut <= bytes.length; cut++) {
        const decoder = getProviderStreamFraming("bedrock_eventstream").createDecoder();
        const frames = [
          ...decoder.feed(bytes.subarray(0, cut)),
          ...decoder.feed(bytes.subarray(cut)),
        ];
        const delivered = new SSEParser().feed(
          enc.encode(frames.map((frame) => frame.wire).join("")),
          true,
        );
        expect(delivered, `cut=${cut} indent=${indent.length}`).toMatchObject([
          { event: "image_generation.completed", data: data.replaceAll("\r\n", "\n") },
        ]);
      }
    }
  }
});

test.each([false, true])(
  "property: multipart keeps endpoint and framing consistent with stream=%s",
  async (isStream) => {
    const preset = getBuiltinProvider("bedrock")!;
    const snapshot = makeSnapshot(1, [], []);
    snapshot.plugins.set("multipart-provider", {
      ...preset,
      id: "multipart-provider",
      capability: "PROVIDER",
      kind: "DECLARATIVE",
      wasm_bytes: null,
      webhook_config: null,
      signature: null,
      signing_key_id: null,
      manifest: {},
      enabled: true,
      provider_config: {
        ...preset.provider_config,
        auth: { scheme: "none" },
        endpoints: {
          image_edits: {
            path: "/unary",
            stream_path: "/stream",
            stream_query: { format: "binary" },
          },
        },
      },
    });
    const binding = bindProvider(
      snapshot,
      {
        id: "multipart-channel",
        name: "multipart-channel",
        account_id: "supplier",
        adapter_version_id: "multipart-provider",
        base_url: "https://provider.invalid",
        secret_ciphertext: "",
        adapter_config: {},
        rpm: 10,
        concurrency: 1,
        state: "ACTIVE",
        connection_revision: 1,
        verified_connection_revision: 1,
        routing_policy: {},
        config_revision: 1,
      },
      {
        id: "multipart-route",
        model_name: "image-edit",
        channel_id: "multipart-channel",
        upstream_model: "image-edit",
        operation_allowlist: null,
        operations: ["image_edits"],
        billing_price_id: "customer-price",
        cost_version_id: "supplier-price",
        priority: 1,
        weight: 1,
        enabled: true,
        retry_policy: {},
        request_policy: {},
        plugin_pipeline: [],
        adapter_overrides: {},
      },
    );
    const prepared = await prepareUpstreamRequest({
      binding,
      operation: "image_edits",
      clientBody: {},
      multipartEntries: [["image", new File(["image"], "source.png")]],
      isStream,
      signer: createChannelSigner("", new VertexTokens()),
      signal: new AbortController().signal,
    });
    expect(prepared.url.toString()).toBe(
      isStream ? "https://provider.invalid/stream?format=binary" : "https://provider.invalid/unary",
    );
    if (!isStream) {
      expect(new Headers(prepared.headers).get("accept")).not.toBe(
        "application/vnd.amazon.eventstream",
      );
      return;
    }
    expect(new Headers(prepared.headers).get("accept")).toBe("application/vnd.amazon.eventstream");
    const event = { type: "image_edit.completed", b64_json: "QUJD" };
    const frames = prepared.streamFraming.createDecoder().feed(encodeBedrockEventFrame(event));
    expect(frames).toMatchObject([{ event: "image_edit.completed", data: JSON.stringify(event) }]);
  },
);

test("Bedrock rejects corrupt terminal frames without settling and cancels upstream when the reader closes", async () => {
  const billingAccount = makeBillingAccount(crypto.randomUUID(), 10);
  const key = createKey();
  const snap = makeSnapshot(1, [billingAccount], [makeApiKey(key, billingAccount.id)]);
  const accountId = crypto.randomUUID();
  const channelId = crypto.randomUUID();
  const providerId = crypto.randomUUID();
  const bedrockPreset = getBuiltinProvider("bedrock")!;
  snap.plugins.set(providerId, {
    id: providerId,
    name: bedrockPreset.name,
    version: bedrockPreset.version,
    capability: "PROVIDER",
    kind: "DECLARATIVE",
    digest: bedrockPreset.digest,
    wasm_bytes: null,
    webhook_config: null,
    provider_config: bedrockPreset.provider_config,
    signature: null,
    signing_key_id: null,
    manifest: {},
    enabled: true,
    builtin: true,
  });
  snap.accounts.set(accountId, { id: accountId, name: "aws-acct", state: "ACTIVE", revision: "1" });
  snap.channels.set(channelId, {
    id: channelId,
    account_id: accountId,
    name: "ch-bedrock",
    adapter_version_id: providerId,
    base_url: "https://bedrock-runtime.us-east-1.amazonaws.com",
    secret_ciphertext: "",
    adapter_config: {},
    rpm: 1000,
    concurrency: 100,
    state: "ACTIVE",
    connection_revision: 1,
    verified_connection_revision: 1,
    routing_policy: {},
    config_revision: 1,
  });
  const [custPrice, supPrice] = (["CUSTOMER", "SUPPLIER"] as const).map((side) => {
    const id = crypto.randomUUID();
    snap.prices.set(id, {
      id,
      side,
      currency: "USD",
      basis: "PROVIDER_USAGE",
      rates: {
        input_tokens: { numerator: "1", denominator: "1" },
        output_tokens: { numerator: "1", denominator: "1" },
      },
      ceilings: { input_tokens: "1000", output_tokens: "1000" },
      source_digest: "t",
    });
    return id;
  });
  snap.models.set("claude-bedrock", {
    name: "claude-bedrock",
    operations: ["messages"],
    routing_strategy: "WEIGHTED",
    max_output_tokens: 500,
    enabled: true,
  });
  snap.routesByModel.set("claude-bedrock", [
    {
      id: crypto.randomUUID(),
      model_name: "claude-bedrock",
      channel_id: channelId,
      upstream_model: "anthropic.claude-3-5-sonnet-20241022-v2:0",
      operation_allowlist: null,
      operations: ["messages"],
      billing_price_id: custPrice!,
      cost_version_id: supPrice!,
      priority: 1,
      weight: 100,
      enabled: true,
      retry_policy: { max_attempts: 1 },
      request_policy: {},
      plugin_pipeline: [],
      adapter_overrides: {},
    },
  ]);

  const deps = makeFakeDeps(snap, makeConfig({ streamEstimatedSettlement: true }));
  const awsSecret = JSON.stringify({
    accessKeyId: "AKIAEXAMPLE123",
    secretAccessKey: "secretKeyExample123",
    region: "us-east-1",
  });
  deps.snapshot.decryptChannelSecret = () => awsSecret;
  const settledUsages: Array<Record<string, string | undefined>> = [];
  const outcomes: string[] = [];
  deps.ledger = {
    async acquireHold() {
      return { ok: true, replayed: false, request_id: "r-br", held_atoms: "1000" };
    },
    async commitTerminal(input: { usage: Record<string, string | undefined> }) {
      settledUsages.push(input.usage);
      outcomes.push("SETTLED");
      return { ok: true, charge_id: "chg-br", supplier_cost_atoms: "5" };
    },
    async markUnknown() {
      outcomes.push("UNKNOWN");
    },
    async releaseHold() {
      outcomes.push("RELEASED");
    },
  } as unknown as ProxyDependencies["ledger"];

  let mode: "complete" | "cancel" = "complete";
  let corrupt: "prelude" | "message" | undefined;
  let upstreamCancelled = false;
  let seenAuthHeader = "";
  const fetchFast: typeof deps.transport.fetchFast = async (_url, init) => {
    const hdrs =
      init.headers instanceof Headers
        ? init.headers
        : new Headers(init.headers as Record<string, string>);
    seenAuthHeader = hdrs.get("authorization") ?? "";
    if (mode === "complete") {
      const terminal = encodeBedrockEventFrame({ type: "message_stop" });
      if (corrupt) terminal[corrupt === "prelude" ? 8 : terminal.length - 4]! ^= 1;
      const frames = [
        encodeBedrockEventFrame({
          type: "message_start",
          message: {
            id: "msg_br_1",
            type: "message",
            role: "assistant",
            model: "anthropic.claude-3-5-sonnet-20241022-v2:0",
            content: [],
            usage: { input_tokens: 18, output_tokens: 1 },
          },
        }),
        encodeBedrockEventFrame({
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" },
        }),
        encodeBedrockEventFrame({
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Hello Bedrock" },
        }),
        encodeBedrockEventFrame({ type: "content_block_stop", index: 0 }),
        encodeBedrockEventFrame({
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          usage: { output_tokens: 423 },
        }),
        terminal,
      ];
      const payload =
        corrupt === "prelude"
          ? new ReadableStream<Uint8Array>({
              start(controller) {
                for (const frame of frames) controller.enqueue(frame);
                controller.close();
              },
            })
          : Buffer.concat(frames);
      return {
        fast: false,
        response: new Response(payload, {
          headers: { "content-type": "application/vnd.amazon.eventstream" },
        }),
      };
    }

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encodeBedrockEventFrame({
            type: "message_start",
            message: {
              id: "msg_br_2",
              type: "message",
              role: "assistant",
              model: "anthropic.claude-3-5-sonnet-20241022-v2:0",
              content: [],
              usage: { input_tokens: 18, output_tokens: 1 },
            },
          }),
        );
        controller.enqueue(
          encodeBedrockEventFrame({
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "Partial" },
          }),
        );
      },
      cancel() {
        upstreamCancelled = true;
      },
    });
    return {
      fast: false,
      response: new Response(stream, {
        headers: { "content-type": "application/vnd.amazon.eventstream" },
      }),
    };
  };
  deps.transport.prepareDispatch = async (url) => ({
    fetchFast: (init) => fetchFast(url, init, true),
    release() {},
  });
  deps.transport.fetchFast = fetchFast;

  const invoke = (signal?: AbortSignal) =>
    handleInferenceRequest(
      {
        req: {
          raw: new Request("http://gateway.test/v1/messages", {
            method: "POST",
            ...(signal ? { signal } : {}),
            headers: { "x-api-key": key, "content-type": "application/json" },
            body: JSON.stringify({
              model: "claude-bedrock",
              stream: true,
              max_tokens: 500,
              messages: [{ role: "user", content: "hi" }],
            }),
          }),
          query: () => undefined,
        },
        json: (v, s = 200, h = {}) => Response.json(v, { status: s, headers: h }),
      },
      deps,
      "messages",
    );

  try {
    mode = "complete";
    const okResp = await invoke();
    expect(okResp.status).toBe(200);
    const wire = await okResp.text();
    expect(seenAuthHeader).toStartWith("AWS4-HMAC-SHA256 ");
    expect(wire).toContain("Hello Bedrock");
    expect(wire).toContain('"model":"claude-bedrock"');
    expect(wire).toContain("event: message_stop");
    expect(settledUsages).toEqual([{ input_tokens: "18", output_tokens: "423" }]);
    expect(outcomes).toEqual(["SETTLED"]);

    for (corrupt of ["prelude", "message"] as const) {
      const response = await invoke();
      expect(response.status).toBe(200);
      const wire = await response.text();
      expect(wire).toContain("Hello Bedrock");
      expect(wire).toContain("event: error");
      expect(wire).not.toContain("event: message_stop");
      expect(outcomes.at(-1)).toBe("UNKNOWN");
      expect(settledUsages).toHaveLength(1);
    }

    mode = "cancel";
    deps.config.streamEstimatedSettlement = false;
    const ac = new AbortController();
    const cancelResp = await invoke(ac.signal);
    expect(cancelResp.status).toBe(200);
    const reader = cancelResp.body!.getReader();
    let seen = "";
    while (!seen.includes("Partial")) {
      const next = await reader.read();
      if (next.done) break;
      seen += dec.decode(next.value);
    }
    expect(seen).toContain("Partial");
    expect(seen).not.toContain("message_stop");
    expect(seen).not.toContain("[DONE]");
    ac.abort(new Error("client closed"));
    await reader.cancel();
    reader.releaseLock();

    const deadline = Date.now() + 1000;
    while (!upstreamCancelled && Date.now() < deadline) await Bun.sleep(5);
    expect(upstreamCancelled).toBe(true);
    while (outcomes.length < 4 && Date.now() < deadline) await Bun.sleep(5);
    expect(outcomes).toEqual(["SETTLED", "UNKNOWN", "UNKNOWN", "UNKNOWN"]);
  } finally {
    deps.transport.close();
    deps.state?.close();
  }
});

test("symptom: Bedrock recovery rejects valid binary results but accepts the wrong framing", async () => {
  const { snap, route, channelId } = makeGatewayFixture({
    model: "claude",
    provider: "bedrock",
    baseUrl: "https://bedrock-runtime.us-east-1.amazonaws.com",
    maxOutputTokens: 100,
    customerRates: {},
    supplierRates: {},
  });
  const frames = [
    start,
    ...textBlock(0, "hello"),
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } },
    { type: "message_stop" },
  ];
  const wire = Buffer.concat(frames.map((frame) => encodeBedrockEventFrame(frame)));
  const bad = Buffer.from(wire);
  bad[bad.length - 1]! ^= 1;
  for (const [payload, valid] of [
    [wire, true],
    [wire.subarray(0, -1), false],
    [Buffer.concat([wire, wire.subarray(0, 9)]), false],
    [bad, false],
    [sourceFrames(frames), false],
  ] as const) {
    const result = await probeChannelConnectivity(
      {
        config: { allowPrivateUpstreams: false, privateUpstreamCidrs: [] },
        snapshot: {
          isLoaded: () => true,
          get: () => snap,
          load: async () => snap,
          decryptChannelSecret: () =>
            JSON.stringify({
              accessKeyId: "AKIAEXAMPLE123",
              secretAccessKey: "secretKeyExample123",
              region: "us-east-1",
            }),
        },
        transport: {
          async fetch() {
            return new Response(payload, {
              headers: {
                "content-type":
                  typeof payload === "string"
                    ? "text/event-stream"
                    : "application/vnd.amazon.eventstream",
              },
            });
          },
        },
      },
      channelId,
      { operation: "messages", mode: "chat_minimal", execution_stream: true, timeout_ms: 1000 },
      undefined,
      route,
    );
    expect(result).toMatchObject({ recoverable: valid, body: { http_status: 200, ok: valid } });
  }
});
