import { expect, test } from "bun:test";
import type { PluginRecord } from "@gateway/ledger";
import { PluginPipelineEngine, WebhookPluginExecutor } from "../index.ts";

const SEED = 20261130;
const SECRET = "K7é中🔑Z";
const HELD_BYTES = Buffer.byteLength("K7é中🔑");
const MASK = "[X]";
const pieces = ["K", "K7", "K7é", "K7é中", "K7é中🔑", "7é中🔑Z", "Z", "a", "🔒", "文", " ", "x."];

function makeRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function createSession(action: "mask" | "block", windowBytes: number) {
  const wasmBytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
  const plugin: PluginRecord = {
    id: "window-review",
    name: "window-review",
    version: "1",
    kind: "WASM",
    capability: "CONTENT",
    provider_config: null,
    digest: new Bun.CryptoHasher("sha256").update(wasmBytes).digest("hex"),
    wasm_bytes: wasmBytes,
    webhook_config: null,
    signature: null,
    signing_key_id: null,
    manifest: { hooks: ["on_stream_chunk", "on_stream_end"], window_bytes: windowBytes },
    enabled: true,
  };
  const engine = new PluginPipelineEngine({
    wasmExecutor: {
      runtimeKind: "mock",
      compile() {},
      async invoke(_id, _hook, input) {
        const { text } = JSON.parse(new TextDecoder().decode(input)) as { text: string };
        const decision = !text.includes(SECRET)
          ? { action: "PASS" }
          : action === "block"
            ? { action: "BLOCK", rule_code: "SECRET" }
            : { action: "TRANSFORM", text: text.replaceAll(SECRET, MASK) };
        return new TextEncoder().encode(JSON.stringify(decision));
      },
      close() {},
    },
  });
  return engine.createStreamSession(
    [{ plugin_id: plugin.id, priority: 0 }],
    new Map([[plugin.id, plugin]]),
    { request_id: "window", billing_account_id: "tenant", model: "model", operation: "chat" },
    () => undefined,
  );
}

function scenario(rng: () => number) {
  let text = "";
  const count = 1 + Math.floor(rng() * 16);
  for (let i = 0; i < count; i++) {
    text += rng() < 0.15 ? SECRET : pieces[Math.floor(rng() * pieces.length)]!;
  }
  const points = [...text];
  const parts: string[] = [];
  for (let at = 0; at < points.length;) {
    const size = 1 + Math.floor(rng() * 5);
    parts.push(points.slice(at, at + size).join(""));
    at += size;
  }
  return { text, parts };
}

test.each([HELD_BYTES, HELD_BYTES + 1, HELD_BYTES + 5, 64])(
  "property: a %i-byte WASM window masks a split match exactly like one scan of the whole text (seed 20261130)",
  async (windowBytes) => {
    const rng = makeRng(SEED);
    let split = 0;
    for (let i = 0; i < 1000; i++) {
      const { text, parts } = scenario(rng);
      const session = createSession("mask", windowBytes);
      let delivered = "";
      for (const part of parts) delivered += (await session.push(part)).emit;
      const end = await session.finalize();
      const label = JSON.stringify(parts);
      expect(end.blocked, label).toBe(false);
      expect(delivered + end.emit, label).toBe(text.split(SECRET).join(MASK));
      if (text.includes(SECRET) && !parts.some((part) => part.includes(SECRET))) split++;
    }
    expect(split).toBeGreaterThan(200);
  },
);

test.each([HELD_BYTES, HELD_BYTES + 1, HELD_BYTES + 5, 64])(
  "property: a %i-byte WASM window blocks a split match before releasing any of it (seed 20261130)",
  async (windowBytes) => {
    const rng = makeRng(SEED + 1);
    const outcomes = { blocked: 0, passed: 0 };
    for (let i = 0; i < 1000; i++) {
      const { text, parts } = scenario(rng);
      const session = createSession("block", windowBytes);
      let delivered = "";
      for (const part of parts) {
        delivered += (await session.push(part)).emit;
        if (session.isBlocked()) break;
      }
      const end = await session.finalize();
      delivered += end.emit;
      const label = JSON.stringify(parts);
      const first = text.indexOf(SECRET);
      if (first < 0) {
        outcomes.passed++;
        expect(end.blocked, label).toBe(false);
        expect(delivered, label).toBe(text);
      } else {
        outcomes.blocked++;
        expect(end, label).toMatchObject({ blocked: true, rule_code: "SECRET" });
        expect(text.slice(0, first).startsWith(delivered), `${label} gave ${delivered}`).toBe(true);
      }
    }
    expect(outcomes.blocked).toBeGreaterThan(200);
    expect(outcomes.passed).toBeGreaterThan(200);
  },
);

