import { expect, test } from "bun:test";
import type { PluginRecord } from "@gateway/ledger";
import { PluginPipelineEngine, WebhookPluginExecutor } from "../index.ts";

function streamWebhook(
  id: string,
  manifest: PluginRecord["manifest"],
  streamMode: "HOLD_UNTIL_APPROVED" | "STREAM_AND_CUTOFF",
): PluginRecord {
  return {
    id,
    name: id,
    version: "1",
    kind: "WEBHOOK",
    capability: "CONTENT",
    provider_config: null,
    digest: "",
    wasm_bytes: null,
    webhook_config: {
      url: `http://review.invalid/${id}`,
      stream_mode: streamMode,
      max_buffer_bytes: 64,
      window_chars: 256,
      window_ms: 10000,
    },
    signature: null,
    signing_key_id: null,
    manifest,
    enabled: true,
  };
}

test.each(["sample", "sample."])(
  "symptom: cutoff drops an upstream Webhook transformation for %s",
  async (text) => {
    const calls: { path: string; hook: string; text: string }[] = [];
    const before = streamWebhook("rewrite", { hooks: ["on_stream_chunk"] }, "STREAM_AND_CUTOFF");
    const after = streamWebhook(
      "review",
      { hooks: ["on_stream_chunk", "on_stream_end"] },
      "STREAM_AND_CUTOFF",
    );
    const engine = new PluginPipelineEngine({
      webhookExecutor: new WebhookPluginExecutor({
        fetchImpl: async (url, init) => {
          const path = new URL(url).pathname;
          const payload = JSON.parse(String(init?.body));
          calls.push({ path, hook: payload.hook, text: payload.text });
          return Response.json(
            path === "/rewrite"
              ? { action: "TRANSFORM", text: "restricted translation" }
              : payload.text === "restricted translation"
                ? { action: "BLOCK", rule_code: "REVIEW_BLOCKED" }
                : { action: "PASS" },
          );
        },
      }),
    });
    const session = engine.createStreamSession(
      [before, after].map((plugin, priority) => ({ plugin_id: plugin.id, priority })),
      new Map([
        [before.id, before],
        [after.id, after],
      ]),
      { request_id: "cutoff-transform", billing_account_id: "p", model: "m", operation: "chat" },
      () => undefined,
    );
    expect(await session.push(text)).toEqual({ emit: text, blocked: false });
    expect(await session.finalize()).toMatchObject({ blocked: true, rule_code: "REVIEW_BLOCKED" });
    expect(calls).toEqual([
      { path: "/rewrite", hook: "on_stream_chunk", text },
      {
        path: "/review",
        hook: text.endsWith(".") ? "on_stream_chunk" : "on_stream_end",
        text: "restricted translation",
      },
    ]);
  },
);

test.each([
  ["HOLD_UNTIL_APPROVED", "a".repeat(40), "b".repeat(40)],
  ["HOLD_UNTIL_APPROVED", "a".repeat(62), "😀".repeat(17)],
  ["STREAM_AND_CUTOFF", "a".repeat(40), "b".repeat(40)],
] as const)(
  "symptom: %s rejects a full Webhook window instead of sending bounded fragments",
  async (mode, first, second) => {
    const reviewed: string[] = [];
    const webhook = streamWebhook("review", { hooks: ["on_stream_chunk"] }, mode);
    const engine = new PluginPipelineEngine({
      webhookExecutor: new WebhookPluginExecutor({
        fetchImpl: async (_url, init) => {
          reviewed.push(JSON.parse(String(init?.body)).text);
          return Response.json({ action: "PASS" });
        },
      }),
    });
    const session = engine.createStreamSession(
      [{ plugin_id: webhook.id, priority: 0 }],
      new Map([[webhook.id, webhook]]),
      { request_id: "full-window", billing_account_id: "p", model: "m", operation: "chat" },
      () => undefined,
    );
    const one = await session.push(first);
    const two = await session.push(second);
    const tail = await session.finalize();
    expect(tail.blocked).toBe(false);
    expect(one.emit + two.emit + tail.emit).toBe(first + second);
    expect(reviewed.join("")).toBe(first + second);
    for (const sample of reviewed) {
      expect(Buffer.byteLength(sample)).toBeLessThanOrEqual(64);
      expect(sample.isWellFormed()).toBe(true);
    }
  },
);

