import { expect, test } from "bun:test";
import { responseAnswer, sourceFrames } from "./conversation-moderation-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

function terminalFrame(outer: object, inner: object) {
  return sourceFrames([
    {
      type: "response.completed",
      usage: outer,
      response: {
        id: "resp",
        object: "response",
        status: "completed",
        output: [responseAnswer],
        usage: inner,
      },
    },
  ]);
}

test.each([{ fast: true }, { fast: false }])(
  "symptom: swapping Responses envelope and nested counters changes settlement (buffered=$fast)",
  async ({ fast }) => {
    const base = { input_tokens: 100, output_tokens: 2, total_tokens: 102 };
    const native = { cached_tokens: 30, cache_write_tokens: 20 };
    const vendor = { cache_creation_input_tokens: 20, short: 7, long: 13 };
    const settled = {
      input_tokens: "50",
      output_tokens: "2",
      cached_input_tokens: "30",
      cache_write_tokens: "20",
      cache_write_5m_tokens: "7",
      cache_write_1h_tokens: "13",
    };
    for (const [left, right, expected] of [
      [native, vendor, settled],
      [{ cached_tokens: 30, short: 7 }, { long: 13 }, settled],
      [{ cached_tokens: 30 }, vendor, settled],
      [native, { cache_creation_input_tokens: 21 }, null],
      [native, { ...vendor, short: 8 }, null],
      [native, { cached_tokens: 31 }, null],
      [{ ...native, short: 8 }, vendor, null],
    ] as const) {
      for (const [outer, inner] of [
        [left, right],
        [right, left],
      ] as const) {
        const result = await invokeInference(
          terminalFrame(
            { ...base, input_tokens_details: outer },
            { ...base, input_tokens_details: inner },
          ),
          {
            operation: "responses",
            stream: true,
            fast,
            fields: { input: "hello" },
            upstreamConfig: {
              base_dialect: "openai_responses",
              usage_dialect: "openai",
              auth: { scheme: "none" },
              endpoints: { default: { path: "/v1/responses" } },
              usage_cache_partition: {
                hit_field: "input_tokens_details.cached_tokens",
                writes: {
                  total_fields: ["input_tokens_details.cache_creation_input_tokens"],
                  ttl_5m_field: "input_tokens_details.short",
                  ttl_1h_field: "input_tokens_details.long",
                },
              },
            },
          },
        );
        const evidence = JSON.stringify({ outer, inner, wire: result.wire });
        expect(result.finalized, evidence).toEqual([expected ? "SETTLED" : "UNKNOWN"]);
        expect(result.settledUsages, evidence).toEqual(expected ? [expected] : []);
        if (!expected) expect(result.wire).toContain("usage_alias_conflict");
      }
    }
  },
);

test.each([
  ["web_search_calls", { web_search_calls: 2 }, { web_search_calls: 3 }, "2"],
  [
    "code_interpreter_sessions",
    { code_interpreter_sessions: 2 },
    { code_interpreter_sessions: 3 },
    "2",
  ],
  ["file_search_calls", { file_search_calls: 2 }, { file_search_calls: 3 }, "2"],
  ["pages", { pages: 2 }, { pages: 3 }, "2"],
  ["search_units", { search_units: 2 }, { search_units: 3 }, "2"],
  ["audio_seconds", { audio_seconds: 1.25 }, { audio_ms: 1251 }, "1.25"],
  ["video_seconds", { video_ms: 1250 }, { video_seconds: 1.251 }, "1.25"],
  [
    "image_input_tokens",
    { input_tokens_details: { image_tokens: 2 } },
    { image_input_tokens: 3 },
    "2",
  ],
  [
    "audio_output_tokens",
    { output_tokens_details: { audio_tokens: 2 } },
    { audio_output_tokens: 3 },
    "2",
  ],
] as const)(
  "symptom: Responses drops outer %s when the terminal frame contains nested token counts",
  async (field, evidence, conflict, value) => {
    const tool = field.endsWith("_calls")
      ? field.slice(0, -6)
      : field === "code_interpreter_sessions"
        ? "code_interpreter"
        : undefined;
    const rates = { [field]: { numerator: "1", denominator: "1" } };
    for (const fast of [true, false]) {
      for (const [outer, inner, accepted] of [
        [evidence, {}, true],
        [{}, evidence, true],
        [evidence, evidence, true],
        [evidence, conflict, false],
        [conflict, evidence, false],
      ] as const) {
        const result = await invokeInference(
          terminalFrame(outer, { input_tokens: 10, output_tokens: 4, ...inner }),
          {
            operation: "responses",
            stream: true,
            fast,
            fields: { input: "run", ...(tool && { tools: [{ type: tool }] }) },
            ...(tool && { customerRates: rates, supplierRates: rates }),
          },
        );
        const trace = JSON.stringify({
          fast,
          outer,
          inner,
          wire: result.wire,
          settled: result.settledUsages,
        });
        if (!accepted) {
          expect(result.finalized, trace).toEqual(["UNKNOWN"]);
          expect(result.settledUsages).toEqual([]);
          expect(result.wire).toContain("usage_alias_conflict");
        } else {
          expect(result.finalized, trace).toEqual(["SETTLED"]);
          expect(result.settledUsages, trace).toMatchObject([{ [field]: value }]);
        }
      }
    }
  },
);

