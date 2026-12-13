import { expect, test } from "bun:test";
import {
  chat,
  chatStream,
  chatUsage,
  citation,
  completion,
  completionStream,
  gemini,
  geminiFields,
  jsonFrames,
  messageEnd,
  options,
  passthrough,
  sourceFrames,
  start,
  textBlock,
  usage,
} from "./conversation-moderation-fixture.ts";
import { invokeInference, jsonBody } from "./proxy-response-harness.ts";

type Options = NonNullable<Parameters<typeof invokeInference>[1]>;

const encoder = new TextEncoder();
const hooks = ["on_stream_chunk", "on_stream_end"] as const;
const redact = (text: string) => text.replaceAll("secret", "[hidden]");
const approve = (text: string) => text;
const completions = { operation: "completions", fields: { prompt: "Hi" } } as const;
const rawStreams = [
  { name: "Completions", request: completions, body: completionStream(completion("fine")) },
  {
    name: "passthrough Chat",
    request: { operation: "chat", upstreamConfig: passthrough },
    body: chatStream({ content: "fine" }),
  },
] satisfies { name: string; request: Options; body: string }[];

function review(body: string, request: Options) {
  return invokeInference(body, { ...options, transformStreamContent: approve, ...request });
}

const twoChoices = (index: number) => ({
  ...chat({ content: "fine" }),
  choices: [
    { index: 0, delta: { content: "fine" }, finish_reason: null },
    { index, delta: { content: "a secret" }, finish_reason: null },
  ],
});
const twoCandidates = gemini([{ text: "fine" }], "STOP");
twoCandidates.candidates.push(gemini([{ text: "a secret" }], "STOP").candidates[0]!);

const extraCandidates: { name: string; request: Options; body: string }[] = [
  {
    name: "Chat",
    request: { operation: "chat" },
    body: sourceFrames([twoChoices(0), { ...chat({}, "stop"), usage: chatUsage }], true),
  },
  {
    name: "passthrough Chat",
    request: { operation: "chat", upstreamConfig: passthrough },
    body: sourceFrames([twoChoices(1), { ...chat({}, "stop"), usage: chatUsage }], true),
  },
  {
    name: "Gemini",
    request: { operation: "gemini", fields: geminiFields },
    body: sourceFrames([twoCandidates]),
  },
  {
    name: "Completions",
    request: completions,
    body: completionStream(completion("fine"), completion("a secret", { index: 1 })),
  },
];

test.each(extraCandidates.flatMap((item) => hooks.map((hook) => ({ ...item, hook }))))(
  "symptom: a second $name candidate reaches the client without review ($hook)",
  async ({ request, body, hook }) => {
    const result = await review(body, { ...request, outputPolicy: hook });
    expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
    expect(result.wire).toContain("invalid_upstream");
    expect(result.wire).not.toContain("secret");
  },
);

test.each(hooks)(
  "symptom: Chat token probabilities in an event without text reach the client (%s)",
  async (outputPolicy) => {
    const scored = chat({});
    Object.assign(scored.choices[0]!, {
      logprobs: { content: [{ token: "secret", logprob: -1 }] },
    });
    const result = await review(
      sourceFrames(
        [chat({ content: "fine" }), scored, { ...chat({}, "stop"), usage: chatUsage }],
        true,
      ),
      { outputPolicy },
    );
    expect(result.finalized, result.wire).toEqual(["SETTLED"]);
    expect(result.wire).toContain("fine");
    expect(result.wire).not.toContain("secret");
  },
);

const aggregate = { message: { role: "assistant", content: "fine secret" } };
const lastChat = (delta: Record<string, unknown>) => {
  const frame = chat(delta, "stop");
  return { ...frame, usage: chatUsage, choices: [{ ...frame.choices[0], ...aggregate }] };
};
const { delta: _delta, ...choiceWithoutDelta } = lastChat({}).choices[0]!;
const aggregates: { name: string; request: Options; last: Record<string, unknown> }[] = [
  { name: "Chat event without a delta", request: {}, last: { choices: [choiceWithoutDelta] } },
  { name: "Chat event with an empty delta", request: {}, last: lastChat({}) },
  { name: "Chat event with text", request: {}, last: lastChat({ content: " end" }) },
  {
    name: "passthrough Chat event",
    request: { upstreamConfig: passthrough },
    last: lastChat({ content: "" }),
  },
  {
    name: "Completions event",
    request: completions,
    last: completion("", { finish_reason: "stop", ...aggregate }),
  },
];

