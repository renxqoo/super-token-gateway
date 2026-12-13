import { expect, test } from "bun:test";
import { SSEParser } from "@gateway/ai";
import { invokeInference } from "./proxy-response-harness.ts";

const encoder = new TextEncoder();

function event(name: string, body: object): string {
  return `event: ${name}\ndata: ${JSON.stringify(body)}\n\n`;
}

function completed(output: unknown[] = [], outputText = ""): string {
  return event("response.completed", {
    type: "response.completed",
    response: {
      id: "resp_fixture",
      object: "response",
      status: "completed",
      output,
      output_text: outputText,
      usage: { input_tokens: 3, output_tokens: 7 },
    },
  });
}

const stream = { operation: "responses", fields: { input: "Hi" }, stream: true } as const;

test.each([false, true])(
  "property: Responses stream failure from either SSE name or JSON type prevents success (buffered=%s)",
  async (fast) => {
    const providerError = {
      id: "resp_fixture",
      status: "failed",
      error: { message: "private provider diagnostics" },
    };
    const signals = [
      ["SSE with empty data", "event: response.failed\ndata:\n\n"],
      ["SSE only", event("response.failed", { response: providerError })],
      [
        "JSON only",
        `data: ${JSON.stringify({ type: "response.failed", response: providerError })}\n\n`,
      ],
      ["matching", event("response.failed", { type: "response.failed", response: providerError })],
      [
        "contradiction",
        event("response.failed", { type: "response.completed", response: providerError }),
      ],
    ] as const;
    const visible = event("response.output_text.delta", {
      type: "response.output_text.delta",
      output_index: 0,
      item_id: "msg_prefix",
      content_index: 0,
      delta: "ordinary text",
    });
    const terminal = completed([
      {
        id: "msg_prefix",
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "ordinary text" }],
      },
    ]);
    for (const [name, failure] of signals) {
      for (const prefix of ["", visible]) {
        const result = await invokeInference(prefix + failure + (prefix ? terminal : completed()), {
          ...stream,
          fast,
          configOverrides: { streamEstimatedSettlement: false },
        });
        expect(result.status, name).toBe(200);
        expect(result.wire, name).toContain("upstream_error");
        expect(result.wire, name).not.toContain("response.completed");
        expect(result.wire, name).not.toContain("private provider diagnostics");
        expect(result.finalized, name).toEqual(["UNKNOWN"]);
        expect(result.settledUsages, name).toEqual([]);
      }
    }
    const healthy = await invokeInference(visible + terminal, { ...stream, fast });
    expect(healthy.wire).toContain("response.completed");
    expect(healthy.finalized).toEqual(["SETTLED"]);
    expect(healthy.settledUsages).toEqual([{ input_tokens: "3", output_tokens: "7" }]);
  },
);