test.each([false, true])(
  "symptom: a large first cutoff fragment waits for the Webhook verdict (separate stages: %s)",
  async (separateStages) => {
    const entered = Promise.withResolvers<void>();
    const verdict = Promise.withResolvers<Response>();
    const firstReview = streamWebhook("first", { hooks: ["on_stream_chunk"] }, "STREAM_AND_CUTOFF");
    const endReview = streamWebhook("end", { hooks: ["on_stream_end"] }, "STREAM_AND_CUTOFF");
    endReview.webhook_config!.max_buffer_bytes = 4096;
    const laterReview = streamWebhook("later", { hooks: ["on_stream_chunk"] }, "STREAM_AND_CUTOFF");
    const plugins = separateStages ? [firstReview, endReview, laterReview] : [firstReview];
    const engine = new PluginPipelineEngine({
      webhookExecutor: new WebhookPluginExecutor({
        fetchImpl: async () => {
          entered.resolve();
          return verdict.promise;
        },
      }),
    });
    const session = engine.createStreamSession(
      plugins.map((plugin, priority) => ({ plugin_id: plugin.id, priority })),
      new Map(plugins.map((plugin) => [plugin.id, plugin])),
      { request_id: "early-cutoff", billing_account_id: "p", model: "m", operation: "chat" },
      () => undefined,
    );
    const text = "a".repeat(separateStages ? 70 : 192);
    const first = session.push(text);
    try {
      await entered.promise;
      const head = await Promise.race([
        first,
        new Promise<null>((resolve) => setImmediate(() => resolve(null))),
      ]);
      expect(head).toEqual({ emit: text, blocked: false });
    } finally {
      verdict.resolve(Response.json({ action: "PASS" }));
      await first;
      await session.cancelPending();
    }
  },
);

test.each([80, 128])(
  "symptom: a lower-priority cutoff reviews the retained overflow suffix first (limit %s)",
  async (limit) => {
    const first = streamWebhook("first", { hooks: ["on_stream_chunk"] }, "STREAM_AND_CUTOFF");
    const separator = streamWebhook("end", { hooks: ["on_stream_end"] }, "STREAM_AND_CUTOFF");
    separator.webhook_config!.max_buffer_bytes = 4096;
    const later = streamWebhook("later", { hooks: ["on_stream_chunk"] }, "STREAM_AND_CUTOFF");
    later.webhook_config!.max_buffer_bytes = limit;
    later.webhook_config!.charge_policy = "PLATFORM_ABSORB";
    const plugins = [first, separator, later];
    const engine = new PluginPipelineEngine({
      webhookExecutor: new WebhookPluginExecutor({
        fetchImpl: async (url, init) => {
          const { text } = JSON.parse(String(init?.body));
          return Response.json(
            text.includes("secret")
              ? { action: "BLOCK", rule_code: String(url).endsWith("/first") ? "FIRST" : "LATER" }
              : { action: "PASS" },
          );
        },
      }),
    });
    const session = engine.createStreamSession(
      plugins.map((plugin, priority) => ({ plugin_id: plugin.id, priority })),
      new Map(plugins.map((plugin) => [plugin.id, plugin])),
      { request_id: "cutoff-order", billing_account_id: "p", model: "m", operation: "chat" },
      () => undefined,
    );
    await session.push("a".repeat(64) + "secret" + "b".repeat(20));
    expect(await session.finalize()).toMatchObject({
      blocked: true,
      rule_code: "FIRST",
      charge_policy: "CHARGE_CUSTOMER",
    });
  },
);