test.each(aggregates.flatMap((item) => hooks.map((hook) => ({ ...item, hook }))))(
  "symptom: the full message in a final $name bypasses stream review ($hook)",
  async ({ request, last, hook }) => {
    const first =
      request.operation === "completions" ? completion("fine") : chat({ content: "fine" });
    const result = await review(
      sourceFrames([first, { ...lastChat({}), ...last, usage: chatUsage }], true),
      { ...request, outputPolicy: hook, transformStreamContent: redact },
    );
    expect(result.finalized, result.wire).toEqual(["SETTLED"]);
    expect(result.settledUsages).toEqual([usage]);
    expect(result.wire).toContain("fine");
    expect(result.wire).not.toContain("secret");
    expect(
      jsonFrames(result.wire).filter(({ choices }) => choices[0]?.finish_reason === "stop"),
    ).toHaveLength(1);
  },
);

test.each(hooks)(
  "symptom: Gemini source text in an event without text reaches the client (%s)",
  async (outputPolicy) => {
    const grounded = gemini([], "STOP");
    Object.assign(grounded.candidates[0]!, {
      avgLogprobs: -1,
      logprobsResult: { chosenCandidates: [{ token: "secret", logProbability: -1 }] },
      groundingMetadata: {
        webSearchQueries: ["query"],
        groundingSupports: [{ segment: { endIndex: 4, text: "secret" } }],
      },
    });
    const result = await review(sourceFrames([gemini([{ text: "fine" }]), grounded]), {
      operation: "gemini",
      fields: geminiFields,
      outputPolicy,
    });
    expect(result.finalized, result.wire).toEqual(["SETTLED"]);
    expect(result.wire).toContain("fine");
    expect(result.wire).not.toContain("secret");
    expect(jsonFrames(result.wire).at(-1).candidates[0].groundingMetadata).toEqual({
      webSearchQueries: ["query"],
      groundingSupports: [{ segment: { endIndex: 4 } }],
    });
  },
);

const sounds = ["sound-one", "sound-two", "sound-three"];

function audioStream(transcript: string, content: Record<string, unknown> = {}) {
  return chatStream(
    { audio: { id: "audio_1", transcript: "Hello " } },
    { audio: { data: sounds[0] } },
    { ...content, audio: { transcript, data: sounds[1] } },
    { audio: { data: sounds[2], expires_at: 99 } },
  );
}

function readAudio(wire: string) {
  const choices = jsonFrames(wire).flatMap((frame) => frame.choices);
  const audio = choices.map((choice) => choice.delta.audio ?? {});
  return {
    data: audio.flatMap((part) => (part.data ? [part.data] : [])),
    transcript: audio.map((part) => part.transcript ?? "").join(""),
    ids: audio.flatMap((part) => (part.id ? [part.id] : [])),
    expiries: audio.flatMap((part) => (part.expires_at ? [part.expires_at] : [])),
    lastSound: audio.findLastIndex((part) => part.data),
    finish: choices.findIndex((choice) => choice.finish_reason === "stop"),
  };
}

test.each(hooks)(
  "property: approved Chat audio keeps its data, order and fields before the finish event (%s)",
  async (outputPolicy) => {
    const result = await review(audioStream("world"), { outputPolicy });
    expect(result.finalized, result.wire).toEqual(["SETTLED"]);
    const audio = readAudio(result.wire);
    expect(audio.data).toEqual(sounds);
    expect(audio.transcript).toBe("Hello world");
    expect(audio.ids).toEqual(["audio_1"]);
    expect(audio.expiries).toEqual([99]);
    expect(audio.finish).toBeGreaterThan(audio.lastSound);
  },
);

test.each(
  hooks.flatMap((hook) => [
    { hook, part: "the transcript", transcript: "secret", content: {} },
    { hook, part: "text beside it", transcript: "world", content: { content: "secret" } },
  ]),
)(
  "property: Chat audio is withheld when review changes $part ($hook)",
  async ({ hook, transcript, content }) => {
    const result = await review(audioStream(transcript, content), {
      outputPolicy: hook,
      transformStreamContent: redact,
    });
    expect(result.finalized, result.wire).toEqual(["SETTLED"]);
    expect(result.wire).toContain("[hidden]");
    expect(readAudio(result.wire).data).toEqual([]);
  },
);

