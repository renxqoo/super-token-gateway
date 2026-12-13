import { expect, test } from "bun:test";
import type { Protocol, UsageDialect } from "../values/vocabulary.ts";
import {
  createProviderStream,
  observedMessagePricingAttributes,
  hasMessagePricingMismatch,
  type DeclarativeProviderConfig,
  mergeAdapterOverrides,
  SSEParser,
  type SSEEvent,
  UpstreamStreamError,
} from "../index.ts";

const passthrough: DeclarativeProviderConfig = {
  base_dialect: "passthrough",
  usage_dialect: "openai",
  auth: { scheme: "none" },
  endpoints: { default: { path: "/v1/chat/completions" } },
};

function open(
  protocol: Protocol,
  options: {
    pluginUsage?: boolean;
    target?: Protocol;
    usageDialect?: UsageDialect;
    overrides?: Parameters<typeof mergeAdapterOverrides>[1];
  } = {},
) {
  return createProviderStream({
    source: protocol,
    target: options.target ?? protocol,
    usageDialect: options.usageDialect ?? "openai",
    model: "public-model",
    overrides: mergeAdapterOverrides(passthrough, options.overrides ?? {}),
    upstreamStatus: 200,
    includeChatUsage: false,
    pluginUsage: options.pluginUsage ?? false,
  });
}

const sse = (data: string): SSEEvent => ({
  event: "message",
  data,
  id: "",
  wire: `data: ${data}\n\n`,
});

test("property: included cache writes may arrive separately from the prompt total without losing the TTL", () => {
  const totals = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 };
  for (const placement of ["before", "with", "after"]) {
    const stream = open("chat", {
      overrides: {
        usage_cache_partition: {
          hit_field: "details.read",
          writes: { total_fields: ["details.write"], ttl_5m_field: "details.short" },
        },
        usage_aliases: [{ source_path: "usage.details.write", target: "cache_write_tokens" }],
      },
    });
    const send = (body: object) => stream.consume(sse(JSON.stringify(body)), true);
    send({ choices: [{ index: 0, delta: { content: "done" }, finish_reason: "stop" }] });
    const details = { read: 20, write: 30, short: 30 };
    if (placement === "before") send({ choices: [], usage: { details } });
    send({
      choices: [],
      usage: { ...totals, details: placement === "with" ? details : { read: 20 } },
    });
    if (placement === "after") send({ choices: [], usage: { details } });
    send({ choices: [], usage: { completion_tokens: 10 } });
    send({ choices: [], usage: null });
    expect(stream.billingEvidence().usage, placement).toEqual({
      input_tokens: "50",
      cached_input_tokens: "20",
      cache_write_tokens: "30",
      cache_write_5m_tokens: "30",
      output_tokens: "10",
    });
  }
});

test("property: separately reported modality counts cannot exceed the reconciled usage totals", () => {
  for (const dialect of ["openai", "gemini"] as const) {
    for (const late of [false, true]) {
      for (const audio of [15, 21]) {
        const stream = open(dialect === "openai" ? "chat" : "gemini", { usageDialect: dialect });
        const send = (body: object) => stream.consume(sse(JSON.stringify(body)), true);
        const fields = (metadata: object) =>
          dialect === "openai" ? { choices: [], usage: metadata } : { usageMetadata: metadata };
        if (dialect === "openai")
          send({ choices: [{ index: 0, delta: { content: "done" }, finish_reason: "stop" }] });
        else
          send({
            candidates: [
              { index: 0, content: { parts: [{ text: "done" }] }, finishReason: "STOP" },
            ],
          });
        const totals =
          dialect === "openai"
            ? { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 }
            : { promptTokenCount: 20, candidatesTokenCount: 8, totalTokenCount: 28 };
        const details =
          dialect === "openai"
            ? { prompt_tokens_details: { audio_tokens: audio } }
            : { promptTokensDetails: [{ modality: "AUDIO", tokenCount: audio }] };
        function meter() {
          send(fields(late ? totals : details));
          send(fields(late ? details : totals));
          if (dialect === "openai") stream.consume(sse("[DONE]"), false);
          stream.assertComplete();
          return stream.billingEvidence();
        }
        if (audio > 20)
          expect(meter).toThrow(expect.objectContaining({ code: "usage_alias_conflict" }));
        else expect(meter().usage?.audio_input_tokens).toBe(String(audio));
      }
    }
  }
});