test("symptom: cutoff overflow defers a sentence-ending suffix to the wrong hook", async () => {
  const webhook = streamWebhook(
    "review",
    { hooks: ["on_stream_chunk", "on_stream_end"] },
    "STREAM_AND_CUTOFF",
  );
  const engine = new PluginPipelineEngine({
    webhookExecutor: new WebhookPluginExecutor({
      fetchImpl: async (_url, init) => {
        const { hook, text } = JSON.parse(String(init?.body));
        return Response.json(
          hook === "on_stream_chunk" && text === "blocked sentence."
            ? { action: "BLOCK", rule_code: "CUTOFF_SENTENCE" }
            : { action: "PASS" },
        );
      },
    }),
  });
  const session = engine.createStreamSession(
    [{ plugin_id: webhook.id, priority: 0 }],
    new Map([[webhook.id, webhook]]),
    { request_id: "cutoff-sentence", billing_account_id: "p", model: "m", operation: "chat" },
    () => undefined,
  );
  await session.push("a".repeat(64) + "blocked sentence.");
  expect(await session.finalize()).toMatchObject({ blocked: true, rule_code: "CUTOFF_SENTENCE" });
});

test.each([1, 2, 3, 4, 5])(
  "symptom: cutoff reviews a partial next window before the last %i bytes arrive",
  async (tail) => {
    const complete = "secret";
    const split = complete.length - tail;
    const prefix = "a".repeat(64);
    const reviewed: string[] = [];
    const webhook = streamWebhook("review", { hooks: ["on_stream_chunk"] }, "STREAM_AND_CUTOFF");
    const engine = new PluginPipelineEngine({
      webhookExecutor: new WebhookPluginExecutor({
        fetchImpl: async (_url, init) => {
          const { text } = JSON.parse(String(init?.body));
          reviewed.push(text);
          return Response.json(
            text.includes("secret")
              ? { action: "BLOCK", rule_code: "CUTOFF_SECRET" }
              : { action: "PASS" },
          );
        },
      }),
    });
    const session = engine.createStreamSession(
      [{ plugin_id: webhook.id, priority: 0 }],
      new Map([[webhook.id, webhook]]),
      { request_id: "cutoff-next-window", billing_account_id: "p", model: "m", operation: "chat" },
      () => undefined,
    );
    await session.push(prefix + complete.slice(0, split));
    expect(reviewed).toEqual([prefix]);
    await session.push(complete.slice(split) + ".");
    expect(await session.finalize()).toMatchObject({ blocked: true, rule_code: "CUTOFF_SECRET" });
    expect(reviewed).toEqual([prefix, complete + "."]);
  },
);

test("symptom: a cutoff transformation exceeds the next Webhook byte limit", async () => {
  const reviewed: string[] = [];
  const expanded = "a".repeat(62) + "😀".repeat(5);
  const rewrite = streamWebhook("rewrite", { hooks: ["on_stream_chunk"] }, "STREAM_AND_CUTOFF");
  const review = streamWebhook(
    "review",
    { hooks: ["on_stream_chunk", "on_stream_end"] },
    "STREAM_AND_CUTOFF",
  );
  const engine = new PluginPipelineEngine({
    webhookExecutor: new WebhookPluginExecutor({
      fetchImpl: async (url, init) => {
        if (String(url).endsWith("/rewrite"))
          return Response.json({ action: "TRANSFORM", text: expanded });
        reviewed.push(JSON.parse(String(init?.body)).text);
        return Response.json({ action: "PASS" });
      },
    }),
  });
  const session = engine.createStreamSession(
    [rewrite, review].map((plugin, priority) => ({ plugin_id: plugin.id, priority })),
    new Map([
      [rewrite.id, rewrite],
      [review.id, review],
    ]),
    { request_id: "expand-cutoff", billing_account_id: "p", model: "m", operation: "chat" },
    () => undefined,
  );
  await session.push("sample.");
  expect(await session.finalize()).toMatchObject({ blocked: false });
  expect(reviewed.join("")).toBe(expanded);
  for (const sample of reviewed) {
    expect(Buffer.byteLength(sample)).toBeLessThanOrEqual(64);
    expect(sample.isWellFormed()).toBe(true);
  }
});

