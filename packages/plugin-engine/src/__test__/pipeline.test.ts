import { expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import type { PluginRecord } from "@gateway/ledger";
import { PluginPipelineEngine, WebhookPluginExecutor, type WasmRuntimeExecutor } from "../index.ts";

function makeMockWasmExecutor(
  handler: (hook: string, text: string) => Record<string, unknown>,
): WasmRuntimeExecutor {
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  return {
    runtimeKind: "mock",
    compile() {},
    async invoke(_id, hook, input) {
      const payload = JSON.parse(dec.decode(input)) as { text: string };
      return enc.encode(JSON.stringify(handler(hook, payload.text)));
    },
    close() {},
  };
}

test.each([
  ["HOLD_UNTIL_APPROVED", true, "original"],
  ["HOLD_UNTIL_APPROVED", false, "redacted"],
  ["STREAM_AND_CUTOFF", true, "original"],
  ["STREAM_AND_CUTOFF", false, "redacted"],
] as const)(
  "symptom: %s ignores its configured position relative to WASM (Webhook first: %s)",
  async (mode, webhookFirst, reviewed) => {
    const seen: string[] = [];
    const wasmBytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
    const wasm: PluginRecord = {
      id: "stream-redact",
      name: "redact",
      version: "1.0.0",
      kind: "WASM",
      capability: "CONTENT",
      provider_config: null,
      digest: new Bun.CryptoHasher("sha256").update(wasmBytes).digest("hex"),
      wasm_bytes: wasmBytes,
      webhook_config: null,
      signature: null,
      signing_key_id: null,
      manifest: { hooks: ["on_stream_chunk", "on_stream_end"], window_bytes: 4 },
      enabled: true,
    };
    const webhook: PluginRecord = {
      ...wasm,
      id: "stream-review",
      name: "review",
      kind: "WEBHOOK",
      wasm_bytes: null,
      webhook_config: { url: "http://review.invalid", stream_mode: mode },
      manifest: { hooks: ["on_stream_chunk", "on_stream_end"] },
    };
    const engine = new PluginPipelineEngine({
      wasmExecutor: makeMockWasmExecutor((_hook, text) => ({
        action: "TRANSFORM",
        text: text.replaceAll("original", "redacted"),
      })),
      webhookExecutor: new WebhookPluginExecutor({
        fetchImpl: (async (_url: string, init?: RequestInit) => {
          seen.push(JSON.parse(String(init?.body)).text);
          return Response.json({ action: "PASS" });
        }) as unknown as typeof fetch,
      }),
    });
    const session = engine.createStreamSession(
      [wasm, webhook].map((plugin) => ({
        plugin_id: plugin.id,
        priority: (plugin === webhook) === webhookFirst ? 1 : 2,
      })),
      new Map([
        [wasm.id, wasm],
        [webhook.id, webhook],
      ]),
      {
        request_id: "pipeline-order",
        billing_account_id: "tenant",
        model: "model",
        operation: "chat",
      },
      () => undefined,
    );
    const head = await session.push("original");
    const tail = await session.finalize();
    expect(tail.blocked).toBe(false);
    expect(head.emit + tail.emit).toBe("redacted");
    expect(seen.join("")).toBe(reviewed);
  },
);

test.each([
  ["same windows", "Sample.", 256, undefined],
  ["shorter lower window", "Sample", 1, undefined],
  [
    "WASM expands downstream text past the cutoff window",
    "Sample",
    32,
    "expanded content ".repeat(3),
  ],
] as const)(
  "symptom: a lower-priority cutoff decides how a blocked stream is charged (%s)",
  async (_scenario, text, lowerWindow, transformed) => {
    const firstVerdict = Promise.withResolvers<Response>();
    const started: string[] = [];
    const wasmBytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
    const wasm: PluginRecord = {
      id: "middle",
      name: "middle",
      version: "1",
      kind: "WASM",
      capability: "CONTENT",
      provider_config: null,
      digest: new Bun.CryptoHasher("sha256").update(wasmBytes).digest("hex"),
      wasm_bytes: wasmBytes,
      webhook_config: null,
      signature: null,
      signing_key_id: null,
      manifest: { hooks: ["on_stream_chunk"] },
      enabled: true,
    };
    const review = (
      id: string,
      chargePolicy: "CHARGE_CUSTOMER" | "PLATFORM_ABSORB",
    ): PluginRecord => ({
      ...wasm,
      id,
      kind: "WEBHOOK",
      wasm_bytes: null,
      webhook_config: {
        url: `http://review.invalid/${id}`,
        stream_mode: "STREAM_AND_CUTOFF",
        charge_policy: chargePolicy,
        window_chars: id === "first" ? 256 : lowerWindow,
      },
    });
    const plugins = [review("first", "CHARGE_CUSTOMER"), wasm, review("second", "PLATFORM_ABSORB")];
    const engine = new PluginPipelineEngine({
      wasmExecutor: makeMockWasmExecutor(() =>
        transformed ? { action: "TRANSFORM", text: transformed } : { action: "PASS" },
      ),
      webhookExecutor: new WebhookPluginExecutor({
        fetchImpl: async (url) => {
          started.push(url);
          if (url.endsWith("/first")) return firstVerdict.promise;
          return Response.json({ action: "BLOCK", rule_code: "SECOND_BLOCK" });
        },
      }),
    });
    const session = engine.createStreamSession(
      plugins.map((plugin, priority) => ({ plugin_id: plugin.id, priority })),
      new Map(plugins.map((plugin) => [plugin.id, plugin])),
      {
        request_id: "ordered-cutoff",
        billing_account_id: "tenant",
        model: "model",
        operation: "chat",
      },
      () => undefined,
    );
    try {
      await session.push(text);
      firstVerdict.resolve(Response.json({ action: "BLOCK", rule_code: "FIRST_BLOCK" }));
      expect(await session.finalize()).toMatchObject({
        emit: "",
        blocked: true,
        rule_code: "FIRST_BLOCK",
        charge_policy: "CHARGE_CUSTOMER",
      });
      expect(started).toEqual(["http://review.invalid/first"]);
    } finally {
      firstVerdict.resolve(Response.json({ action: "PASS" }));
      await session.cancelPending();
    }
  },
);

test.each([
  ["private fragment", ["private fragment"], true],
  ["private fragment", ["pri", "vate ", "fragment"], true],
  ["private fragment", ["备注 ", "private fragment"], true],
  ["private fragment", ["pri", "mer ", "fragment"], false],
] as const)(
  "symptom: HOLD at EOF skips downstream WASM chunk review (%s, chunks %p)",
  async (blockedText, chunks, blocked) => {
    const reviewed: string[] = [];
    const wasmBytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
    const wasm: PluginRecord = {
      id: "review-tail",
      name: "review-tail",
      version: "1",
      kind: "WASM",
      capability: "CONTENT",
      provider_config: null,
      digest: new Bun.CryptoHasher("sha256").update(wasmBytes).digest("hex"),
      wasm_bytes: wasmBytes,
      webhook_config: null,
      signature: null,
      signing_key_id: null,
      manifest: { hooks: ["on_stream_chunk"] },
      enabled: true,
    };
    const hold: PluginRecord = {
      ...wasm,
      id: "hold-first",
      kind: "WEBHOOK",
      wasm_bytes: null,
      webhook_config: { url: "http://review.invalid", stream_mode: "HOLD_UNTIL_APPROVED" },
      manifest: { hooks: ["on_stream_end"] },
    };
    const engine = new PluginPipelineEngine({
      wasmExecutor: makeMockWasmExecutor((_hook, text) => {
        reviewed.push(text);
        return text.includes(blockedText)
          ? { action: "BLOCK", rule_code: "PRIVATE_FRAGMENT" }
          : { action: "PASS" };
      }),
      webhookExecutor: new WebhookPluginExecutor({
        fetchImpl: async () => Response.json({ action: "PASS" }),
      }),
    });
    const session = engine.createStreamSession(
      [
        { plugin_id: hold.id, priority: 0 },
        { plugin_id: wasm.id, priority: 1 },
      ],
      new Map([
        [wasm.id, wasm],
        [hold.id, hold],
      ]),
      {
        request_id: "review-tail",
        billing_account_id: "tenant",
        model: "model",
        operation: "chat",
      },
      () => undefined,
    );
    for (const fragment of chunks) {
      expect(await session.push(fragment)).toMatchObject({ emit: "", blocked: false });
    }
    expect(reviewed).toEqual([]);
    const finished = await session.finalize();
    expect(reviewed).toEqual([chunks.join("")]);
    if (blocked)
      expect(finished).toMatchObject({ emit: "", blocked: true, rule_code: "PRIVATE_FRAGMENT" });
    else expect(finished).toMatchObject({ emit: chunks.join(""), blocked: false });
  },
);

test("symptom: a WASM end transform skips the next WASM chunk reviewer", async () => {
  const wasmBytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
  const transform: PluginRecord = {
    id: "terminal-transform",
    name: "terminal-transform",
    version: "1",
    kind: "WASM",
    capability: "CONTENT",
    provider_config: null,
    digest: new Bun.CryptoHasher("sha256").update(wasmBytes).digest("hex"),
    wasm_bytes: wasmBytes,
    webhook_config: null,
    signature: null,
    signing_key_id: null,
    manifest: { hooks: ["on_stream_end"] },
    enabled: true,
  };
  const reviewer: PluginRecord = {
    ...transform,
    id: "chunk-reviewer",
    manifest: { hooks: ["on_stream_chunk"] },
  };
  const engine = new PluginPipelineEngine({
    wasmExecutor: makeMockWasmExecutor((hook, text) => {
      if (hook === "on_stream_end") return { action: "TRANSFORM", text: "restricted footer" };
      if (text === "restricted footer") return { action: "BLOCK", rule_code: "FOOTER_BLOCKED" };
      return { action: "PASS" };
    }),
  });
  const session = engine.createStreamSession(
    [
      { plugin_id: transform.id, priority: 0 },
      { plugin_id: reviewer.id, priority: 1 },
    ],
    new Map([
      [transform.id, transform],
      [reviewer.id, reviewer],
    ]),
    { request_id: "review-footer", billing_account_id: "p", model: "m", operation: "chat" },
    () => undefined,
  );
  expect(await session.push("approved prefix")).toEqual({
    emit: "approved prefix",
    blocked: false,
  });
  expect(await session.finalize()).toMatchObject({
    emit: "",
    blocked: true,
    rule_code: "FOOTER_BLOCKED",
  });
});

test.each([
  ["ASCII", 63],
  ["ASCII", 64],
  ["ASCII", 65],
  ["mixed UTF-8", 63],
  ["mixed UTF-8", 64],
  ["mixed UTF-8", 65],
] as const)(
  "symptom: a terminal drain crosses a 64-byte Webhook limit (%s, %i bytes)",
  async (encoding, bytes) => {
    const wide = encoding === "mixed UTF-8" ? Math.floor(bytes / 3) : 0;
    const text = "界".repeat(wide) + "a".repeat(bytes - 3 * wide);
    const wasmBytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
    const wasm: PluginRecord = {
      id: "tail-buffer",
      name: "tail-buffer",
      version: "1",
      kind: "WASM",
      capability: "CONTENT",
      provider_config: null,
      digest: new Bun.CryptoHasher("sha256").update(wasmBytes).digest("hex"),
      wasm_bytes: wasmBytes,
      webhook_config: null,
      signature: null,
      signing_key_id: null,
      manifest: { hooks: ["on_stream_chunk", "on_stream_end"], window_bytes: 128 },
      enabled: true,
    };
    const hold: PluginRecord = {
      ...wasm,
      id: "bounded-hold",
      kind: "WEBHOOK",
      wasm_bytes: null,
      webhook_config: { url: "http://review.invalid", max_buffer_bytes: 64 },
      manifest: { hooks: ["on_stream_end"] },
    };
    const reviewed: string[] = [];
    const engine = new PluginPipelineEngine({
      wasmExecutor: makeMockWasmExecutor(() => ({ action: "PASS" })),
      webhookExecutor: new WebhookPluginExecutor({
        fetchImpl: async (_, init) => {
          reviewed.push(JSON.parse(String(init?.body)).text);
          return Response.json({ action: "PASS" });
        },
      }),
    });
    const session = engine.createStreamSession(
      [
        { plugin_id: wasm.id, priority: 0 },
        { plugin_id: hold.id, priority: 1 },
      ],
      new Map([
        [wasm.id, wasm],
        [hold.id, hold],
      ]),
      { request_id: "bounded-tail", billing_account_id: "p", model: "m", operation: "chat" },
      () => undefined,
    );
    expect(await session.push(text)).toEqual({ emit: "", blocked: false });
    const finished = await session.finalize();
    if (bytes > 64) {
      expect(finished).toMatchObject({
        emit: "",
        blocked: true,
        rule_code: "webhook_buffer_limit",
        outcome_kind: "host_capacity",
      });
      expect(reviewed).toEqual([]);
    } else {
      expect(finished).toMatchObject({ emit: text, blocked: false });
      expect(reviewed).toEqual([text]);
    }
  },
);

test("symptom: a configured WASM cannot handle an explicitly empty stream fragment", async () => {
  const wasmBytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
  const wasm: PluginRecord = {
    id: "empty-fragment",
    name: "empty-fragment",
    version: "1",
    kind: "WASM",
    capability: "CONTENT",
    provider_config: null,
    digest: new Bun.CryptoHasher("sha256").update(wasmBytes).digest("hex"),
    wasm_bytes: wasmBytes,
    webhook_config: null,
    signature: null,
    signing_key_id: null,
    manifest: { hooks: ["on_stream_chunk"] },
    enabled: true,
  };
  const engine = new PluginPipelineEngine({
    wasmExecutor: makeMockWasmExecutor((_hook, text) =>
      text ? { action: "PASS" } : { action: "TRANSFORM", text: "[empty]" },
    ),
  });
  const session = engine.createStreamSession(
    [{ plugin_id: wasm.id, priority: 1 }],
    new Map([[wasm.id, wasm]]),
    {
      request_id: "empty-fragment",
      billing_account_id: "tenant",
      model: "model",
      operation: "chat",
    },
    () => undefined,
  );
  expect(await session.push("")).toEqual({ emit: "[empty]", blocked: false });
});

test("G3.1 WASM sliding window catches cross-chunk PII and redacts cleanly while rejecting invalid signatures", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const wasmBytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
  const digest = new Bun.CryptoHasher("sha256").update(wasmBytes).digest("hex");
  const sig = sign(null, Buffer.from(digest, "utf8"), privateKey).toString("base64");

  const wasm = makeMockWasmExecutor((_hook, text) => {
    if (text.includes("SECRET123")) {
      return { action: "TRANSFORM", text: text.replaceAll("SECRET123", "[REDACTED]") };
    }
    return { action: "PASS" };
  });

  const engine = new PluginPipelineEngine({
    wasmExecutor: wasm,
    signingPublicKeyPem: pubPem,
  });

  const plugin: PluginRecord = {
    id: "p-redact",
    name: "pii-redact",
    version: "1.0.0",
    kind: "WASM",
    capability: "CONTENT",
    provider_config: null,
    digest,
    wasm_bytes: wasmBytes,
    webhook_config: null,
    signature: sig,
    signing_key_id: "k1",
    manifest: {
      hooks: ["on_stream_chunk", "on_stream_end"],
      window_bytes: 12,
    },
    enabled: true,
  };

  const plugins = new Map([[plugin.id, plugin]]);
  let aborted = false;
  const session = engine.createStreamSession(
    [{ plugin_id: plugin.id, priority: 1 }],
    plugins,
    { request_id: "r1", billing_account_id: "pr1", model: "gpt-4o", operation: "chat" },
    () => {
      aborted = true;
    },
  );

  let emitted = "";
  for (const chunk of ["Hello SEC", "RET123 world!"]) {
    const step = await session.push(chunk);
    expect(step.blocked).toBe(false);
    emitted += step.emit;
  }
  const end = await session.finalize();
  expect(end.blocked).toBe(false);
  expect(aborted).toBe(false);
  emitted += end.emit;
  expect(emitted).toBe("Hello [REDACTED] world!");

  const forged: PluginRecord = { ...plugin, id: "p-forged", signature: "Zm9yZ2Vk" };
  const forgedResult = await engine.runUnary(
    "on_response",
    [{ plugin_id: forged.id, priority: 1 }],
    new Map([[forged.id, forged]]),
    { request_id: "r2", billing_account_id: "pr1", model: "gpt-4o", operation: "chat" },
    "hello",
  );
  expect(forgedResult).toMatchObject({ blocked: true, rule_code: "plugin_signature_invalid" });
});