test("property: separate aggregate and TTL cache reports settle in either order, while an incomplete final partition rejects", () => {
  for (const details of [
    [{ short: 30 }, { write: 30 }],
    [{ write: 30 }, { short: 30 }],
    [{ short: 30 }],
  ]) {
    const stream = open("chat", {
      overrides: {
        usage_cache_partition: {
          hit_field: "details.read",
          writes: { total_fields: ["details.write"], ttl_5m_field: "details.short" },
        },
      },
    });
    const send = (body: object) => stream.consume(sse(JSON.stringify(body)), true);
    send({ choices: [{ index: 0, delta: { content: "done" }, finish_reason: "stop" }] });
    send({
      choices: [],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 10,
        total_tokens: 110,
        details: { read: 20 },
      },
    });
    for (const snapshot of details) send({ choices: [], usage: { details: snapshot } });
    stream.consume(sse("[DONE]"), false);
    if (details.length === 1)
      expect(() => stream.billingEvidence()).toThrow(
        expect.objectContaining({ code: "usage_alias_conflict" }),
      );
    else
      expect(stream.billingEvidence().usage).toEqual({
        input_tokens: "50",
        cached_input_tokens: "20",
        cache_write_tokens: "30",
        cache_write_5m_tokens: "30",
        output_tokens: "10",
      });
  }
});

test("property: independently reported Gemini modality partitions are validated as a whole", () => {
  for (const totalFirst of [true, false]) {
    const stream = open("gemini", { usageDialect: "gemini" });
    const totals = { promptTokenCount: 20, candidatesTokenCount: 8, totalTokenCount: 28 };
    const details = {
      promptTokensDetails: [
        { modality: "TEXT", tokenCount: 19 },
        { modality: "AUDIO", tokenCount: 2 },
      ],
    };
    stream.consume(
      sse(
        JSON.stringify({
          candidates: [{ index: 0, content: { parts: [{ text: "done" }] }, finishReason: "STOP" }],
        }),
      ),
      true,
    );
    expect(() => {
      for (const usageMetadata of totalFirst ? [totals, details] : [details, totals])
        stream.consume(sse(JSON.stringify({ usageMetadata })), true);
      stream.assertComplete();
      stream.billingEvidence();
    }).toThrow(expect.objectContaining({ code: "usage_alias_conflict" }));
  }
});

test("property: later terminal samples cannot lower billable cache or modality counters", () => {
  for (const metering of ["write", "5m", "audio", "gemini"] as const) {
    for (const next of [30, 10]) {
      const gemini = metering === "gemini";
      const stream = open(gemini ? "gemini" : "chat", {
        usageDialect: gemini ? "gemini" : "openai",
        overrides: {
          usage_cache_partition: {
            hit_field: "cache.hit",
            writes: { total_fields: ["cache.write"], ttl_5m_field: "cache.short" },
          },
        },
      });
      const send = (body: object) => stream.consume(sse(JSON.stringify(body)), true);
      if (gemini)
        send({
          candidates: [{ index: 0, content: { parts: [{ text: "done" }] }, finishReason: "STOP" }],
        });
      else send({ choices: [{ index: 0, delta: { content: "done" }, finish_reason: "stop" }] });
      const record = (value: number) =>
        gemini
          ? {
              usageMetadata: {
                promptTokenCount: 100,
                candidatesTokenCount: 8,
                totalTokenCount: 108,
                promptTokensDetails: [{ modality: "AUDIO", tokenCount: value }],
              },
            }
          : {
              choices: [],
              usage: {
                prompt_tokens: 100,
                completion_tokens: 8,
                total_tokens: 108,
                ...(metering === "audio"
                  ? { prompt_tokens_details: { audio_tokens: value } }
                  : {
                      cache: {
                        hit: 20,
                        write: metering === "write" ? value : 30,
                        ...(metering === "5m" ? { short: value } : {}),
                      },
                    }),
              },
            };
      send(record(30));
      function finish() {
        send(record(next));
        if (!gemini) stream.consume(sse("[DONE]"), false);
        stream.assertComplete();
        return stream.billingEvidence().usage;
      }
      if (next < 30)
        expect(finish, metering).toThrow(expect.objectContaining({ code: "usage_alias_conflict" }));
      else expect(finish()?.output_tokens, metering).toBe("8");
    }
  }
});
const frame = (body: Record<string, unknown>) => sse(JSON.stringify(body));
const text = (chunks: Uint8Array[]) =>
  chunks.map((chunk) => new TextDecoder().decode(chunk)).join("");
