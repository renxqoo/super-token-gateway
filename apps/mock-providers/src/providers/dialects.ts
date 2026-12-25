import type { SimulatedUsage } from "./agent-failover.ts";
import type { CompatibleVariant } from "./compatible.ts";
import type { ParallelToolFixture } from "./conversation.ts";
import { obj, sse } from "./http.ts";
import { buildResponsesStreamEvents } from "./responses-stream.ts";

export type DialectBuildInput = {
  id: string;
  model: string;
  dialect: string;
  variant?: CompatibleVariant | undefined;
  body: Record<string, unknown>;
  output: string;
  repeat: number;
  tool: boolean;
  toolCallId: string;
  toolInput: Record<string, unknown>;
  toolFunction: { name: string; arguments: string };
  toolDeltas: readonly string[];
  parallelTools?: readonly ParallelToolFixture[] | undefined;
  omitUsage: boolean;
  truncate: boolean;
  finishReason?: string | undefined;
  thoughtSignature: boolean;
  extendedThinking: boolean;
  thinkingText: string;
  thinkingSignature: string;
  redactedThinkingData?: string | undefined;
  inputTokensOverride?: number | undefined;
  cacheReadTokensOverride?: number | undefined;
  cacheWrite5mTokens?: number | undefined;
  cacheWrite1hTokens?: number | undefined;
  simulatedKv?: SimulatedUsage | undefined;
  usage: Record<string, unknown>;
  echoRequestChallenge: boolean;
};

function detectAnthropicCacheTtls(body: Record<string, unknown>): {
  has5m: boolean;
  has1h: boolean;
} {
  let has5m = false;
  let has1h = false;
  const inspect = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) inspect(item);
      return;
    }
    if (!value || typeof value !== "object") return;
    const rec = value as Record<string, unknown>;
    const cc = rec.cache_control;
    if (cc && typeof cc === "object" && !Array.isArray(cc)) {
      const ttl = (cc as Record<string, unknown>).ttl;
      if (ttl === "1h") has1h = true;
      else has5m = true;
    }
    if (rec.content !== undefined) inspect(rec.content);
  };
  inspect(body.system);
  inspect(body.messages);
  inspect(body.tools);
  return { has5m, has1h };
}

export function isExtendedThinkingRequested(
  body: Record<string, unknown>,
  scenarioThinking?: boolean,
): boolean {
  if (scenarioThinking === true) return true;
  const thinking = obj(body.thinking);
  return thinking.type === "enabled" || thinking.type === "adaptive";
}

export function buildAnthropicUsage(input: {
  body: Record<string, unknown>;
  simulatedKv?: SimulatedUsage | undefined;
  inputTokensOverride?: number | undefined;
  cacheReadTokensOverride?: number | undefined;
  outputTokensOverride?: number | undefined;
  cacheWrite5mTokens?: number | undefined;
  cacheWrite1hTokens?: number | undefined;
  forStreamStart?: boolean | undefined;
}): Record<string, unknown> {
  const { body, simulatedKv, forStreamStart } = input;
  const ttls = detectAnthropicCacheTtls(body);
  const w5m =
    input.cacheWrite5mTokens ??
    (ttls.has5m ? (simulatedKv?.cacheWriteTokens ?? 2) : !ttls.has1h ? 2 : 0);
  const w1h = input.cacheWrite1hTokens ?? (ttls.has1h ? 4 : 0);
  const includePartition =
    input.cacheWrite5mTokens !== undefined ||
    input.cacheWrite1hTokens !== undefined ||
    ttls.has5m ||
    ttls.has1h;
  const totalWrite = includePartition ? w5m + w1h : (simulatedKv?.cacheWriteTokens ?? 2);
  const outputTokens = forStreamStart
    ? 0
    : (input.outputTokensOverride ?? simulatedKv?.outputTokens ?? 5);
  return {
    input_tokens: input.inputTokensOverride ?? simulatedKv?.uncachedInputTokens ?? 7,
    output_tokens: outputTokens,
    cache_read_input_tokens: input.cacheReadTokensOverride ?? simulatedKv?.cachedInputTokens ?? 3,
    cache_creation_input_tokens: totalWrite,
    ...(includePartition
      ? {
          cache_creation: {
            ephemeral_5m_input_tokens: w5m,
            ephemeral_1h_input_tokens: w1h,
          },
        }
      : {}),
  };
}