test.each([
  ["web_search_calls", "web_search", { type: "web_search_call", action: { type: "search" } }],
  ["file_search_calls", "file_search", { type: "file_search_call" }],
  [
    "code_interpreter_sessions",
    "code_interpreter",
    { type: "code_interpreter_call", container_id: "c1" },
  ],
] as const)(
  "symptom: moving usage outside response discards billable %s",
  async (field, tool, item) => {
    const rates = { [field]: { numerator: "3", denominator: "1" } };
    for (const fast of [false, true]) {
      for (const location of ["nested", "outer", "both"]) {
        const counts = { input_tokens: 5, output_tokens: 4 };
        const result = await invokeInference(
          sourceFrames([
            {
              type: "response.completed",
              ...(location !== "nested" && { usage: counts }),
              response: {
                id: "resp",
                status: "completed",
                output: [item, responseAnswer],
                ...(location !== "outer" && { usage: counts }),
              },
            },
          ]),
          {
            operation: "responses",
            fields: { input: "go", tools: [{ type: tool }] },
            fast,
            stream: true,
            customerRates: rates,
            supplierRates: rates,
          },
        );
        const context = JSON.stringify({ fast, location, wire: result.wire });
        expect(result.finalized, context).toEqual(["SETTLED"]);
        expect(result.settledUsages, context).toMatchObject([{ [field]: "1" }]);
      }
    }
  },
);

test.each([{ fast: true }, { fast: false }])(
  "symptom: outer zero search count overrides a conflicting billable receipt (buffered=$fast)",
  async ({ fast }) => {
    const rates = { web_search_calls: { numerator: "3", denominator: "1" } };
    for (const reported of [1, 0]) {
      const result = await invokeInference(
        sourceFrames([
          {
            type: "response.completed",
            usage: { input_tokens: 5, output_tokens: 4, web_search_calls: reported },
            response: {
              id: "resp",
              status: "completed",
              output: [{ type: "web_search_call", action: { type: "search" } }, responseAnswer],
              tool_usage: { web_search: { num_requests: 1 } },
            },
          },
        ]),
        {
          operation: "responses",
          stream: true,
          fast,
          fields: { input: "go", tools: [{ type: "web_search" }] },
          customerRates: rates,
          supplierRates: rates,
        },
      );
      if (reported === 1) {
        expect(result.finalized, result.wire).toEqual(["SETTLED"]);
        expect(result.settledUsages).toMatchObject([{ web_search_calls: "1" }]);
      } else {
        expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
        expect(result.settledUsages).toEqual([]);
        expect(result.wire).toContain("usage_alias_conflict");
      }
    }
  },
);

test.each([{ fast: true }, { fast: false }])(
  "symptom: moving the search receipt outside the terminal response changes the charged request count (buffered=$fast)",
  async ({ fast }) => {
    const rates = { web_search_calls: { numerator: "3", denominator: "1" } };
    const receipt = (num_requests: number) => ({ tool_usage: { web_search: { num_requests } } });
    const usage = { input_tokens: 5, output_tokens: 4 };
    for (const outerUsage of [true, false]) {
      for (const [outer, inner] of [
        [2, undefined],
        [undefined, 2],
        [2, 2],
        [1, 2],
        [2, 1],
      ] as const) {
        const wire = sourceFrames([
          {
            type: "response.completed",
            ...(outerUsage && { usage }),
            ...(outer && receipt(outer)),
            response: {
              id: "resp",
              status: "completed",
              output: [{ type: "web_search_call", action: { type: "search" } }, responseAnswer],
              ...(!outerUsage && { usage }),
              ...(inner && receipt(inner)),
            },
          },
        ]);
        const result = await invokeInference(wire, {
          operation: "responses",
          stream: true,
          fast,
          fields: { input: "go", tools: [{ type: "web_search" }] },
          customerRates: rates,
          supplierRates: rates,
        });
        const label = JSON.stringify({ outerUsage, outer, inner, wire: result.wire });
        if (outer && inner && outer !== inner) {
          expect(result.finalized, label).toEqual(["UNKNOWN"]);
          expect(result.wire).toContain("usage_alias_conflict");
          expect(result.settledUsages).toEqual([]);
        } else {
          expect(result.finalized, label).toEqual(["SETTLED"]);
          expect(result.settledUsages, label).toMatchObject([{ web_search_calls: "2" }]);
        }
      }
    }
  },
);
