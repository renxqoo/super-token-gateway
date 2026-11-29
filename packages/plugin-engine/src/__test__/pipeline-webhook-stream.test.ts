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

test("symptom: a cutoff overflow sends the partial next window before its text arrives", async () => {
  const webhook = streamWebhook("review", { hooks: ["on_stream_chunk"] }, "STREAM_AND_CUTOFF");
  const engine = new PluginPipelineEngine({
    webhookExecutor: new WebhookPluginExecutor({
      fetchImpl: async (_url, init) => {
        const { text } = JSON.parse(String(init?.body));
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
  await session.push("a".repeat(64) + "se");
  await session.push("cret.");
  expect(await session.finalize()).toMatchObject({ blocked: true, rule_code: "CUTOFF_SECRET" });
});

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