test("Invalid plugin http_status is clamped to 400 and WeakMap integrity cache rejects same-length substituted buffers", async () => {
  const whExec = new WebhookPluginExecutor({
    fetchImpl: (async () =>
      Response.json({
        action: "BLOCK",
        rule_code: "BAD_STATUS",
        http_status: 200,
      })) as unknown as typeof fetch,
  });
  const whRes = await whExec.invoke(
    "wh-bad-status",
    { url: "http://mod.local/status" },
    {
      hook: "on_request",
      request_id: "r-st-1",
      billing_account_id: "p1",
      model: "m",
      operation: "chat",
      text: "hi",
    },
  );
  expect(whRes).toMatchObject({
    action: "BLOCK",
    outcome_kind: "content_decision",
    http_status: 400,
  });

  const badStatusWasm: WasmRuntimeExecutor = {
    runtimeKind: "mock",
    compile() {},
    async invoke() {
      return new TextEncoder().encode(
        JSON.stringify({ action: "BLOCK", rule_code: "WASM_BAD_STATUS", http_status: 999 }),
      );
    },
    close() {},
  };
  const goodBytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
  const goodDigest = new Bun.CryptoHasher("sha256").update(goodBytes).digest("hex");
  const plugin: PluginRecord = {
    id: "p-status-integrity",
    name: "status-integrity",
    version: "1.0.0",
    kind: "WASM",
    capability: "CONTENT",
    provider_config: null,
    digest: goodDigest,
    wasm_bytes: goodBytes,
    webhook_config: null,
    signature: null,
    signing_key_id: null,
    manifest: { hooks: ["on_request"] },
    enabled: true,
  };
  const engine = new PluginPipelineEngine({ wasmExecutor: badStatusWasm });
  const first = await engine.runUnary(
    "on_request",
    [{ plugin_id: plugin.id, priority: 1 }],
    new Map([[plugin.id, plugin]]),
    { request_id: "r-st-2", billing_account_id: "p1", model: "m", operation: "chat" },
    "hi",
  );
  expect(first).toMatchObject({
    blocked: true,
    outcome_kind: "content_decision",
    rule_code: "WASM_BAD_STATUS",
    http_status: 400,
  });

  const tamperedSameLen = new Uint8Array(goodBytes);
  tamperedSameLen[7] = 1;
  const tamperedPlugin: PluginRecord = { ...plugin, wasm_bytes: tamperedSameLen };
  const second = await engine.runUnary(
    "on_request",
    [{ plugin_id: tamperedPlugin.id, priority: 1 }],
    new Map([[tamperedPlugin.id, tamperedPlugin]]),
    { request_id: "r-st-3", billing_account_id: "p1", model: "m", operation: "chat" },
    "hi",
  );
  expect(second).toMatchObject({
    blocked: true,
    outcome_kind: "plugin_fault",
    rule_code: "plugin_digest_mismatch",
  });
});