const webhookManifests: PluginRecord["manifest"][] = [
  { hooks: ["on_stream_chunk"] },
  { hooks: ["on_stream_chunk", "on_stream_end"] },
  {},
];
const webhookCases = [Buffer.byteLength(SECRET) - 1, 16, 32].flatMap((overlap) =>
  [5, 20, 256].flatMap((windowChars) =>
    webhookManifests.map((manifest) => ({ overlap, windowChars, manifest })),
  ),
);

function createWebhookSession(
  action: "mask" | "block",
  { overlap, windowChars, manifest }: (typeof webhookCases)[number],
) {
  const windows: string[] = [];
  const plugin: PluginRecord = {
    id: "held-review",
    name: "held-review",
    version: "1",
    kind: "WEBHOOK",
    capability: "CONTENT",
    provider_config: null,
    digest: "",
    wasm_bytes: null,
    webhook_config: {
      url: "http://review.invalid",
      stream_mode: "HOLD_UNTIL_APPROVED",
      window_chars: windowChars,
      window_ms: 5000,
      max_buffer_bytes: 64,
      overlap_bytes: overlap,
    },
    signature: null,
    signing_key_id: null,
    manifest,
    enabled: true,
  };
  const engine = new PluginPipelineEngine({
    webhookExecutor: new WebhookPluginExecutor({
      fetchImpl: async (_url, init) => {
        const { text } = JSON.parse(String(init?.body)) as { text: string };
        windows.push(text);
        return Response.json(
          !text.includes(SECRET)
            ? { action: "PASS" }
            : action === "block"
              ? { action: "BLOCK", rule_code: "SECRET" }
              : { action: "TRANSFORM", text: text.replaceAll(SECRET, MASK) },
        );
      },
    }),
  });
  const session = engine.createStreamSession(
    [{ plugin_id: plugin.id, priority: 0 }],
    new Map([[plugin.id, plugin]]),
    { request_id: "held", billing_account_id: "tenant", model: "model", operation: "chat" },
    () => undefined,
  );
  return { session, windows };
}

function checkWindows(windows: string[], label: string) {
  expect(windows.length, label).toBeGreaterThan(0);
  for (const window of windows) {
    expect(Buffer.byteLength(window), label).toBeLessThanOrEqual(64);
    expect(window.isWellFormed(), label).toBe(true);
  }
}

test.each(webhookCases)(
  "property: a HOLD webhook masks a split match like one scan of the whole text ($overlap/$windowChars/$manifest, seed 20261130)",
  async (options) => {
    const rng = makeRng(SEED + 2);
    let split = 0;
    for (let i = 0; i < 150; i++) {
      const { text, parts } = scenario(rng);
      const { session, windows } = createWebhookSession("mask", options);
      let delivered = "";
      for (const part of parts) delivered += (await session.push(part)).emit;
      const end = await session.finalize();
      const label = JSON.stringify(parts);
      expect(end.blocked, label).toBe(false);
      expect(delivered + end.emit, label).toBe(text.split(SECRET).join(MASK));
      checkWindows(windows, label);
      if (text.includes(SECRET) && !parts.some((part) => part.includes(SECRET))) split++;
    }
    expect(split).toBeGreaterThan(20);
  },
);

test.each(webhookCases)(
  "property: a HOLD webhook blocks a split match before releasing any of it ($overlap/$windowChars/$manifest, seed 20261130)",
  async (options) => {
    const rng = makeRng(SEED + 3);
    const outcomes = { blocked: 0, passed: 0 };
    for (let i = 0; i < 150; i++) {
      const { text, parts } = scenario(rng);
      const { session, windows } = createWebhookSession("block", options);
      let delivered = "";
      for (const part of rng() < 0.2 ? [text] : parts) {
        delivered += (await session.push(part)).emit;
        if (session.isBlocked()) break;
      }
      const end = await session.finalize();
      delivered += end.emit;
      const label = JSON.stringify(parts);
      const first = text.indexOf(SECRET);
      checkWindows(windows, label);
      if (first < 0) {
        outcomes.passed++;
        expect(end.blocked, label).toBe(false);
        expect(delivered, label).toBe(text);
      } else {
        outcomes.blocked++;
        expect(end, label).toMatchObject({ blocked: true, rule_code: "SECRET" });
        expect(text.slice(0, first).startsWith(delivered), `${label} gave ${delivered}`).toBe(true);
      }
    }
    expect(outcomes.blocked).toBeGreaterThan(20);
    expect(outcomes.passed).toBeGreaterThan(20);
  },
);