export function buildUnaryDialectValue(input: DialectBuildInput): Record<string, unknown> {
  const {
    id,
    model,
    dialect,
    variant,
    body,
    output,
    repeat,
    tool,
    toolCallId,
    toolInput,
    toolFunction,
    omitUsage,
    finishReason,
    thoughtSignature,
    extendedThinking,
    thinkingText,
    thinkingSignature,
    redactedThinkingData,
    parallelTools,
    usage,
  } = input;
  const rawUsage = omitUsage ? {} : dialect === "gemini" ? { usageMetadata: usage } : { usage };

  if (dialect === "anthropic") {
    const content: Record<string, unknown>[] = [];
    if (extendedThinking) {
      content.push({
        type: "thinking",
        thinking: thinkingText,
        signature: thinkingSignature,
      });
    }
    if (redactedThinkingData !== undefined) {
      content.push({
        type: "redacted_thinking",
        data: redactedThinkingData,
      });
    }
    if (tool) {
      content.push({
        type: "tool_use",
        id: toolCallId,
        name: toolFunction.name,
        input: toolInput,
      });
    } else {
      content.push({ type: "text", text: output });
    }
    return {
      id,
      type: "message",
      role: "assistant",
      model,
      content,
      stop_reason: tool ? "tool_use" : "end_turn",
      ...rawUsage,
    };
  }

  if (dialect === "gemini") {
    const parts: Record<string, unknown>[] = tool
      ? [
          {
            functionCall: {
              id: toolCallId,
              name: toolFunction.name,
              args: toolInput,
            },
          },
        ]
      : thoughtSignature
        ? [{ text: output, thoughtSignature: "provider-signed-history" }]
        : [{ text: output }];
    return {
      candidates: [
        {
          index: 0,
          content: { role: "model", parts },
          finishReason: finishReason ?? "STOP",
        },
      ],
      ...rawUsage,
    };
  }

  if (dialect === "responses") {
    const responsesOutput: Record<string, unknown>[] = [];
    if (extendedThinking) {
      responsesOutput.push({
        id: "rs_1",
        type: "reasoning",
        status: "completed",
        summary: [{ type: "summary_text", text: thinkingText }],
        encrypted_content: thinkingSignature,
      });
    }
    if (tool) {
      responsesOutput.push({
        id: "fc_1",
        type: "function_call",
        status: "completed",
        call_id: toolCallId,
        name: toolFunction.name,
        arguments: toolFunction.arguments,
      });
    } else {
      responsesOutput.push({
        id: "msg_1",
        type: "message",
        role: "assistant",
        status: "completed",
        content: [
          {
            type: "output_text",
            text: body.stream === true ? output.repeat(repeat) : output,
            annotations: [],
          },
        ],
      });
    }
    return {
      id,
      object: "response",
      created_at: Math.floor(Date.now() / 1000),
      model,
      status: "completed",
      output: responsesOutput,
      ...rawUsage,
    };
  }

  const hasParallelTools = Boolean(parallelTools && parallelTools.length > 0);
  const chatToolCalls = hasParallelTools
    ? parallelTools!.map((t) => ({
        id: t.id,
        type: "function",
        function: { name: t.name, arguments: t.deltas.join("") },
      }))
    : tool
      ? [{ id: toolCallId, type: "function", function: toolFunction }]
      : undefined;

  return {
    id,
    object: "chat.completion",
    model,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: chatToolCalls ? null : output,
          ...(chatToolCalls ? { tool_calls: chatToolCalls } : {}),
        },
        finish_reason: chatToolCalls ? "tool_calls" : "stop",
      },
    ],
    ...rawUsage,
    ...(variant === "minimax" ? { base_resp: { status_code: 0, status_msg: "" } } : {}),
  };
}