test.each([false, true])(
  "property: Responses moderation preserves interleaved text and refusal lanes, terminal parts and aggregate order (split=%s)",
  async (split) => {
    const delta = (kind: string, output_index: number, content_index: number, text: string) =>
      event(kind, { output_index, content_index, item_id: `lane_${output_index}`, delta: text });
    const text = (text: string) => ({ type: "output_text", text, annotations: [] });
    const refusal = (refusal: string) => ({ type: "refusal", refusal });
    const item = (index: number, content: object[]) => ({
      id: `lane_${index}`,
      type: "message",
      role: "assistant",
      content,
    });
    const output = [
      item(0, [text("raw-A")]),
      item(1, [text("raw-B"), refusal("raw-R"), text("raw-C")]),
    ];
    const body = [
      delta("response.refusal.delta", 1, 1, "raw-"),
      delta("response.output_text.delta", 1, 2, "raw-C"),
      delta("response.output_text.delta", 1, 0, "raw-B"),
      delta("response.output_text.delta", 0, 0, "raw-A"),
      delta("response.refusal.delta", 1, 1, "R"),
      event("response.refusal.done", {
        output_index: 1,
        content_index: 1,
        item_id: "lane_1",
        refusal: "raw-R",
      }),
      event("response.content_part.done", {
        output_index: 1,
        content_index: 1,
        item_id: "lane_1",
        part: refusal("raw-R"),
      }),
      event("response.output_item.done", { output_index: 1, item: output[1] }),
      completed(output, "raw-Araw-Braw-C"),
    ].join("");
    const bytes = encoder.encode(body);
    const streamChunks = split
      ? Array.from({ length: Math.ceil(bytes.length / 41) }, (_, index) =>
          bytes.subarray(index * 41, (index + 1) * 41),
        )
      : [bytes];
    const result = await invokeInference(body, {
      ...stream,
      streamChunks,
      outputPolicy: "on_stream_end",
      transformStreamContent: (text) => text.replaceAll("raw-", "approved-"),
    });
    expect(result.status).toBe(200);
    expect(result.finalized).toEqual(["SETTLED"]);
    expect(result.settledUsages).toEqual([{ input_tokens: "3", output_tokens: "7" }]);
    expect(result.wire).not.toContain("raw-");

    const records = new SSEParser()
      .feed(encoder.encode(result.wire), true)
      .map(({ event, data }) => ({ kind: event, data: JSON.parse(data) }));
    const deltas = records.filter(({ kind }) => kind.endsWith(".delta"));
    expect(deltas).toHaveLength(4);
    expect(
      deltas.map(({ kind, data }) => [
        kind,
        data.output_index,
        data.content_index,
        data.item_id,
        data.delta,
      ]),
    ).toEqual([
      ["response.refusal.delta", 1, 1, "lane_1", "approved-R"],
      ["response.output_text.delta", 1, 2, "lane_1", "approved-C"],
      ["response.output_text.delta", 1, 0, "lane_1", "approved-B"],
      ["response.output_text.delta", 0, 0, "lane_0", "approved-A"],
    ]);
    expect(records.filter(({ kind }) => kind === "response.refusal.done")).toMatchObject([
      { data: { output_index: 1, content_index: 1, item_id: "lane_1", refusal: "approved-R" } },
    ]);
    expect(records.filter(({ kind }) => kind === "response.content_part.done")).toMatchObject([
      { data: { output_index: 1, content_index: 1, part: refusal("approved-R") } },
    ]);
    const approved = [
      item(0, [text("approved-A")]),
      item(1, [text("approved-B"), refusal("approved-R"), text("approved-C")]),
    ];
    expect(records.filter(({ kind }) => kind === "response.output_item.done")).toMatchObject([
      { data: { output_index: 1, item: approved[1] } },
    ]);
    expect(records.filter(({ kind }) => kind === "response.completed")).toHaveLength(1);
    expect(records.at(-1)).toMatchObject({
      kind: "response.completed",
      data: { response: { output: approved, output_text: "approved-Aapproved-Bapproved-C" } },
    });
  },
);

function toolItem(output: number, argumentsJson: string, status: "in_progress" | "completed") {
  return {
    type: "function_call",
    id: `tool_${output}`,
    call_id: `call_${output}`,
    name: "lookup",
    arguments: argumentsJson,
    status,
  };
}

function numberedFrames(frames: readonly (readonly [string, object])[]): string {
  return frames
    .map(([kind, fields], index) =>
      event(kind, { type: kind, sequence_number: index + 30, ...fields }),
    )
    .join("");
}

function readResponses(wire: string, maxBytes?: number) {
  return new SSEParser(maxBytes)
    .feed(encoder.encode(wire), true)
    .filter(({ data }) => data !== "")
    .map(({ event, data }) => ({ kind: event, body: JSON.parse(data) }));
}

const outputPolicy = { ...stream, outputPolicy: "on_stream_end" } as const;