test.each(hooks)(
  "property: hundreds of citations keep their order without splitting the reviewed text (%s)",
  async (outputPolicy) => {
    const quotes = Array.from({ length: 200 }, (_, index) => `quote ${index}`);
    const text = (value: string) => ({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: value },
    });
    const result = await review(
      sourceFrames([
        start,
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "", citations: [citation("first").delta.citation] },
        },
        text("a sec"),
        ...quotes.flatMap((quote, index) => [
          citation(quote),
          ...(index === 99 ? [text("ret")] : []),
        ]),
        { type: "content_block_stop", index: 0 },
        ...messageEnd,
      ]),
      { operation: "messages", outputPolicy, transformStreamContent: redact },
    );
    expect(result.finalized, result.wire).toEqual(["SETTLED"]);
    const frames = jsonFrames(result.wire);
    expect(
      frames.flatMap(({ delta }) => (delta?.type === "text_delta" ? [delta.text] : [])).join(""),
    ).toBe("a [hidden]");
    expect(
      frames.flatMap(({ delta }) => (delta?.type === "citations_delta" ? [delta.citation] : [])),
    ).toEqual(quotes.map((quote) => citation(quote).delta.citation));
    expect(frames.find(({ type }) => type === "content_block_start").content_block).toEqual({
      type: "text",
      text: "",
      citations: [citation("first").delta.citation],
    });
    const blockEnd = frames.findIndex(({ type }) => type === "content_block_stop");
    expect(frames.findLastIndex(({ type }) => type === "content_block_delta")).toBeLessThan(
      blockEnd,
    );
  },
);

test.each(rawStreams.flatMap((item) => hooks.map((hook) => ({ ...item, hook }))))(
  "symptom: SSE comments and events without data pass a reviewed $name stream ($hook)",
  async ({ request, body, hook }) => {
    const noise = ": secret\n\nevent: secret\nid: secret\n\n";
    const result = await review(noise + `: secret\n${body}`, {
      ...request,
      ...(request.operation === "chat"
        ? { fields: { stream_options: { include_usage: true } } }
        : {}),
      outputPolicy: hook,
    });
    expect(result.finalized, result.wire).toEqual(["SETTLED"]);
    expect(result.wire).not.toContain("secret");
    expect(result.wire).toContain("fine");
    expect(result.wire.endsWith("data: [DONE]\n\n")).toBe(true);
    const finish = jsonFrames(result.wire).at(-1);
    expect(finish.choices[0].finish_reason).toBe("stop");
    expect(finish.usage).toEqual(chatUsage);
  },
);

test.each(hooks)(
  "symptom: SSE comments and events without data pass a reviewed declarative Chat stream (%s)",
  async (hook) => {
    const noise = ": secret\n\nevent: secret\nid: secret\n\n";
    const result = await review(noise + `: secret\n${chatStream({ content: "fine" })}`, {
      operation: "chat",
      outputPolicy: hook,
    });
    expect(result.finalized, result.wire).toEqual(["SETTLED"]);
    expect(result.wire).not.toContain("secret");
    expect(result.wire).toContain("fine");
  },
);

test.each(rawStreams)(
  "property: a $name stream without text delivers the reviewer notice before it finishes",
  async ({ request }) => {
    const body = request.operation === "chat" ? chatStream() : completionStream(completion(""));
    const result = await review(body, {
      ...request,
      outputPolicy: "on_stream_end",
      transformStreamContent: (text) => `${text}notice`,
    });
    expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
    expect(result.deliveryReviews).toMatchObject([{ reason: "NO_OUTPUT" }]);
    const choices = jsonFrames(result.wire).flatMap((frame) => frame.choices);
    const texts = choices.map((choice) => choice.text ?? choice.delta?.content ?? "");
    expect(texts.join("")).toBe("notice");
    expect(choices.findIndex((choice) => choice.finish_reason === "stop")).toBeGreaterThan(
      texts.indexOf("notice"),
    );
  },
);