export function buildStreamDialectEvents(
  input: DialectBuildInput,
  unaryValue: Record<string, unknown>,
): { events: string[]; challengeError?: boolean } {
  const {
    id,
    model,
    dialect,
    variant,
    body,
    output,
    repeat,
    tool,
    toolCallId,
    toolInput,
    toolFunction,
    toolDeltas,
    omitUsage,
    truncate,
    finishReason,
    extendedThinking,
    thinkingText,
    thinkingSignature,
    redactedThinkingData,
    parallelTools,
    simulatedKv,
    usage,
    echoRequestChallenge,
  } = input;
  const events: string[] = [];

  if (dialect === "anthropic") {
    const startUsage = buildAnthropicUsage({
      body,
      simulatedKv,
      inputTokensOverride: input.inputTokensOverride,
      cacheReadTokensOverride: input.cacheReadTokensOverride,
      cacheWrite5mTokens: input.cacheWrite5mTokens,
      cacheWrite1hTokens: input.cacheWrite1hTokens,
      forStreamStart: true,
    });
    events.push(
      sse(
        {
          type: "message_start",
          message: {
            id,
            type: "message",
            model,
            role: "assistant",
            content: [],
            usage: startUsage,
          },
        },
        "message_start",
      ),
    );
    let blockIndex = 0;
    if (extendedThinking) {
      events.push(
        sse(
          {
            type: "content_block_start",
            index: blockIndex,
            content_block: { type: "thinking", thinking: "", signature: "" },
          },
          "content_block_start",
        ),
      );
      events.push(
        sse(
          {
            type: "content_block_delta",
            index: blockIndex,
            delta: { type: "thinking_delta", thinking: thinkingText },
          },
          "content_block_delta",
        ),
      );
      events.push(
        sse(
          {
            type: "content_block_delta",
            index: blockIndex,
            delta: { type: "signature_delta", signature: thinkingSignature },
          },
          "content_block_delta",
        ),
      );
      events.push(sse({ type: "content_block_stop", index: blockIndex }, "content_block_stop"));
      blockIndex += 1;
    }
    if (redactedThinkingData !== undefined) {
      events.push(
        sse(
          {
            type: "content_block_start",
            index: blockIndex,
            content_block: { type: "redacted_thinking", data: redactedThinkingData },
          },
          "content_block_start",
        ),
      );
      events.push(sse({ type: "content_block_stop", index: blockIndex }, "content_block_stop"));
      blockIndex += 1;
    }
    events.push(
      sse(
        {
          type: "content_block_start",
          index: blockIndex,
          content_block: tool
            ? { type: "tool_use", id: toolCallId, name: toolFunction.name, input: {} }
            : { type: "text", text: "" },
        },
        "content_block_start",
      ),
    );
    const pieces = tool ? toolDeltas : Array.from({ length: repeat }, () => output);
    for (const piece of pieces) {
      events.push(
        sse(
          {
            type: "content_block_delta",
            index: blockIndex,
            delta: tool
              ? { type: "input_json_delta", partial_json: piece }
              : { type: "text_delta", text: piece },
          },
          "content_block_delta",
        ),
      );
    }
    if (!truncate) {
      events.push(sse({ type: "content_block_stop", index: blockIndex }, "content_block_stop"));
      events.push(
        sse(
          {
            type: "message_delta",
            delta: { stop_reason: tool ? "tool_use" : "end_turn" },
            ...(omitUsage
              ? {}
              : {
                  usage: {
                    output_tokens:
                      typeof usage.output_tokens === "number"
                        ? usage.output_tokens
                        : (simulatedKv?.outputTokens ?? 5),
                  },
                }),
          },
          "message_delta",
        ),
      );
      events.push(sse({ type: "message_stop" }, "message_stop"));
    }
    return { events };
  }

  if (dialect === "responses") {
    return { events: buildResponsesStreamEvents(input, unaryValue) };
  }

  if (dialect === "gemini") {
    const rawUsage = omitUsage ? {} : { usageMetadata: usage };
    for (let index = 0; index < repeat; index++) {
      events.push(
        sse({
          candidates: [
            {
              index: 0,
              content: {
                role: "model",
                parts: tool
                  ? [
                      {
                        functionCall: {
                          id: toolCallId,
                          name: toolFunction.name,
                          args: toolInput,
                        },
                      },
                    ]
                  : [{ text: output }],
              },
            },
          ],
          ...(truncate ? {} : { usageMetadata: usage }),
        }),
      );
    }
    if (!truncate) {
      events.push(
        sse({
          candidates: [{ index: 0, finishReason: finishReason ?? "STOP" }],
          ...rawUsage,
        }),
      );
    }
    return { events };
  }

  events.push(
    sse({
      id,
      object: "chat.completion.chunk",
      model,
      choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
      ...(variant === "deepseek" && obj(body.stream_options).include_usage === true
        ? { usage: null }
        : {}),
    }),
  );
  const challenge = echoRequestChallenge && !tool ? body.user : undefined;
  if (
    echoRequestChallenge &&
    !tool &&
    (typeof challenge !== "string" || !/^[0-9a-f-]{36}[0-9a-f]{8}$/.test(challenge))
  ) {
    return { events: [], challengeError: true };
  }
  const hasParallelTools = Boolean(parallelTools && parallelTools.length > 0);
  const anyTool = tool || hasParallelTools;
  const textDeltas: Record<string, unknown>[] = anyTool
    ? []
    : Array.from({ length: repeat }, () => ({ content: output }));
  if (typeof challenge === "string" && textDeltas.length > 0) {
    textDeltas[textDeltas.length - 1] = { content: `${output} ${challenge}` };
  }
  const parallelDeltas: Record<string, unknown>[] = [];
  if (hasParallelTools) {
    const toolsList = parallelTools!;
    for (let idx = 0; idx < toolsList.length; idx++) {
      const t = toolsList[idx]!;
      parallelDeltas.push({
        tool_calls: [
          {
            index: idx,
            id: t.id,
            type: "function",
            function: { name: t.name, arguments: t.deltas[0] ?? "" },
          },
        ],
      });
    }
    const maxLen = Math.max(...toolsList.map((t) => t.deltas.length));
    for (let step = 1; step < maxLen; step++) {
      for (let idx = 0; idx < toolsList.length; idx++) {
        const piece = toolsList[idx]!.deltas[step];
        if (piece !== undefined) {
          parallelDeltas.push({
            tool_calls: [{ index: idx, function: { arguments: piece } }],
          });
        }
      }
    }
  }
  const deltaList: Record<string, unknown>[] = hasParallelTools
    ? parallelDeltas
    : tool
      ? [
          {
            tool_calls: [
              {
                index: 0,
                id: toolCallId,
                type: "function",
                function: { name: toolFunction.name, arguments: toolDeltas[0] },
              },
            ],
          },
          { tool_calls: [{ index: 0, function: { arguments: toolDeltas[1] } }] },
        ]
      : textDeltas;
  for (const delta of deltaList) {
    events.push(
      sse({
        id,
        model,
        choices: [{ index: 0, delta, finish_reason: null }],
        ...(variant === "deepseek" && obj(body.stream_options).include_usage === true
          ? { usage: null }
          : {}),
      }),
    );
  }
  if (!truncate) {
    events.push(
      sse({
        id,
        model,
        choices: [{ index: 0, delta: {}, finish_reason: anyTool ? "tool_calls" : "stop" }],
        ...(variant === "deepseek" && !omitUsage ? { usage } : {}),
      }),
    );
    if (variant !== "deepseek" && !omitUsage) {
      events.push(sse({ id, model, choices: [], usage }));
    }
    events.push(sse("[DONE]"));
  }
  return { events };
}