test.each(["buffered", "one read", "split reads"] as const)(
  "symptom: Responses moderation reorders completed tools before a later tool (%s)",
  async (transport) => {
    const first = toolItem(0, '{"q":"北京"}', "completed");
    const second = toolItem(1, '{"k":9}', "completed");
    const frames = [
      ["response.created", { response: { id: "resp_tools", output: [] } }],
      ["response.output_item.added", { output_index: 0, item: toolItem(0, "", "in_progress") }],
      ["response.output_item.added", { output_index: 1, item: toolItem(1, "", "in_progress") }],
      [
        "response.function_call_arguments.delta",
        { output_index: 0, item_id: first.id, delta: '{"q":"北' },
      ],
      [
        "response.function_call_arguments.delta",
        { output_index: 1, item_id: second.id, delta: second.arguments },
      ],
      [
        "response.function_call_arguments.delta",
        { output_index: 0, item_id: first.id, delta: '京"}' },
      ],
      [
        "response.function_call_arguments.done",
        { output_index: 0, item_id: first.id, arguments: first.arguments },
      ],
      ["response.output_item.done", { output_index: 0, item: first }],
      [
        "response.function_call_arguments.done",
        { output_index: 1, item_id: second.id, arguments: second.arguments },
      ],
      ["response.output_item.done", { output_index: 1, item: second }],
      [
        "response.completed",
        {
          response: {
            id: "resp_tools",
            status: "completed",
            output: [first, second],
            usage: { input_tokens: 7, output_tokens: 11 },
          },
        },
      ],
    ] as const;
    const wire = numberedFrames(frames);
    const bytes = encoder.encode(wire);
    const chunks =
      transport === "split reads"
        ? Array.from({ length: Math.ceil(bytes.length / 19) }, (_, index) =>
            bytes.subarray(index * 19, (index + 1) * 19),
          )
        : [bytes];
    const result = await invokeInference(wire, {
      ...outputPolicy,
      transformStreamContent: (text) => text,
      fast: transport === "buffered",
      ...(transport !== "buffered" ? { streamChunks: chunks } : {}),
    });
    expect(result.finalized).toEqual(["SETTLED"]);
    expect(result.settledUsages).toEqual([{ input_tokens: "7", output_tokens: "11" }]);
    const delivered = readResponses(result.wire);
    expect(delivered).toEqual(
      frames.map(([kind, fields], index) => ({
        kind,
        body: { type: kind, sequence_number: index + 30, ...fields },
      })),
    );
  },
);

test.each(["approve", "block"] as const)(
  "property: a text review holds later tool events behind its pending completion (%s)",
  async (decision) => {
    const textItem = {
      type: "message",
      id: "msg_fixture",
      role: "assistant",
      content: [{ type: "output_text", text: "raw fixture", annotations: [] }],
    };
    const tool = toolItem(1, '{"q":"result"}', "completed");
    const wire = numberedFrames([
      ["response.created", { response: { id: "resp_mixed", output: [] } }],
      ["response.output_item.added", { output_index: 0, item: { ...textItem, content: [] } }],
      [
        "response.output_text.delta",
        { output_index: 0, content_index: 0, item_id: textItem.id, delta: "raw " },
      ],
      [
        "response.output_text.delta",
        { output_index: 0, content_index: 0, item_id: textItem.id, delta: "fixture" },
      ],
      [
        "response.output_text.done",
        { output_index: 0, content_index: 0, item_id: textItem.id, text: "raw fixture" },
      ],
      ["response.output_item.done", { output_index: 0, item: textItem }],
      ["response.output_item.added", { output_index: 1, item: toolItem(1, "", "in_progress") }],
      [
        "response.function_call_arguments.delta",
        { output_index: 1, item_id: tool.id, delta: tool.arguments },
      ],
      ["response.output_item.done", { output_index: 1, item: tool }],
      [
        "response.completed",
        {
          response: {
            id: "resp_mixed",
            status: "completed",
            output: [textItem, tool],
            usage: { input_tokens: 7, output_tokens: 13 },
          },
        },
      ],
    ]);

    const result = await invokeInference(wire, {
      ...outputPolicy,
      transformStreamContent: (text) => (decision === "block" ? null : text.toUpperCase()),
    });
    expect(result.wire).not.toContain("raw fixture");
    const delivered = readResponses(result.wire);
    if (decision === "block") {
      expect(result.wire).toContain("fixture_block");
      expect(result.wire).not.toContain('"id":"tool_1"');
      expect(result.wire).not.toContain("response.completed");
      expect(result.settledInputs).toHaveLength(1);
      expect(result.settledInputs[0]).toMatchObject({
        moderation_blocked: true,
        usage: { input_tokens: "7", output_tokens: "13" },
      });
      return;
    }

    expect(result.settledUsages).toEqual([{ input_tokens: "7", output_tokens: "13" }]);
    expect(delivered.map(({ kind, body }) => [kind, body.output_index ?? null])).toEqual([
      ["response.created", null],
      ["response.output_item.added", 0],
      ["response.output_text.delta", 0],
      ["response.output_text.done", 0],
      ["response.output_item.done", 0],
      ["response.output_item.added", 1],
      ["response.function_call_arguments.delta", 1],
      ["response.output_item.done", 1],
      ["response.completed", null],
    ]);
    expect(delivered[2]?.body.delta).toBe("RAW FIXTURE");
    expect(delivered[3]?.body.text).toBe("RAW FIXTURE");
    expect(delivered.at(-1)?.body.response.output).toEqual([
      { ...textItem, content: [{ ...textItem.content[0], text: "RAW FIXTURE" }] },
      tool,
    ]);
    const sequences = delivered.map(({ body }) => body.sequence_number);
    expect(
      sequences.every((sequence, index) => index === 0 || sequence > sequences[index - 1]),
    ).toBe(true);
  },
);

