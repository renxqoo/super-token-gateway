import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { encodeSSE } from "@gateway/ai";
import { buildRealMatchWasm } from "./gateway-wasm-fixture.ts";
import {
  db,
  fakeUpstream,
  internalCall,
  makeConfig,
  registerRoutingFixture,
  setup,
} from "./smart-routing-fixture.ts";

registerRoutingFixture();

const decoder = new TextDecoder();
const event = (type: string, data: object) => decoder.decode(encodeSSE(data, type));
const error = { type: "error", error: { code: "qa_retry", type: "overloaded_error" } };
const start = event("message_start", {
  type: "message_start",
  message: {
    id: "m",
    type: "message",
    role: "assistant",
    model: "m",
    content: [],
    usage: { input_tokens: 10, output_tokens: 1 },
  },
});
const startBlock = event("content_block_start", {
  type: "content_block_start",
  index: 0,
  content_block: { type: "text", text: "" },
});
const text = event("content_block_delta", {
  type: "content_block_delta",
  index: 0,
  delta: { type: "text_delta", text: "fixture output" },
});
const finish =
  event("content_block_stop", { type: "content_block_stop", index: 0 }) +
  event("message_delta", {
    type: "message_delta",
    delta: { stop_reason: "end_turn" },
    usage: { output_tokens: 5 },
  }) +
  event("message_stop", { type: "message_stop" });

async function activateWasm(runtime: ReturnType<typeof createGatewayRuntime>, metadata: boolean) {
  const hooks = ["adapt_request", "adapt_stream_event"];
  const request = { model: "m", stream: true, messages: [{ role: "user", content: "Hello" }] };
  const output = {
    id: "wasm",
    choices: [{ index: 0, delta: { content: "fixture output" }, finish_reason: null }],
  };
  const bytes = buildRealMatchWasm(
    hooks,
    metadata ? "qa_metadata_seen" : "qa_finish",
    {
      done: true,
      chunks: [
        ...(metadata ? [output] : []),
        { id: "wasm", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      ],
      usage: { input_tokens: 10, output_tokens: 5 },
    },
    {
      path: "/v1/chat/completions",
      body: request,
      ...(metadata ? { state: "qa_metadata_seen" } : {}),
      chunks: metadata
        ? [
            {
              id: "wasm",
              choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
            },
          ]
        : [output],
      usage: { input_tokens: 10 },
    },
  );
  const registered = await internalCall(runtime.internalApp, "PUT", "/internal/v1/plugins", {
    name: `stream-boundary-${crypto.randomUUID()}`,
    version: "1.0.0",
    kind: "WASM",
    capability: "PROVIDER",
    wasm_bytes_base64: Buffer.from(bytes).toString("base64"),
    provider_config: {
      base_dialect: "openai_chat",
      usage_dialect: "custom",
      auth: { scheme: "bearer" },
      hooks,
      grants: ["extract_usage"],
    },
  });
  expect(registered.status, JSON.stringify(registered.data)).toBe(200);
  const id = String(registered.data.id);
  const release = await internalCall(runtime.internalApp, "POST", "/internal/v1/plugin-releases", {
    id: crypto.randomUUID(),
    expected_epoch: runtime.snapshot.get().epoch,
    targets: [{ plugin_id: id }],
    samples: {
      [id]: {
        request,
        event: {
          name: "message",
          data: JSON.stringify({ phase: metadata ? "qa_metadata_seen" : "qa_finish" }),
        },
      },
    },
  });
  expect(release.status, JSON.stringify(release.data)).toBe(200);
  return id;
}

test.each([
  { adapter: "anthropic", visible: false, metadata: true },
  { adapter: "anthropic", visible: true, metadata: true },
  { adapter: "wasm", visible: false, metadata: false },
  { adapter: "wasm", visible: false, metadata: true },
  { adapter: "wasm", visible: true, metadata: false },
] as const)(
  "a retryable $adapter stream may fail over only before visible output ($visible, metadata $metadata)",
  async ({ adapter, visible, metadata }) => {
    const converted = adapter === "anthropic";
    const wasmText = event("message", { phase: "qa_text" });
    const primary = fakeUpstream("boundary-main", {
      streamFrames:
        (converted
          ? start + (visible ? startBlock + text : "")
          : visible || metadata
            ? wasmText
            : ": heartbeat\n\n") + event("error", error),
    });
    const backup = fakeUpstream("boundary-backup", {
      streamFrames: converted
        ? start + startBlock + text + finish
        : wasmText + event("message", { phase: "qa_finish" }),
    });
    const runtime = createGatewayRuntime({
      config: makeConfig({ streamEstimatedSettlement: false }),
      db,
    });
    try {
      await runtime.start();
      const fixture = await setup(runtime, [primary, backup], {
        priority: [10, 0],
        maxAttempts: 2,
        ...(converted
          ? { providerKind: "anthropic" }
          : { adapterVersionId: await activateWasm(runtime, metadata) }),
        adapterOverrides: {
          error_rules: [{ path: "error.code", equals: "qa_retry", retry_kind: "retryable" }],
        },
      });
      const response = await fixture.chat(true);
      const wire = await response.text();
      expect(response.status, wire).toBe(200);
      expect(
        wire.match(/fixture output/g) ?? [],
        JSON.stringify({
          wire,
          primary: primary.calls(),
          backup: backup.calls(),
        }),
      ).toHaveLength(1);
      expect(primary.calls()).toBe(1);
      expect(backup.calls()).toBe(visible ? 0 : 1);
      expect(wire.includes("data: [DONE]")).toBe(!visible);
      expect(wire.includes("event: error")).toBe(visible);
      expect(await fixture.charges()).toEqual(
        visible ? { n: 0, u: 0, atoms: "0" } : { n: 1, u: 1, atoms: "15" },
      );
      expect(await fixture.holdsByState()).toEqual(visible ? { UNKNOWN: 1 } : { SETTLED: 1 });
      await fixture.resolveUnknownHolds();
    } finally {
      await runtime.close();
      await Promise.all([primary.server.stop(true), backup.server.stop(true)]);
    }
  },
);