function reviewHeld(
  plugins: PluginRecord[],
  decide: (path: string, text: string, hook: string) => Record<string, unknown>,
) {
  const reviewed: { path: string; hook: string; text: string }[] = [];
  const engine = new PluginPipelineEngine({
    webhookExecutor: new WebhookPluginExecutor({
      fetchImpl: async (url, init) => {
        const path = new URL(url).pathname;
        const { hook, text } = JSON.parse(String(init?.body));
        reviewed.push({ path, hook, text });
        return Response.json(decide(path, text, hook));
      },
    }),
  });
  const session = engine.createStreamSession(
    plugins.map((plugin, priority) => ({ plugin_id: plugin.id, priority })),
    new Map(plugins.map((plugin) => [plugin.id, plugin])),
    { request_id: "held-overlap", billing_account_id: "p", model: "m", operation: "chat" },
    () => undefined,
  );
  return { reviewed, session };
}

test.each([
  { where: "one oversized push", parts: ["x".repeat(59) + "FORBIDDEN tail"], chars: 256 },
  { where: "two reviewed windows", parts: ["xxxxFORB", "IDDEN tail"], chars: 8 },
  { where: "a sentence boundary", parts: ["visit FORB.", "IDDEN tail"], chars: 256 },
  { where: "the final review", parts: ["xxxxFORB", "IDDEN"], chars: 8 },
  { where: "an oversized final batch", parts: ["x".repeat(59) + "FORB", "IDDEN tail"], chars: 256 },
])(
  "symptom: HOLD review with an overlap releases a blocked word split by $where",
  async ({ where, parts, chars }) => {
    const word = where === "a sentence boundary" ? "FORB.IDDEN" : "FORBIDDEN";
    const manifests: PluginRecord["manifest"][] = [
      { hooks: ["on_stream_chunk"] },
      { hooks: ["on_stream_chunk", "on_stream_end"] },
      {},
    ];
    for (const manifest of manifests) {
      const run = async (text: readonly string[]) => {
        const plugin = streamWebhook("review", manifest, "HOLD_UNTIL_APPROVED");
        Object.assign(plugin.webhook_config!, { window_chars: chars, overlap_bytes: 16 });
        const { reviewed, session } = reviewHeld([plugin], (_path, input, hook) =>
          hook === "on_stream_chunk" && input.includes(word)
            ? { action: "BLOCK", rule_code: "WORD" }
            : { action: "PASS" },
        );
        let delivered = "";
        for (const part of text) delivered += (await session.push(part)).emit;
        const end = await session.finalize();
        for (const sample of reviewed) {
          expect(Buffer.byteLength(sample.text)).toBeLessThanOrEqual(64);
        }
        return { delivered: delivered + end.emit, blocked: end.blocked, rule: end.rule_code };
      };
      const source = parts.join("");
      const blocked = await run(parts);
      expect(blocked, JSON.stringify(manifest)).toMatchObject({ blocked: true, rule: "WORD" });
      expect(source.slice(0, source.indexOf(word)).startsWith(blocked.delivered)).toBe(true);
      const harmless = parts.map((part) => part.replace("FORB", "SAFE"));
      expect(await run(harmless), JSON.stringify(manifest)).toMatchObject({
        blocked: false,
        delivered: harmless.join(""),
      });
    }
  },
);

test("symptom: a HOLD rewrite that outgrows the next window lets its reviewer miss a split word", async () => {
  const rewritten = "x".repeat(59) + "FORBIDDEN tail";
  for (const [word, blocked] of [
    ["FORBIDDEN", true],
    ["ABSENT", false],
  ] as const) {
    const rewrite = streamWebhook("rewrite", {}, "HOLD_UNTIL_APPROVED");
    const review = streamWebhook("review", {}, "HOLD_UNTIL_APPROVED");
    for (const plugin of [rewrite, review]) {
      Object.assign(plugin.webhook_config!, { overlap_bytes: 16 });
    }
    const { reviewed, session } = reviewHeld([rewrite, review], (path, text) => {
      if (path === "/rewrite" && text === "sample") return { action: "TRANSFORM", text: rewritten };
      return path === "/review" && text.includes(word)
        ? { action: "BLOCK", rule_code: "WORD" }
        : { action: "PASS" };
    });
    const pushed = await session.push("sample");
    const end = await session.finalize();
    expect(end.blocked).toBe(blocked);
    expect(pushed.emit + end.emit).toBe(blocked ? "" : rewritten);
    for (const { text } of reviewed) expect(Buffer.byteLength(text)).toBeLessThanOrEqual(64);
  }
});