test("property: a delayed approval gets a fresh sequence after an earlier delivered tool event", async () => {
  const textItem = {
    type: "message",
    id: "msg_numbered",
    role: "assistant",
    content: [{ type: "output_text", text: "raw", annotations: [] }],
  };
  const tool = toolItem(1, '{"n":5}', "completed");
  const wire = numberedFrames([
    ["response.created", { response: { id: "resp_numbered", output: [] } }],
    ["response.output_item.added", { output_index: 0, item: { ...textItem, content: [] } }],
    [
      "response.output_text.delta",
      { output_index: 0, content_index: 0, item_id: textItem.id, delta: "raw" },
    ],
    ["response.output_item.added", { output_index: 1, item: toolItem(1, "", "in_progress") }],
    [
      "response.output_text.done",
      { output_index: 0, content_index: 0, item_id: textItem.id, text: "raw" },
    ],
    ["response.output_item.done", { output_index: 1, item: tool }],
    [
      "response.completed",
      {
        response: {
          id: "resp_numbered",
          output: [textItem, tool],
          status: "completed",
          usage: { input_tokens: 3, output_tokens: 7 },
        },
      },
    ],
  ]);
  const result = await invokeInference(wire, {
    ...outputPolicy,
    transformStreamContent: () => "approved",
  });
  expect(result.finalized).toEqual(["SETTLED"]);
  const delivered = readResponses(result.wire);
  expect(delivered.map(({ kind, body }) => [kind, body.sequence_number])).toEqual([
    ["response.created", 30],
    ["response.output_item.added", 31],
    ["response.output_item.added", 33],
    ["response.output_text.delta", 34],
    ["response.output_text.done", 35],
    ["response.output_item.done", 36],
    ["response.completed", 37],
  ]);
  expect(delivered[3]?.body).toMatchObject({ item_id: textItem.id, delta: "approved" });
  expect(delivered[4]?.body).toMatchObject({ item_id: textItem.id, text: "approved" });
  expect(delivered[5]?.body.item).toEqual(tool);
});