test.each(rawStreams)(
  "property: a blocked $name stream charges reported usage after it finishes",
  async ({ request, body }) => {
    const result = await review(body, {
      ...request,
      outputPolicy: "on_stream_end",
      transformStreamContent: () => null,
    });
    expect(result.finalized, result.wire).toEqual(["SETTLED"]);
    expect(result.settledUsages).toEqual([usage]);
    expect(result.settledInputs[0]).toMatchObject({
      moderation_blocked: true,
      charge_policy: "CHARGE_CUSTOMER",
    });
    expect(result.wire).not.toContain("fine");
  },
);

const longText = "字".repeat(8) + "secret";
const provisionalMessages = sourceFrames([
  { ...start, message: { ...start.message, usage: { input_tokens: 11, output_tokens: 3 } } },
  ...textBlock(0, longText),
  ...textBlock(1, "never read"),
  ...messageEnd,
]);

test.each([
  {
    name: "Completions",
    request: completions,
    body: completionStream(completion(longText), completion("never read")),
  },
  {
    name: "passthrough Chat",
    request: { operation: "chat", upstreamConfig: passthrough } satisfies Options,
    body: chatStream({ content: longText }, { content: "never read" }),
  },
  {
    name: "translated Chat",
    request: { operation: "chat" } satisfies Options,
    body: chatStream({ content: longText }, { content: "never read" }),
  },
  {
    name: "passthrough Messages",
    request: {
      operation: "messages",
      upstreamConfig: {
        ...passthrough,
        usage_dialect: "anthropic",
        usage_aliases: [
          { target: "input_tokens", source_path: "message.usage.input_tokens" },
          { target: "output_tokens", source_path: "message.usage.output_tokens" },
        ],
        media_stream_terminal: { event: "message_stop" },
      },
    } satisfies Options,
    body: provisionalMessages,
  },
  {
    name: "translated Messages",
    request: { operation: "messages" } satisfies Options,
    body: provisionalMessages,
  },
])(
  "property: a $name stream blocked before it reports usage charges the text it received",
  async ({ request, body }) => {
    const result = await review(body, {
      ...request,
      outputPolicy: "on_stream_chunk",
      transformStreamContent: (text) => (text.includes("secret") ? null : text),
    });
    expect(result.finalized, result.wire).toEqual(["SETTLED"]);
    expect(result.settledInputs[0]?.moderation_blocked).toBe(true);
    expect(result.settledUsages[0]?.output_tokens).toBe("10");
    expect(result.wire).not.toContain("never read");
  },
);

test.each(rawStreams.flatMap((item) => hooks.map((hook) => ({ ...item, hook }))))(
  "property: a $name stream holds unapproved text when settlement fails ($hook)",
  async ({ request, body, hook }) => {
    for (const allowText of [true, false]) {
      let reviewed = "";
      const result = await review(body, {
        ...request,
        outputPolicy: hook,
        failSettlement: true,
        transformStreamContent(text) {
          reviewed += text;
          return allowText ? text : null;
        },
      });
      expect(reviewed).toContain("fine");
      expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
      expect(result.settledInputs).toEqual([]);
      expect(result.wire).not.toContain('"stop"');
      expect(result.wire).not.toContain("[DONE]");
      if (hook === "on_stream_end" || !allowText) expect(result.wire).not.toContain("fine");
    }
  },
);

test.each(rawStreams)(
  "property: a client that leaves a reviewed $name stream ends its hold and cancels the upstream",
  async ({ request, body }) => {
    const streamChunks = body.split(/(?<=\n\n)/).map((frame) => encoder.encode(frame));
    const result = await review("", {
      ...request,
      outputPolicy: "on_stream_end",
      streamChunks,
      cancelAfterChunks: 1,
    });
    expect(result.drained).toBe(true);
    expect(result.upstreamCancelled).toBe(true);
    expect(result.finalized).toEqual(["UNKNOWN"]);
  },
);

test.each(["text/event-stream", "text/event-stream; charset=utf-8"])(
  "property: unary Completions detects an event stream labeled %s",
  async (mime) => {
    const request = { ...completions, stream: false, outputPolicy: "on_response" } as const;
    const result = await review(completionStream(completion("a secret")), {
      ...request,
      responseContentType: mime,
    });
    expect(result.status, result.wire).toBe(502);
    expect(result.wire).toContain("invalid_upstream");
    expect(result.wire).not.toContain("secret");
    expect(result.finalized).toEqual(["UNKNOWN"]);
  },
);