test("held overlap text is reviewed again with new text but never triggers a review by itself", async () => {
  const plugin = streamWebhook(
    "review",
    { hooks: ["on_stream_chunk", "on_stream_end"] },
    "HOLD_UNTIL_APPROVED",
  );
  Object.assign(plugin.webhook_config!, { window_chars: 8, overlap_bytes: 12 });
  const { reviewed, session } = reviewHeld([plugin], () => ({ action: "PASS" }));
  const emitted: string[] = [];
  for (const letter of "abcdefghijklmnopqrstuvwxyz") {
    const { emit } = await session.push(letter);
    if (emit) emitted.push(emit);
  }
  emitted.push((await session.finalize()).emit);
  expect(reviewed.map(({ hook, text }) => `${hook}:${text}`)).toEqual([
    "on_stream_chunk:abcdefgh",
    "on_stream_chunk:abcdefghijklmnop",
    "on_stream_chunk:efghijklmnopqrstuvwx",
    "on_stream_chunk:mnopqrstuvwxyz",
    "on_stream_end:mnopqrstuvwxyz",
  ]);
  expect(emitted).toEqual(["abcd", "efghijkl", "mnopqrstuvwxyz"]);
});

test("a stream that ends without new text releases its approved overlap without another review", async () => {
  const plugin = streamWebhook(
    "review",
    { hooks: ["on_stream_chunk", "on_stream_end"] },
    "HOLD_UNTIL_APPROVED",
  );
  Object.assign(plugin.webhook_config!, { overlap_bytes: 8 });
  const { reviewed, session } = reviewHeld([plugin], (_path, _text) =>
    reviewed.length === 1 ? { action: "PASS" } : { action: "BLOCK", rule_code: "REPEATED" },
  );
  const pushed = await session.push("approved sentence.");
  const end = await session.finalize();
  expect(pushed.emit).toBe("approved s");
  expect(end).toMatchObject({ blocked: false, emit: "entence." });
  expect(reviewed.map(({ text }) => text)).toEqual(["approved sentence."]);
});

test("HOLD webhooks with different overlaps each keep their own window limit and overlap", async () => {
  const wide = streamWebhook("wide", {}, "HOLD_UNTIL_APPROVED");
  Object.assign(wide.webhook_config!, { max_buffer_bytes: 256, overlap_bytes: 128 });
  const narrow = streamWebhook("narrow", {}, "HOLD_UNTIL_APPROVED");
  Object.assign(narrow.webhook_config!, { overlap_bytes: 16 });
  const { reviewed, session } = reviewHeld([wide, narrow], () => ({ action: "PASS" }));
  const source = "0123456789".repeat(60);
  let delivered = "";
  for (let at = 0; at < source.length; at += 37) {
    delivered += (await session.push(source.slice(at, at + 37))).emit;
  }
  delivered += (await session.finalize()).emit;
  expect(delivered).toBe(source);
  for (const [path, limit] of [
    ["/wide", 256],
    ["/narrow", 64],
  ] as const) {
    const samples = reviewed.filter((sample) => sample.path === path);
    expect(samples.length, path).toBeGreaterThan(2);
    for (const { text } of samples)
      expect(Buffer.byteLength(text), path).toBeLessThanOrEqual(limit);
  }
});