test.each(["blocked", "ledger failure"] as const)(
  "symptom: tool-only Responses publishes an item completion before the final gate (%s)",
  async (failure) => {
    const tool = toolItem(0, '{"q":"pending"}', "completed");
    const wire = numberedFrames([
      ["response.created", { response: { id: "resp_tool_gate", output: [] } }],
      ["response.output_item.added", { output_index: 0, item: toolItem(0, "", "in_progress") }],
      [
        "response.function_call_arguments.delta",
        { output_index: 0, item_id: tool.id, delta: tool.arguments },
      ],
      ["response.output_item.done", { output_index: 0, item: tool }],
      [
        "response.completed",
        {
          response: {
            id: "resp_tool_gate",
            status: "completed",
            output: [tool],
            usage: { input_tokens: 7, output_tokens: 5 },
          },
        },
      ],
    ]);
    const result = await invokeInference(wire, {
      ...outputPolicy,
      transformStreamContent: () => (failure === "blocked" ? null : ""),
      failSettlement: failure === "ledger failure",
    });
    expect(result.wire).toContain(failure === "blocked" ? "fixture_block" : "ledger_commit_failed");
    const delivered = readResponses(result.wire);
    expect(delivered.some(({ kind }) => kind === "response.output_item.added")).toBe(true);
    expect(delivered.some(({ kind }) => kind === "response.output_item.done")).toBe(false);
    expect(delivered.some(({ kind }) => kind === "response.completed")).toBe(false);
    if (failure === "blocked") {
      expect(result.settledInputs).toHaveLength(1);
      expect(result.settledInputs[0]).toMatchObject({
        moderation_blocked: true,
        usage: { input_tokens: "7", output_tokens: "5" },
      });
    } else {
      expect(result.finalized).toEqual(["UNKNOWN"]);
      expect(result.settledInputs).toEqual([]);
    }
  },
);

test.each(["one tool delta", "many tool deltas", "over limit"] as const)(
  "property: large Responses tool arguments respect the ordered-suffix budget (%s)",
  async (limit) => {
    const args = JSON.stringify({ query: "x".repeat(768 * 1024) });
    const text = "approved";
    const tool = toolItem(1, args, "completed");
    const argumentDeltas = (limit === "many tool deltas" ? args.match(/.{1,256}/g)! : [args]).map(
      (delta) =>
        [
          "response.function_call_arguments.delta",
          { output_index: 1, item_id: tool.id, delta },
        ] as const,
    );
    const progress = [
      "response.in_progress",
      { response: { id: "resp_mixed_large", metadata: { fixture: "y".repeat(640 * 1024) } } },
    ] as const;
    const wire = numberedFrames([
      ["response.created", { response: { id: "resp_mixed_large", output: [] } }],
      [
        "response.output_item.added",
        { output_index: 0, item: { id: "msg_large", type: "message", content: [] } },
      ],
      [
        "response.output_text.delta",
        { output_index: 0, content_index: 0, item_id: "msg_large", delta: text },
      ],
      [
        "response.output_text.done",
        { output_index: 0, content_index: 0, item_id: "msg_large", text },
      ],
      ...(limit === "over limit" ? Array.from({ length: 5 }, () => progress) : []),
      ["response.output_item.added", { output_index: 1, item: toolItem(1, "", "in_progress") }],
      ...argumentDeltas,
      [
        "response.function_call_arguments.done",
        { output_index: 1, item_id: tool.id, arguments: args },
      ],
      ["response.output_item.done", { output_index: 1, item: tool }],
      [
        "response.completed",
        {
          response: {
            id: "resp_mixed_large",
            status: "completed",
            output: [
              { id: "msg_large", type: "message", content: [{ type: "output_text", text }] },
              tool,
            ],
            usage: { input_tokens: 7, output_tokens: 5 },
          },
        },
      ],
    ]);
    const result = await invokeInference(wire, {
      ...outputPolicy,
      transformStreamContent: (content) => content,
    });
    const delivered = readResponses(result.wire);
    if (limit === "over limit") {
      expect(result.wire.includes("Upstream ordered Responses frames exceed limit")).toBe(true);
      expect(delivered.some(({ kind }) => kind === "response.completed")).toBe(false);
      return;
    }

    expect(result.finalized).toEqual(["SETTLED"]);
    expect(delivered.filter(({ kind }) => kind === "error")).toEqual([]);
    expect(delivered.map(({ kind }) => kind)).toEqual([
      "response.created",
      "response.output_item.added",
      "response.output_text.delta",
      "response.output_text.done",
      "response.output_item.added",
      ...argumentDeltas.map(([kind]) => kind),
      "response.function_call_arguments.done",
      "response.output_item.done",
      "response.completed",
    ]);
    expect(delivered.every(({ body }, index) => body.sequence_number === index + 30)).toBe(true);
    const streamedArguments = delivered
      .filter(({ kind }) => kind === "response.function_call_arguments.delta")
      .map(({ body }) => body.delta)
      .join("");
    expect(streamedArguments === args).toBe(true);
    expect(delivered.at(-3)?.body.arguments === args).toBe(true);
    expect(delivered.at(-1)?.body.response.output[1].arguments === args).toBe(true);
  },
);