const capacitySurfaces: { name: string; request: Options; body: string }[] = [
  ...rawStreams,
  { name: "Chat", request: { operation: "chat" }, body: chatStream({ content: "fine" }) },
  {
    name: "Messages",
    request: { operation: "messages" },
    body: sourceFrames([start, ...textBlock(0, "fine"), ...messageEnd]),
  },
  {
    name: "Gemini",
    request: { operation: "gemini", fields: geminiFields },
    body: sourceFrames([gemini([{ text: "fine" }], "STOP")]),
  },
  { name: "unary Chat", request: { operation: "chat", stream: false }, body: jsonBody },
];

test.each(
  capacitySurfaces.flatMap((surface) => {
    const outputHooks = surface.request.stream === false ? (["on_response"] as const) : hooks;
    return outputHooks.map((hook) => ({ ...surface, hook }));
  }),
)(
  "symptom: $name reaches the upstream without capacity for $hook",
  async ({ request: route, body, hook }) => {
    const request = { ...route, outputPolicy: hook };
    const rejected = await review(body, { ...request, outputCapacity: false });
    expect(rejected.status, rejected.wire).toBe(503);
    expect(rejected.dispatches).toBe(0);
    expect(rejected.settledUsages).toEqual([]);
    const admitted = await review(body, request);
    expect(admitted.finalized, admitted.wire).toEqual(["SETTLED"]);
    expect(admitted.status).toBe(200);
    expect(admitted.dispatches).toBe(1);
  },
);

function seededRandom(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % limit;
  };
}

const surfaces: {
  name: string;
  request: Options;
  encode: (parts: string[]) => string;
  needsTerminalUsageWhenBlocked?: boolean;
  decode: (wire: string) => string;
}[] = [
  {
    name: "Completions text",
    request: completions,
    encode: (parts) => completionStream(...parts.map((part) => completion(part))),
    decode: (wire) =>
      jsonFrames(wire)
        .flatMap(({ choices }) => choices.map((choice: { text: string }) => choice.text))
        .join(""),
  },
  {
    name: "Chat audio transcripts",
    request: { operation: "chat" },
    needsTerminalUsageWhenBlocked: true,
    encode: (parts) =>
      chatStream(
        ...parts.map((transcript, index) => ({ audio: { transcript, data: `sound-${index}` } })),
      ),
    decode: (wire) => readAudio(wire).transcript,
  },
  {
    name: "passthrough Chat text",
    request: { operation: "chat", upstreamConfig: passthrough },
    encode: (parts) => chatStream(...parts.map((content) => ({ content }))),
    decode: (wire) =>
      jsonFrames(wire)
        .map(({ choices }) => choices[0].delta.content ?? "")
        .join(""),
  },
  {
    name: "Messages text between citations",
    request: { operation: "messages" },
    encode: (parts) =>
      sourceFrames([
        start,
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        ...parts.flatMap((text) => [
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
          citation("quoted"),
        ]),
        { type: "content_block_stop", index: 0 },
        ...messageEnd,
      ]),
    decode: (wire) =>
      jsonFrames(wire)
        .map(({ delta }) => (delta?.type === "text_delta" ? delta.text : ""))
        .join(""),
  },
];

const decisions = [
  { outcome: "approved", decide: approve },
  {
    outcome: "blocked",
    decide: (text: string) => (/secret|quoted/.test(text) ? null : text),
  },
];