test("symptom: an invalid stored overlap sends requests above the review window limit", async () => {
  const plugin = streamWebhook("review", {}, "HOLD_UNTIL_APPROVED");
  Object.assign(plugin.webhook_config!, { overlap_bytes: 128 });
  const { reviewed, session } = reviewHeld([plugin], () => ({ action: "PASS" }));
  expect(await session.push("a".repeat(199) + ".")).toEqual({ blocked: true, emit: "" });
  expect(await session.finalize()).toMatchObject({
    blocked: true,
    rule_code: "webhook_buffer_limit",
  });
  expect(reviewed).toHaveLength(0);
});

test("symptom: a downstream rewrite replaces the overlap an earlier reviewer needs", async () => {
  const first = streamWebhook("first", {}, "HOLD_UNTIL_APPROVED");
  const rewrite = streamWebhook("rewrite", {}, "HOLD_UNTIL_APPROVED");
  for (const plugin of [first, rewrite]) {
    Object.assign(plugin.webhook_config!, { overlap_bytes: 16, window_chars: 4 });
  }
  const { session } = reviewHeld([first, rewrite], (path, text) => {
    if (path === "/first" && text.includes("AB.CD")) return { action: "BLOCK", rule_code: "WORD" };
    if (path === "/rewrite" && text.includes("AB.")) {
      return { action: "TRANSFORM", text: text.replace("AB.", "__.") };
    }
    return { action: "PASS" };
  });
  expect((await session.push("safe sentence AB.")).blocked).toBe(false);
  await session.push("CD");
  expect(await session.finalize()).toMatchObject({ blocked: true, rule_code: "WORD", emit: "" });
});

test("symptom: text released by an earlier webhook at the end splits a word across later windows", async () => {
  for (const [word, blocked] of [
    ["FORBIDDEN", true],
    ["ABSENT", false],
  ] as const) {
    const first = streamWebhook("first", { hooks: ["on_stream_end"] }, "HOLD_UNTIL_APPROVED");
    first.webhook_config!.max_buffer_bytes = 4096;
    const later = streamWebhook("later", {}, "HOLD_UNTIL_APPROVED");
    Object.assign(later.webhook_config!, { overlap_bytes: 16 });
    const { reviewed, session } = reviewHeld([first, later], (path, text) =>
      path === "/later" && text.includes(word)
        ? { action: "BLOCK", rule_code: "WORD" }
        : { action: "PASS" },
    );
    const source = "x".repeat(59) + "FORBIDDEN tail";
    expect((await session.push(source)).emit).toBe("");
    const end = await session.finalize();
    expect(end).toMatchObject({ blocked, emit: blocked ? "" : source });
    const samples = reviewed.filter(({ path }) => path === "/later");
    expect(samples.length).toBeGreaterThan(1);
    for (const { text } of samples) expect(Buffer.byteLength(text)).toBeLessThanOrEqual(64);
  }
});

test.each(["x", "中"])(
  "held overlap text counts toward the final window limit (%s)",
  async (character) => {
    for (let length = 1; length <= 120; length++) {
      const first = streamWebhook("first", {}, "HOLD_UNTIL_APPROVED");
      Object.assign(first.webhook_config!, { overlap_bytes: 32, window_chars: 5 });
      const later = streamWebhook("later", {}, "HOLD_UNTIL_APPROVED");
      Object.assign(later.webhook_config!, { overlap_bytes: 16, window_chars: 5 });
      for (const lateWindow of [5, 256]) {
        later.webhook_config!.window_chars = lateWindow;
        for (const size of [1, 7, 19]) {
          const label = JSON.stringify({ length, lateWindow, size });
          const { reviewed, session } = reviewHeld([first, later], () => ({ action: "PASS" }));
          const source = character.repeat(length);
          let delivered = "";
          for (let at = 0; at < length; at += size) {
            delivered += (await session.push(source.slice(at, at + size))).emit;
          }
          delivered += (await session.finalize()).emit;
          expect(delivered, label).toBe(source);
          expect(reviewed.length, label).toBeGreaterThan(1);
          for (const { text } of reviewed) {
            expect(Buffer.byteLength(text), label).toBeLessThanOrEqual(64);
          }
        }
      }
    }
  },
);