test.each(["界", "A", "𝄞"])(
  "property: deferred Responses tools preserve expanded text of different UTF-8 widths (%s)",
  async (symbol) => {
    const text = "expand";
    const expanded = symbol.repeat(360_000);
    const tool = toolItem(0, '{"q":1}', "completed");
    const message = { id: "msg_expand", type: "message", content: [] };
    const part = { output_index: 1, content_index: 0, item_id: message.id };
    const wire = numberedFrames([
      ["response.created", { response: { id: "resp_expand", output: [] } }],
      ["response.output_item.added", { output_index: 0, item: toolItem(0, "", "in_progress") }],
      ["response.output_item.done", { output_index: 0, item: tool }],
      ["response.output_item.added", { output_index: 1, item: message }],
      ["response.output_text.delta", { ...part, delta: text }],
      ["response.output_text.done", { ...part, text }],
      [
        "response.completed",
        {
          response: {
            id: "resp_expand",
            status: "completed",
            output: [tool, { ...message, content: [{ type: "output_text", text }] }],
            usage: { input_tokens: 7, output_tokens: 5 },
          },
        },
      ],
    ]);
    const result = await invokeInference(wire, {
      ...stream,
      outputPolicy: "on_stream_chunk",
      transformStreamContent: (content) => (content === text ? expanded : content),
    });
    const delivered = readResponses(result.wire, 2 * 1024 * 1024);
    expect(delivered.filter(({ kind }) => kind === "error")).toEqual([]);
    expect(result.finalized).toEqual(["SETTLED"]);
    expect(result.settledUsages).toEqual([{ input_tokens: "7", output_tokens: "5" }]);
    const deltas = delivered.filter(({ kind }) => kind === "response.output_text.delta");
    expect(deltas.map(({ body }) => body.delta).join("") === expanded).toBe(true);
    expect(
      delivered.find(({ kind }) => kind === "response.output_text.done")?.body.text === expanded,
    ).toBe(true);
    expect(delivered.at(-1)?.body.response.output[1].content[0].text === expanded).toBe(true);
    expect(delivered.every(({ body }, index) => body.sequence_number === index + 30)).toBe(true);
  },
);

const toolDeltas = [
  { kind: "response.function_call_arguments", field: "arguments" },
  { kind: "response.custom_tool_call_input", field: "input" },
  { kind: "response.code_interpreter_call_code", field: "code" },
];
const reviewHooks = ["on_stream_chunk", "on_stream_end"] as const;

test.each(toolDeltas.flatMap((tool) => reviewHooks.map((hook) => ({ ...tool, hook }))))(
  "symptom: output review empties streamed tool input of $kind ($hook)",
  async ({ kind, field, hook }) => {
    const at = { output_index: 0, item_id: "tool_0" };
    const isFunction = field === "arguments";
    const pieces = isFunction ? ['{"code":"', "界🙂", '"}'] : ['print("', "界🙂", '")'];
    const input = pieces.join("");
    const wire = numberedFrames([
      ...pieces.map((delta) => [`${kind}.delta`, { ...at, delta }] as const),
      [`${kind}.done`, { ...at, [field]: input }],
      [
        "response.completed",
        {
          response: {
            id: "resp_tools",
            status: "completed",
            output: isFunction ? [toolItem(0, input, "completed")] : [],
            usage: { input_tokens: 7, output_tokens: 11 },
          },
        },
      ],
    ]);
    const result = await invokeInference(wire, { ...stream, outputPolicy: hook });
    const delivered = readResponses(result.wire);
    const deltas = delivered.filter((frame) => frame.kind === `${kind}.delta`);
    expect(
      deltas.map((frame) => frame.body.delta),
      result.wire,
    ).toEqual(pieces);
    expect(delivered.find((frame) => frame.kind === `${kind}.done`)?.body[field]).toBe(input);
    expect(result.finalized).toEqual(["SETTLED"]);
  },
);