test.each(
  surfaces.flatMap((item) =>
    hooks.flatMap((hook) => decisions.map((decision) => ({ ...item, ...decision, hook }))),
  ),
)(
  "property: $outcome $name records each settled review and holds incomplete usage ($hook)",
  async ({ request, encode, decide, outcome, hook, needsTerminalUsageWhenBlocked }) => {
    let reviews = 0;
    const result = await review(encode(["plain ", "secret"]), {
      ...request,
      outputPolicy: hook,
      transformStreamContent: (text) => {
        reviews++;
        return decide(text);
      },
    });
    expect(reviews).toBeGreaterThan(0);
    if (needsTerminalUsageWhenBlocked && hook === "on_stream_chunk" && outcome === "blocked") {
      expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
      expect(result.wire).toContain("content_blocked");
      expect(result.settledInputs).toEqual([]);
      return;
    }
    expect(result.finalized, result.wire).toEqual(["SETTLED"]);
    const [settled] = result.settledInputs;
    expect(settled?.moderation_blocked).toBe(outcome === "blocked");
    const recorded = settled?.plugin_audit?.filter((entry) => entry.hook === hook) ?? [];
    expect(recorded.reduce((total, entry) => total + (entry.executions ?? 1), 0)).toBe(reviews);
  },
);

test.each([
  { megabytes: 7, finalized: "SETTLED" },
  { megabytes: 9, finalized: "UNKNOWN" },
])(
  "property: withheld Chat audio counts toward the review buffer limit ($megabytes MiB)",
  async ({ megabytes, finalized }) => {
    const data = "A".repeat(512 * 1024);
    const result = await review(
      chatStream(
        { audio: { transcript: "a secret" } },
        ...Array.from({ length: megabytes * 2 }, () => ({ audio: { data } })),
      ),
      { outputPolicy: "on_stream_chunk", transformStreamContent: redact },
    );
    expect(result.finalized, result.wire.slice(-300)).toEqual([finalized]);
    expect(result.wire).not.toContain("AAAA");
  },
);

test.each(surfaces.flatMap((item) => hooks.map((hook) => ({ ...item, hook }))))(
  "property: chunk boundaries never change the reviewed $name ($hook)",
  async ({ request, encode, decode, hook }) => {
    const random = seededRandom(20261130);
    let split = 0;
    for (let round = 0; round < 25; round++) {
      const words = Array.from(
        { length: 4 + random(12) },
        () => ["plain ", "secret", "字😀", "word. "][random(4)]!,
      );
      const source = [...words, "secret"].join("");
      const parts: string[] = [];
      for (let offset = 0; offset < source.length;) {
        let end = Math.min(source.length, offset + 1 + random(9));
        if (/[\uD800-\uDBFF]/.test(source[end - 1]!)) end++;
        parts.push(source.slice(offset, end));
        offset = end;
      }
      if (
        parts.filter((part) => part.includes("secret")).length <
        source.split("secret").length - 1
      )
        split++;
      const result = await review(encode(parts), {
        ...request,
        outputPolicy: hook,
        transformStreamContent: redact,
      });
      const label = `seed 20261130 round ${round}: ${JSON.stringify(parts)}`;
      expect(result.finalized, `${label}\n${result.wire}`).toEqual(["SETTLED"]);
      expect(result.settledUsages, label).toEqual([usage]);
      expect(decode(result.wire), label).toBe(source.split("secret").join("[hidden]"));
      expect(result.wire, label).not.toContain("sound-");
    }
    expect(split).toBeGreaterThan(0);
  },
);

test.each(
  [
    ...rawStreams,
    {
      name: "Chat",
      request: { operation: "chat" } as const,
      body: chatStream({ content: "fine" }),
    },
    {
      name: "Gemini",
      request: { operation: "gemini", fields: geminiFields } as const,
      body: sourceFrames([gemini([{ text: "fine" }], "STOP")]),
    },
    {
      name: "Messages",
      request: { operation: "messages" } as const,
      body: sourceFrames([start, ...textBlock(0, "fine"), ...messageEnd]),
    },
  ].flatMap((item) => hooks.map((hook) => ({ ...item, hook }))),
)(
  "symptom: removing all $name text in $hook still charges the customer",
  async ({ body, hook, request }) => {
    for (const replacement of ["kept", ""]) {
      const result = await review(body, {
        ...request,
        outputPolicy: hook,
        transformStreamContent: (text) => text.replaceAll("fine", replacement),
      });
      expect(result.wire).not.toContain("fine");
      if (replacement) {
        expect(result.wire).toContain(replacement);
        expect(result.settledUsages, result.wire).toEqual([usage]);
      } else {
        expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
        expect(result.settledInputs).toEqual([]);
        expect(result.deliveryReviews).toMatchObject([
          { reason: "NO_OUTPUT", measured: { usage } },
        ]);
      }
    }
  },
);