const content = (value: string) => ({ choices: [{ index: 0, delta: { content: value } }] });
const finish = { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] };

test("symptom: a passthrough Chat stream with an unrequested choice index was relayed unchecked", () => {
  const stream = open("chat");
  expect(() =>
    stream.consume(frame({ choices: [{ index: 1, delta: { content: "x" } }] }), false),
  ).toThrow(expect.objectContaining({ status: 502, code: "invalid_upstream" }));
});

test("a passthrough stream presents the public model name instead of the upstream one", () => {
  const stream = open("chat");
  const output = text(
    stream.consume(frame({ model: "vendor-internal", ...content("hi") }), false).chunks,
  );
  expect(output).toContain('"model":"public-model"');
  expect(output).not.toContain("vendor-internal");
});

test("symptom: a passthrough Messages stream accepted DONE before its completion event", () => {
  const stream = open("messages");
  stream.consume(frame({ type: "message_start", message: { usage: { input_tokens: 1 } } }), false);
  expect(() => stream.consume(sse("[DONE]"), false)).toThrow(
    expect.objectContaining({ status: 502, code: "invalid_upstream" }),
  );
});

test("a frame matching an error rule fails with the rule's classification and keeps the frame", () => {
  const stream = open("chat", {
    overrides: {
      error_rules: [{ path: "vendor_code", equals: "rejected", retry_kind: "client_error" }],
    },
  });
  const rejected = { vendor_code: "rejected" };
  let thrown: unknown;
  try {
    stream.consume(frame(rejected), false);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(UpstreamStreamError);
  expect(thrown).toMatchObject({ status: 400, code: "upstream_stream_error" });
  expect((thrown as UpstreamStreamError).provider.retry_kind).toBe("client_error");
  expect(stream.failedFrame).toEqual(rejected);
});

test("symptom: raw Gemini terminal usage drops a previously reported billable alias", () => {
  for (const pages of [1, 7]) {
    for (const finalAlias of [false, true]) {
      const stream = open("gemini", {
        usageDialect: "gemini",
        overrides: { usage_aliases: [{ target: "pages", source_path: "meter.pages" }] },
      });
      stream.consume(
        frame({
          usageMetadata: { promptTokenCount: 11, toolUsePromptTokenCount: 2 },
          ...(finalAlias ? {} : { meter: { pages } }),
        }),
        false,
      );
      stream.consume(
        frame({
          candidates: [{ finishReason: "STOP" }],
          usageMetadata: { candidatesTokenCount: 3 },
          ...(finalAlias ? { meter: { pages } } : {}),
        }),
        false,
      );
      expect(stream.billingEvidence().usage, `pages ${pages} final ${finalAlias}`).toEqual({
        input_tokens: "13",
        output_tokens: "3",
        pages: String(pages),
      });
    }
  }
});

test("plugin chunks are framed under their type for Messages and Responses and unnamed for Chat", () => {
  expect(
    text(
      open("messages", { pluginUsage: true }).consumePluginChunk(
        { type: "message_start", message: { usage: { input_tokens: 1 } } },
        false,
      ).chunks,
    ),
  ).toStartWith("event: message_start\n");
  expect(
    text(
      open("responses", { pluginUsage: true }).consumePluginChunk(
        { type: "response.created", response: {} },
        false,
      ).chunks,
    ),
  ).toStartWith("event: response.created\n");
  expect(
    text(open("chat", { pluginUsage: true }).consumePluginChunk(content("a"), false).chunks),
  ).toStartWith("data: ");
});

test("a plugin Chat stream holds output from the finish chunk and closes with DONE only for Chat", () => {
  const chat = open("chat", { pluginUsage: true });
  chat.consumePluginChunk(content("a"), false);
  expect(chat.holdTerminal).toBe(false);
  chat.consumePluginChunk(finish, false);
  expect(chat.holdTerminal).toBe(true);
  const closing = chat.reportPluginUsage(undefined, true);
  expect(text(closing?.chunks ?? [])).toBe("data: [DONE]\n\n");
  expect(chat.terminal).toBe(true);
  expect(() => chat.assertComplete()).not.toThrow();

  const messages = open("messages", { pluginUsage: true });
  messages.consumePluginChunk({ type: "message_start", message: {} }, false);
  messages.consumePluginChunk({ type: "message_stop" }, false);
  expect(messages.reportPluginUsage(undefined, true)).toBeUndefined();
  expect(messages.terminal).toBe(true);
});

test.each([
  ["messages", [{ type: "message_start", message: {} }], { type: "message_stop" }],
  [
    "responses",
    [{ type: "response.created", response: {} }],
    { type: "response.completed", response: {} },
  ],
  [
    "gemini",
    [{ candidates: [{ content: { parts: [{ text: "answer" }] } }] }],
    { candidates: [{ finishReason: "STOP" }] },
  ],
] as const)(
  "property: WASM %s protocol completion alone allowed truncated plugin streams to succeed",
  (protocol, prefix, terminal) => {
    for (const protocolComplete of [false, true]) {
      for (const pluginDone of [false, true]) {
        const stream = open(protocol, { pluginUsage: true });
        for (const chunk of prefix) stream.consumePluginChunk({ ...chunk }, false);
        if (protocolComplete) stream.consumePluginChunk({ ...terminal }, false);
        stream.reportPluginUsage(undefined, pluginDone);

        if (protocolComplete && pluginDone) expect(() => stream.assertComplete()).not.toThrow();
        else expect(() => stream.assertComplete()).toThrow();
      }
    }
  },
);

test.each([
  [
    "chat",
    finish,
    { choices: [] },
    { choices: [{ index: 0, delta: {}, finish_reason: "length" }] },
  ],
  [
    "messages",
    { type: "message_delta", delta: { stop_reason: "end_turn" } },
    { type: "message_delta", delta: {}, usage: { output_tokens: 2 } },
    { type: "message_delta", delta: { stop_reason: "max_tokens" } },
  ],
  [
    "gemini",
    { candidates: [{ finishReason: "STOP" }] },
    { usageMetadata: { candidatesTokenCount: 2 } },
    { candidates: [{ finishReason: "MAX_TOKENS" }], usageMetadata: { candidatesTokenCount: 2 } },
  ],
] as const)(
  "property: %s stream paths accepted a conflicting finish reason after a valid finish reason",
  (protocol, initial, usageTrailer, conflictingFinish) => {
    for (const mode of ["passthrough", "converted", "wasm"] as const) {
      const target = mode === "converted" ? (protocol === "chat" ? "responses" : "chat") : protocol;
      const stream = open(protocol, {
        target,
        pluginUsage: mode === "wasm",
        ...(protocol === "gemini" && { usageDialect: "gemini" }),
      });
      const consume = (body: Record<string, unknown>) =>
        mode === "wasm"
          ? stream.consumePluginChunk({ ...body }, false)
          : stream.consume(frame(body), false);
      consume(initial);
      expect(() => consume(usageTrailer), mode).not.toThrow();
      if (mode !== "wasm") {
        const repeat = protocol === "gemini" ? { ...initial, ...usageTrailer } : initial;
        expect(() => consume(repeat), mode).not.toThrow();
      }
      expect(() => consume(conflictingFinish), mode).toThrow(
        expect.objectContaining({ status: 502, code: "unexpected_trailing_event" }),
      );
    }
  },
);

test.each([
  ["chat", [content("a"), finish], content("late")],
  [
    "messages",
    [{ type: "message_start", message: {} }, { type: "message_stop" }],
    { type: "ping" },
  ],
  [
    "responses",
    [{ type: "response.completed", response: {} }],
    { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "late" },
  ],
] as const)(
  "%s plugin output after the protocol completion is rejected",
  (protocol, prefix, late) => {
    const stream = open(protocol, { pluginUsage: true });
    for (const chunk of prefix) stream.consumePluginChunk({ ...chunk }, false);
    expect(() => stream.consumePluginChunk({ ...late }, false)).toThrow(
      expect.objectContaining({ status: 502, code: "unexpected_trailing_event" }),
    );
  },
);

test("plugin output usage reported before later output is discarded, and final usage after it is kept", () => {
  const stale = open("chat", { pluginUsage: true });
  stale.consumePluginChunk(content("ab"), false);
  stale.reportPluginUsage({ input_tokens: "5", output_tokens: "2" }, false);
  stale.consumePluginChunk(content("cd"), false);
  stale.consumePluginChunk(finish, false);
  stale.reportPluginUsage(undefined, true);
  expect(stale.billingEvidence()).toEqual({
    usage: { input_tokens: "5" },
    finalOutputUsage: false,
    outputTokenFloor: "2",
  });

  const final = open("chat", { pluginUsage: true });
  final.consumePluginChunk(content("ab"), false);
  final.consumePluginChunk(finish, false);
  final.reportPluginUsage({ input_tokens: "5", output_tokens: "2" }, true);
  expect(final.billingEvidence()).toEqual({
    usage: { input_tokens: "5", output_tokens: "2" },
    finalOutputUsage: true,
    outputTokenFloor: "2",
  });
});

test.each(["audio", "image"] as const)(
  "property: new %s content invalidates only prior media counts that no longer cover the stream",
  (kind) => {
    const dimension = `${kind}_output_tokens` as const;
    const retainedDimension = kind === "audio" ? "image_output_tokens" : "audio_output_tokens";
    const chunk = (data: string, done: boolean) => ({
      candidates: [
        {
          content: {
            parts: [
              { inlineData: { mimeType: `${kind}/${kind === "audio" ? "wav" : "png"}`, data } },
            ],
          },
          ...(done && { finishReason: "STOP" }),
        },
      ],
    });
    for (const [sameFrame, refreshed] of [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ] as const) {
      const stream = open("gemini", { pluginUsage: true });
      stream.consumePluginChunk(chunk("YQ==", false), false);
      stream.reportPluginUsage(
        { input_tokens: "7", output_tokens: "2", [dimension]: "2", [retainedDimension]: "3" },
        false,
      );
      stream.consumePluginChunk(chunk("Yg==", sameFrame), false);
      if (!sameFrame) stream.consumePluginChunk({ candidates: [{ finishReason: "STOP" }] }, false);
      stream.reportPluginUsage(
        { output_tokens: "6", ...(refreshed && { [dimension]: "5" }) },
        true,
      );
      stream.assertComplete();
      expect(stream.billingEvidence().usage).toEqual({
        input_tokens: "7",
        output_tokens: "6",
        [retainedDimension]: "3",
        ...(refreshed && { [dimension]: "5" }),
      });
    }
  },
);

test("plugin usage rejects regressing cumulative output and a final zero output after streamed text", () => {
  const regressing = open("chat", { pluginUsage: true });
  regressing.reportPluginUsage({ output_tokens: "3" }, false);
  expect(() => regressing.reportPluginUsage({ output_tokens: "2" }, false)).toThrow(
    expect.objectContaining({ status: 502, code: "usage_alias_conflict" }),
  );

  const zero = open("chat", { pluginUsage: true });
  zero.consumePluginChunk(content("ab"), false);
  zero.consumePluginChunk(finish, false);
  zero.reportPluginUsage({ input_tokens: "5", output_tokens: "0" }, true);
  expect(() => zero.billingEvidence()).toThrow(
    expect.objectContaining({ status: 502, code: "usage_alias_conflict" }),
  );
});

test("frame usage inside plugin chunks is not billed; only the plugin report is", () => {
  const stream = open("chat", { pluginUsage: true });
  stream.consumePluginChunk(content("ab"), false);
  stream.consumePluginChunk(
    { choices: [], usage: { prompt_tokens: 99, completion_tokens: 99 } },
    false,
  );
  stream.consumePluginChunk(finish, false);
  stream.reportPluginUsage({ input_tokens: "5", output_tokens: "2" }, true);
  expect(stream.billingEvidence().usage).toEqual({ input_tokens: "5", output_tokens: "2" });
});

test("a Chat frame carries routing content only when a choice adds text or a tool call", () => {
  const cases: [Record<string, unknown>, boolean][] = [
    [content("hi"), true],
    [{ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_1" }] } }] }, true],
    [{ choices: [{ index: 0, delta: { role: "assistant" } }] }, false],
    [{ choices: [], usage: { prompt_tokens: 1, completion_tokens: 0 } }, false],
  ];
  for (const [body, expected] of cases)
    expect(
      open("chat").consume(frame(body), true).hasSourceContent === true,
      JSON.stringify(body),
    ).toBe(expected);
});

test("symptom: upstream SSE comments and data-less events were forwarded verbatim in same-protocol mode", () => {
  const stream = open("chat");
  const comment: SSEEvent = { event: "message", data: "", id: "", wire: ": secret\n\n" };
  const named: SSEEvent = {
    event: "secret",
    data: "",
    id: "secret",
    wire: "event: secret\nid: secret\n\n",
  };
  expect(stream.consume(comment, false).chunks).toEqual([]);
  expect(stream.consume(named, false).chunks).toEqual([]);
  expect(text(stream.consume(frame(content("fine")), false).chunks)).toContain('"content":"fine"');
});

test.each(["chat", "messages", "responses", "gemini"] as const)(
  "property: a named empty %s stream error was discarded with benign empty events",
  (protocol) => {
    for (const dataLine of ["", "data:\n"]) {
      const stream = open(protocol);
      const events = new SSEParser().feed(
        Buffer.from(`event: ping\n\nevent: error\n${dataLine}\n`),
        true,
      );
      expect(events.map(({ event }) => event)).toEqual(["ping", "error"]);
      const [ping, error] = events;
      expect(stream.consume(ping!, false).chunks).toEqual([]);
      expect(() => stream.consume(error!, false)).toThrow(
        expect.objectContaining({ status: 502, code: "provider_stream_error" }),
      );
      expect(stream.failed).toBe(true);
    }
  },
);

test("property: Chat cache tails without an initial hit count must admit a cumulative partition", () => {
  const snapshots = [];
  for (let prompt = 0; prompt <= 5; prompt++) {
    for (let write = 0; write <= prompt; write++) {
      const witnesses = [];
      for (let hit = 0; hit <= prompt; hit++)
        for (let input = 0; input <= prompt; input++)
          if (hit + input + write === prompt) witnesses.push({ hit, input });
      snapshots.push({ prompt, write, witnesses });
    }
  }
  for (const first of snapshots) {
    for (const last of snapshots) {
      for (const hit of [undefined, ...last.witnesses.map((part) => part.hit)]) {
        const possible =
          first.write <= last.write &&
          first.witnesses.some((a) =>
            last.witnesses.some(
              (b) => (hit === undefined || b.hit === hit) && a.hit <= b.hit && a.input <= b.input,
            ),
          );
        const stream = open("chat");
        const report = ({ prompt, write }: typeof first, cached_tokens?: number) =>
          stream.consume(
            sse(
              JSON.stringify({
                choices: [],
                usage: {
                  prompt_tokens: prompt,
                  completion_tokens: 2,
                  total_tokens: prompt + 2,
                  prompt_tokens_details: { cache_write_tokens: write, cached_tokens },
                },
              }),
            ),
            false,
          );
        stream.consume(
          sse(
            JSON.stringify({
              choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }],
            }),
          ),
          true,
        );
        report(first);
        const observe = () => {
          report(last, hit);
          stream.consume(sse("[DONE]"), false);
          stream.assertComplete();
          return stream.billingEvidence().usage;
        };
        const label = JSON.stringify({ first, last, hit });
        if (!possible)
          expect(observe, label).toThrow(expect.objectContaining({ code: "usage_alias_conflict" }));
        else
          expect(observe(), label).toMatchObject({
            input_tokens: String(last.witnesses.find((value) => value.hit === (hit ?? 0))!.input),
            output_tokens: "2",
            cache_write_tokens: String(last.write),
            ...(hit === undefined ? {} : { cached_input_tokens: String(hit) }),
          });
      }
    }
  }
});

test.each([
  { key: "speed", normal: "standard", premium: "fast" },
  { key: "inference_geo", normal: "global", premium: "us" },
])(
  "property: Messages $key quote compatibility is preserved under reordering, splitting and replay",
  ({ key, normal, premium }) => {
    const values = [undefined, "not_available", normal, premium.toUpperCase()];
    const event = (inner?: string, outer?: string) => ({
      message: { usage: { [key]: inner } },
      usage: { [key]: outer },
    });
    for (const a of values)
      for (const b of values)
        for (const c of values) {
          const samples = [a, b, c].filter((value) => value && value !== "not_available");
          for (const expected of [normal, premium]) {
            const conflict = samples.some((value) => value?.toLowerCase() !== expected);
            for (const events of [
              [event(a, b), event(c)],
              [event(c), event(b), event(a), event(b, c)],
              [event(undefined, a), event(undefined, b), event(undefined, c)],
            ]) {
              let observed: Record<string, string> | undefined;
              for (const frame of events)
                observed = observedMessagePricingAttributes(frame, observed);
              const authorized = expected === normal ? undefined : { [key]: expected };
              expect(
                hasMessagePricingMismatch(observed, authorized),
                JSON.stringify({ events, expected }),
              ).toBe(conflict);
            }
          }
        }
  },
);