test.each(["HOLD to WASM", "WASM to WASM", "WASM to HOLD"] as const)(
  "%s passes end-of-stream text through the following transform exactly once",
  async (order) => {
    const bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
    const wasm: PluginRecord = {
      id: "wasm",
      name: "wasm",
      version: "1",
      kind: "WASM",
      capability: "CONTENT",
      provider_config: null,
      digest: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
      wasm_bytes: bytes,
      webhook_config: null,
      signature: null,
      signing_key_id: null,
      manifest: { hooks: ["on_stream_chunk"] },
      enabled: true,
    };
    const finishWasm: PluginRecord = {
      ...wasm,
      id: "footer",
      manifest: { hooks: ["on_stream_end"] },
    };
    const hold: PluginRecord = {
      ...wasm,
      id: "hold",
      kind: "WEBHOOK",
      wasm_bytes: null,
      webhook_config: {
        url: "https://review.invalid/finish",
        stream_mode: "HOLD_UNTIL_APPROVED",
        max_buffer_bytes: 64,
      },
      manifest: { hooks: ["on_stream_end"] },
    };
    for (const parts of [["oak"], ["早", "bl", "ue"], ["a".repeat(56), "b"]]) {
      const plugins =
        order === "HOLD to WASM"
          ? [hold, wasm]
          : order === "WASM to HOLD"
            ? [finishWasm, hold]
            : [finishWasm, wasm];
      const footer = "-end";
      const engine = new PluginPipelineEngine({
        wasmExecutor: makeMockWasmExecutor((hook, text) => ({
          action: "TRANSFORM",
          text: hook === "on_stream_end" ? text + footer : text.toUpperCase(),
        })),
        webhookExecutor: new WebhookPluginExecutor({
          fetchImpl: async (_url, init) => {
            const { text } = JSON.parse(String(init.body)) as { text: string };
            return Response.json(
              order === "WASM to HOLD"
                ? { action: "TRANSFORM", text: text.toUpperCase() }
                : { action: "PASS" },
            );
          },
        }),
      });
      const session = engine.createStreamSession(
        plugins.map((plugin, priority) => ({ plugin_id: plugin.id, priority })),
        new Map(plugins.map((plugin) => [plugin.id, plugin])),
        { request_id: "tail", billing_account_id: "account", model: "m", operation: "chat" },
        () => undefined,
      );
      try {
        let head = "";
        for (const part of parts) head += (await session.push(part)).emit;
        const end = await session.finalize();
        expect(end.blocked).toBe(false);
        expect(head).toBe(order === "WASM to WASM" ? parts.join("").toUpperCase() : "");
        const wanted = parts.join("") + (order === "HOLD to WASM" ? "" : footer);
        expect(head + end.emit).toBe(wanted.toUpperCase());
      } finally {
        await session.cancelPending();
      }
    }
  },
);