const reasoningEvents = [
  {
    name: "summary",
    kind: "response.reasoning_summary_text",
    part: "response.reasoning_summary_part.done",
    position: "summary_index",
    field: "summary",
    type: "summary_text",
  },
  {
    name: "content",
    kind: "response.reasoning_text",
    part: "response.content_part.done",
    position: "content_index",
    field: "content",
    type: "reasoning_text",
  },
];

test.each(reasoningEvents.flatMap((source) => reviewHooks.map((hook) => ({ ...source, hook }))))(
  "property: streamed reasoning $name is emptied everywhere when output review is enabled ($hook)",
  async ({ kind, part, position, field, type, hook }) => {
    const secret = "unreviewed reasoning";
    const at = { output_index: 0, item_id: "rs_0", [position]: 0 };
    const item = {
      id: "rs_0",
      type: "reasoning",
      summary: [],
      [field]: [{ type, text: secret }],
    };
    const wire = numberedFrames([
      [`${kind}.delta`, { ...at, delta: secret }],
      [`${kind}.done`, { ...at, text: secret }],
      [part, { ...at, part: { type, text: secret } }],
      ["response.output_item.done", { output_index: 0, item }],
      [
        "response.completed",
        {
          response: {
            id: "resp_reasoning",
            status: "completed",
            output: [item],
            usage: { input_tokens: 7, output_tokens: 11 },
          },
        },
      ],
    ]);
    const reviewed = await invokeInference(wire, { ...stream, outputPolicy: hook });
    expect(reviewed.finalized, reviewed.wire).toEqual(["UNKNOWN"]);
    expect(reviewed.settledInputs).toEqual([]);
    expect(reviewed.deliveryReviews).toMatchObject([{ reason: "NO_OUTPUT" }]);
    expect(readResponses(reviewed.wire).map((frame) => frame.kind)).toEqual([
      `${kind}.delta`,
      `${kind}.done`,
      part,
      "response.output_item.done",
      "response.completed",
    ]);
    expect(reviewed.wire).not.toContain(secret);
    const unreviewed = await invokeInference(wire, stream);
    expect(unreviewed.wire.split(secret)).toHaveLength(6);
  },
);

test.each(reviewHooks)(
  "symptom: a Responses terminal snapshot without any approved text is charged (%s)",
  async (hook) => {
    const item = {
      id: "m",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: "fine", annotations: [] }],
    };
    const wire = numberedFrames([
      [
        "response.output_text.delta",
        { item_id: "m", output_index: 0, content_index: 0, delta: "fine" },
      ],
      [
        "response.completed",
        {
          response: {
            id: "resp",
            status: "completed",
            output: [item],
            output_text: "fine",
            usage: { input_tokens: 3, output_tokens: 7 },
          },
        },
      ],
    ]);
    for (const replacement of ["kept", ""]) {
      const result = await invokeInference(wire, {
        ...stream,
        outputPolicy: hook,
        transformStreamContent: () => replacement,
      });
      expect(result.wire).not.toContain("fine");
      if (replacement) {
        expect(result.wire).toContain(replacement);
        expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      } else {
        expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
        expect(result.deliveryReviews).toMatchObject([{ reason: "NO_OUTPUT" }]);
        expect(result.settledInputs).toEqual([]);
      }
    }
  },
);