test("a full window that includes held overlap text is reviewed without waiting for more text", async () => {
  const plugin = streamWebhook("review", {}, "HOLD_UNTIL_APPROVED");
  Object.assign(plugin.webhook_config!, { overlap_bytes: 16 });
  const { reviewed, session } = reviewHeld([plugin], () => ({ action: "PASS" }));
  const source = "a".repeat(64) + "b".repeat(48);
  const { emit } = await session.push(source);
  expect(reviewed.map(({ text }) => text)).toEqual([
    "a".repeat(64),
    "a".repeat(16) + "b".repeat(48),
  ]);
  expect(emit + (await session.finalize()).emit).toBe(source);
});

test("a later HOLD rewrite leaves the earlier reviewer's own overlap intact", async () => {
  for (const firstOverlap of [4, 8]) {
    for (const laterOverlap of [4, 8]) {
      for (const width of [1, 5, 9]) {
        const first = streamWebhook("original", {}, "HOLD_UNTIL_APPROVED");
        const later = streamWebhook("capitalise", {}, "HOLD_UNTIL_APPROVED");
        Object.assign(first.webhook_config!, { overlap_bytes: firstOverlap, window_chars: 5 });
        Object.assign(later.webhook_config!, { overlap_bytes: laterOverlap, window_chars: 7 });
        const { session, reviewed } = reviewHeld([first, later], (path, text) =>
          path === "/capitalise"
            ? { action: "TRANSFORM", text: text.toUpperCase() }
            : { action: "PASS" },
        );
        const source = "amber.pearl.cedar.blue";
        let delivered = "";
        try {
          for (let at = 0; at < source.length; at += width) {
            delivered += (await session.push(source.slice(at, at + width))).emit;
          }
          const end = await session.finalize();
          expect(end.blocked).toBe(false);
          expect(delivered + end.emit).toBe(source.toUpperCase());
          const upstream = reviewed
            .filter(({ path }) => path === "/original")
            .map(({ text }) => text);
          expect(upstream.length).toBeGreaterThan(1);
          for (const text of upstream) expect(source).toContain(text);
          for (let at = 1; at < source.length; at++) {
            const neighbours = source.slice(at - 1, at + 1);
            expect(
              upstream.some((text) => text.includes(neighbours)),
              neighbours,
            ).toBe(true);
          }
        } finally {
          await session.cancelPending();
        }
      }
    }
  }
});

test("HOLD text expanded at EOF reaches a later overlapping reviewer across each UTF-8 split", async () => {
  const marker = "Maple🌿";
  for (const bytes of [64, 96]) {
    for (const overlap of [12, 20]) {
      for (let cut = 1; cut < Buffer.byteLength(marker); cut++) {
        const first = streamWebhook("expand", { hooks: ["on_stream_end"] }, "HOLD_UNTIL_APPROVED");
        const second = streamWebhook("read", {}, "HOLD_UNTIL_APPROVED");
        Object.assign(second.webhook_config!, { max_buffer_bytes: bytes, overlap_bytes: overlap });
        const expanded = "x".repeat(bytes - cut) + marker + " fallen leaves";
        const { session, reviewed } = reviewHeld([first, second], (path, text) =>
          path === "/expand" && text === "ready"
            ? { action: "TRANSFORM", text: expanded }
            : { action: "PASS" },
        );
        try {
          expect((await session.push("rea")).emit).toBe("");
          expect((await session.push("dy")).emit).toBe("");
          expect(await session.finalize()).toMatchObject({ blocked: false, emit: expanded });
          const samples = reviewed.filter(({ path }) => path === "/read");
          expect(samples.length).toBeGreaterThan(1);
          expect(samples.some(({ text }) => text.includes(marker))).toBe(true);
          for (const { text } of samples) {
            expect(text.isWellFormed()).toBe(true);
            expect(Buffer.byteLength(text)).toBeLessThanOrEqual(bytes);
          }
        } finally {
          await session.cancelPending();
        }
      }
    }
  }
});
