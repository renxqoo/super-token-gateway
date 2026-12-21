import { setTimeout as sleep } from "node:timers/promises";
import {
  buildSimulatedDialectUsage,
  computeSimulatedKvUsage,
  createPingOnlyStallResponse,
  resolveAgentWorkflowStep,
  type FailSequenceStep,
} from "./agent-failover.ts";
import { weatherCall, weatherTurn } from "./agent-turn.ts";
import type { CompatibleVariant } from "./compatible.ts";
import {
  buildAnthropicUsage,
  buildStreamDialectEvents,
  buildUnaryDialectValue,
  isExtendedThinkingRequested,
} from "./dialects.ts";
import { extractAuthSecret, obj, sse } from "./http.ts";

const weatherInput = { city: weatherCall.city };
const weatherFunction = { name: weatherCall.name, arguments: JSON.stringify(weatherInput) };
const weatherArgumentDeltas = ['{"city":', `${JSON.stringify(weatherCall.city)}}`];

export type ParallelToolFixture = {
  readonly id: string;
  readonly name: string;
  readonly deltas: readonly string[];
};

export interface Scenario {
  status?: number;
  errorCode?: string;
  errorMessage?: string;
  retryAfterSeconds?: number;
  pingOnlyStallMs?: number;
  failSequence?: FailSequenceStep[];
  simulateKvCache?: boolean;
  promptTokensOverride?: number;
  inputTokensOverride?: number;
  cacheReadTokens?: number;
  outputTokens?: number;
  reasoningTokensOverride?: number;
  cacheWrite5mTokens?: number;
  cacheWrite1hTokens?: number;
  extendedThinking?: boolean;
  thinkingText?: string;
  thinkingSignature?: string;
  redactedThinkingData?: string;
  parallelTools?: readonly ParallelToolFixture[];
  agentWorkflow?: boolean;
  agentMaxSteps?: number;
  providerTag?: string;
  errorUsage?: boolean;
  errorBodyBytes?: number;
  failFirst?: number;
  headerDelayMs?: number;
  firstEventDelayMs?: number;
  chunkDelayMs?: number;
  chunkBytes?: number;
  streamDurationMs?: number;
  streamAbortAfterChunks?: number;
  jsonChunkDelayMs?: number;
  jsonChunkBytes?: number;
  truncate?: boolean;
  streamError?: boolean;
  malformed?: boolean;
  tools?: boolean;
  weatherAgent?: boolean;
  weatherImageUrl?: string;
  output?: string;
  echoRequestChallenge?: boolean;
  repeat?: number;
  omitUsage?: boolean;
  pollUsage?: boolean;
  batchRowUsage?: Record<string, unknown>[];
  batchUsage?: Record<string, unknown>;
  batchRowIds?: string[];
  batchReportedTotal?: number;
  emptyChoices?: boolean;
  invalidChoice?: "missing_message" | "empty_message" | "unfinished";
  terminalOnly?: boolean;
  whitespace?: boolean;
  thoughtSignature?: boolean;
  binaryBytes?: number;
  finishReason?: string;
  promptBlocked?: boolean;
  imageData?: unknown;
}

export type MockStats = {
  requests: number;
  active: number;
  cancellations: number;
  bytes: number;
  countTokensRequests: number;
  requestsByKey: Record<string, number>;
  lastRequestBody: Record<string, unknown> | null;
  lastRequestHeaders: Record<string, string> | null;
};

export interface FixtureResource {
  id: string;
  kind: string;
  polls: number;
  output: string;
  cancelled: boolean;
  payload?: Record<string, unknown>;
  model?: string;
  batchIds?: string[];
}

export function createConversationFixture(
  scenarios: ReadonlyMap<string, Scenario>,
  attempts: Map<string, number>,
  resources: Map<string, FixtureResource>,
  stats: MockStats,
  kvCache: Map<string, number> = new Map(),
  keyScenarios: ReadonlyMap<string, Scenario> = new Map(),
) {
  return async (
    request: Request,
    dialect: string,
    modelFromPath?: string,
    variant?: CompatibleVariant,
  ): Promise<Response> => {
    const body = obj(await request.json());
    stats.lastRequestBody = body;
    stats.lastRequestHeaders = Object.fromEntries(request.headers.entries());
    const model = modelFromPath ?? String(body.model ?? "default");
    const secret = extractAuthSecret(request.headers);
    if (secret) {
      stats.requestsByKey[secret] = (stats.requestsByKey[secret] ?? 0) + 1;
    }
    const keyScenario = secret ? keyScenarios.get(secret) : undefined;
    const modelScenario = scenarios.get(model);
    const scenario: Scenario = { ...modelScenario, ...keyScenario };
    const attemptKey = keyScenario && secret ? `key:${secret}` : model;
    const attempt = (attempts.get(attemptKey) ?? 0) + 1;
    attempts.set(attemptKey, attempt);
    stats.requests++;
    if (scenario.headerDelayMs) await Bun.sleep(scenario.headerDelayMs);

    const seqStep =
      scenario.failSequence && scenario.failSequence.length > 0
        ? scenario.failSequence[Math.min(attempt - 1, scenario.failSequence.length - 1)]
        : undefined;
    const activeFault: Exclude<FailSequenceStep, "ok"> | undefined =
      seqStep === "ok"
        ? undefined
        : seqStep !== undefined
          ? seqStep
          : scenario.pingOnlyStallMs && (!scenario.failFirst || attempt <= scenario.failFirst)
            ? { pingOnlyStallMs: scenario.pingOnlyStallMs }
            : scenario.status && (!scenario.failFirst || attempt <= scenario.failFirst)
              ? {
                  status: scenario.status,
                  retryAfterSeconds: scenario.retryAfterSeconds,
                  errorCode: scenario.errorCode,
                  errorMessage: scenario.errorMessage,
                }
              : undefined;

    if (activeFault?.pingOnlyStallMs) {
      const stallId = `${dialect}_${crypto.randomUUID().replaceAll("-", "")}`;
      return createPingOnlyStallResponse(
        request,
        activeFault.pingOnlyStallMs,
        stallId,
        scenario.providerTag,
      );
    }
    if (activeFault?.status) {
      const headers: Record<string, string> = {};
      if (activeFault.retryAfterSeconds !== undefined) {
        headers["retry-after"] = String(activeFault.retryAfterSeconds);
      } else if (activeFault.status === 429) {
        headers["retry-after"] = "1";
      }
      if (scenario.providerTag) headers["x-mock-provider"] = scenario.providerTag;
      const errorMsg =
        activeFault.errorMessage ??
        "mock-secret-error-must-not-persist" + "x".repeat(scenario.errorBodyBytes ?? 0);
      return Response.json(
        dialect === "anthropic"
          ? {
              type: "error",
              error: {
                type: activeFault.errorCode ?? "invalid_request_error",
                message: errorMsg,
              },
            }
          : {
              error: {
                ...(activeFault.errorCode ? { code: activeFault.errorCode } : {}),
                message: errorMsg,
                type: activeFault.errorCode ?? "mock_failure",
              },
              ...(scenario.errorUsage
                ? {
                    usage: {
                      prompt_tokens: 10,
                      prompt_tokens_details: { cached_tokens: 3 },
                      completion_tokens: 5,
                    },
                  }
                : {}),
            },
        { status: activeFault.status, headers },
      );
    }
    if (scenario.malformed) {
      return new Response("{ malformed mock payload", {
        headers: { "content-type": "application/json" },
      });
    }

    const agentDecision = scenario.agentWorkflow
      ? resolveAgentWorkflowStep(dialect, body, scenario.providerTag, scenario.agentMaxSteps)
      : undefined;
    const toolCallId =
      agentDecision?.kind === "tool_call"
        ? agentDecision.callId
        : scenario.weatherAgent
          ? `call_${Bun.hash(model).toString(36)}`
          : weatherCall.id;
    const activeToolInput =
      agentDecision?.kind === "tool_call" ? agentDecision.inputObj : weatherInput;
    const activeToolFunction =
      agentDecision?.kind === "tool_call"
        ? { name: agentDecision.name, arguments: agentDecision.argumentsJson }
        : weatherFunction;
    const activeToolDeltas =
      agentDecision?.kind === "tool_call" ? agentDecision.argumentDeltas : weatherArgumentDeltas;
    const turn = scenario.weatherAgent
      ? weatherTurn(dialect, body, toolCallId, scenario.weatherImageUrl)
      : undefined;
    if (turn === "invalid") {
      return Response.json(
        { error: { message: "Weather tool transcript is invalid" } },
        { status: 400 },
      );
    }

    const output =
      agentDecision?.kind === "final"
        ? agentDecision.text
        : turn === "tool_error"
          ? "Weather unavailable in 北京"
          : (scenario.output ?? "Hello, 世界 🌍");
    const id = `${dialect}_${crypto.randomUUID().replaceAll("-", "")}`;
    const tool = agentDecision?.kind === "tool_call" || turn === "call" || scenario.tools === true;
    const hasExplicitUsageOverride =
      scenario.inputTokensOverride !== undefined ||
      scenario.cacheReadTokens !== undefined ||
      scenario.reasoningTokensOverride !== undefined;
    const simulatedKv =
      !hasExplicitUsageOverride &&
      (scenario.simulateKvCache ||
        scenario.promptTokensOverride !== undefined ||
        scenario.outputTokens !== undefined)
        ? computeSimulatedKvUsage({
            model,
            dialect,
            body,
            kvCache,
            promptTokensOverride: scenario.promptTokensOverride,
            outputTokens: scenario.outputTokens,
          })
        : undefined;

    const explicitPrompt = scenario.promptTokensOverride ?? scenario.inputTokensOverride ?? 10;
    const explicitOut = scenario.outputTokens ?? 5;
    const explicitCacheRead = scenario.cacheReadTokens ?? 3;
    const explicitReasoning = scenario.reasoningTokensOverride ?? 2;

    const usage: Record<string, unknown> =
      dialect === "anthropic"
        ? buildAnthropicUsage({
            body,
            simulatedKv,
            inputTokensOverride: scenario.inputTokensOverride,
            cacheReadTokensOverride: scenario.cacheReadTokens,
            outputTokensOverride: scenario.outputTokens,
            cacheWrite5mTokens: scenario.cacheWrite5mTokens,
            cacheWrite1hTokens: scenario.cacheWrite1hTokens,
          })
        : simulatedKv
          ? buildSimulatedDialectUsage(dialect, variant, simulatedKv)
          : dialect === "gemini"
            ? {
                promptTokenCount: explicitPrompt,
                candidatesTokenCount: explicitOut,
                cachedContentTokenCount: explicitCacheRead,
                thoughtsTokenCount: explicitReasoning,
                totalTokenCount: explicitPrompt + explicitOut + explicitReasoning,
              }
            : dialect === "responses"
              ? {
                  input_tokens: explicitPrompt,
                  output_tokens: explicitOut,
                  total_tokens: explicitPrompt + explicitOut,
                  input_tokens_details: { cached_tokens: explicitCacheRead },
                  output_tokens_details: { reasoning_tokens: explicitReasoning },
                }
              : variant === "deepseek"
                ? {
                    prompt_tokens: explicitPrompt,
                    completion_tokens: explicitOut,
                    total_tokens: explicitPrompt + explicitOut,
                    prompt_cache_hit_tokens: explicitCacheRead,
                    prompt_cache_miss_tokens: Math.max(0, explicitPrompt - explicitCacheRead),
                  }
                : {
                    prompt_tokens: explicitPrompt,
                    completion_tokens: explicitOut,
                    total_tokens: explicitPrompt + explicitOut,
                    prompt_tokens_details: { cached_tokens: explicitCacheRead },
                    completion_tokens_details: { reasoning_tokens: explicitReasoning },
                  };

    if (dialect === "gemini" && scenario.promptBlocked) {
      const blocked = {
        promptFeedback: { blockReason: "SAFETY" },
        usageMetadata: {
          promptTokenCount: 10,
          candidatesTokenCount: 0,
          cachedContentTokenCount: 3,
        },
      };
      return body.stream === true ||
        new URL(request.url).pathname.endsWith(":streamGenerateContent")
        ? new Response(sse(blocked), { headers: { "content-type": "text/event-stream" } })
        : Response.json(blocked);
    }

    const streaming =
      body.stream === true || new URL(request.url).pathname.endsWith(":streamGenerateContent");
    const extendedThinking = isExtendedThinkingRequested(body, scenario.extendedThinking);
    const dialectInput = {
      id,
      model,
      dialect,
      variant,
      body,
      output,
      repeat: scenario.repeat ?? 1,
      tool,
      toolCallId,
      toolInput: activeToolInput,
      toolFunction: activeToolFunction,
      toolDeltas: activeToolDeltas,
      omitUsage: scenario.omitUsage === true,
      truncate: scenario.truncate === true,
      finishReason: scenario.finishReason,
      thoughtSignature: scenario.thoughtSignature === true,
      extendedThinking,
      thinkingText: scenario.thinkingText ?? "Analyzing the request step by step.",
      thinkingSignature: scenario.thinkingSignature ?? "sig_mock_extended_thinking_v6",
      redactedThinkingData: scenario.redactedThinkingData,
      parallelTools: scenario.parallelTools,
      inputTokensOverride: scenario.inputTokensOverride,
      cacheReadTokensOverride: scenario.cacheReadTokens,
      cacheWrite5mTokens: scenario.cacheWrite5mTokens,
      cacheWrite1hTokens: scenario.cacheWrite1hTokens,
      simulatedKv,
      usage,
      echoRequestChallenge: scenario.echoRequestChallenge === true,
    };

    let value = buildUnaryDialectValue(dialectInput);
    if (scenario.emptyChoices) value = { ...value, choices: [] };
    if (scenario.invalidChoice) {
      value = {
        ...value,
        choices: [
          scenario.invalidChoice === "missing_message"
            ? {}
            : scenario.invalidChoice === "empty_message"
              ? { index: 0, message: {}, finish_reason: "stop" }
              : {
                  index: 0,
                  message: { role: "assistant", content: "unfinished" },
                  finish_reason: null,
                },
        ],
      };
    }
    if (streaming && scenario.terminalOnly) {
      return new Response(sse("[DONE]"), { headers: { "content-type": "text/event-stream" } });
    }
    if (dialect === "responses" && body.store !== false) {
      resources.set(id, {
        id,
        kind: "response",
        polls: 0,
        output,
        cancelled: false,
        payload: value,
      });
    }

    if (!streaming) {
      const json =
        body.background === true && dialect === "responses"
          ? { ...value, status: "queued", output: [], usage: null }
          : value;
      if (scenario.jsonChunkDelayMs) {
        const bytes = new TextEncoder().encode(JSON.stringify(json));
        let offset = 0;
        return new Response(
          new ReadableStream<Uint8Array>({
            async pull(controller) {
              if (offset === bytes.length) {
                controller.close();
                return;
              }
              await Bun.sleep(scenario.jsonChunkDelayMs!);
              const chunk = bytes.slice(offset, offset + (scenario.jsonChunkBytes ?? 32));
              offset += chunk.length;
              controller.enqueue(chunk);
            },
          }),
          { headers: { "content-type": "application/json", "x-request-id": id } },
        );
      }
      return Response.json(json, {
        headers: {
          "x-request-id": id,
          ...(scenario.providerTag ? { "x-mock-provider": scenario.providerTag } : {}),
          ...(simulatedKv ? { "x-mock-cache-hit": simulatedKv.cacheHit ? "1" : "0" } : {}),
        },
      });
    }

    const built = buildStreamDialectEvents(dialectInput, value);
    if (built.challengeError) {
      return Response.json({ error: "missing request challenge" }, { status: 400 });
    }
    const events = built.events;
    if (scenario.streamError) {
      events.splice(
        1,
        events.length,
        sse({ error: { type: "mock_error", message: output } }, "error"),
      );
    }

    const encoder = new TextEncoder();
    const encode = (text: string) =>
      encoder.encode(
        scenario.whitespace
          ? text.replaceAll('"finish_reason":null', '"finish_reason" :  null')
          : text,
      );
    const duration = scenario.streamDurationMs;
    if (
      duration !== undefined &&
      (!Number.isSafeInteger(duration) || duration < 1 || duration > 120000)
    ) {
      return Response.json({ error: "invalid stream duration" }, { status: 400 });
    }
    const abortAfter = scenario.streamAbortAfterChunks;
    const paced =
      duration === undefined && abortAfter === undefined ? undefined : events.map(encode);
    const all = paced ? undefined : encode(events.join(""));
    const started = performance.now();
    const delay = new AbortController();
    let frame = 0;
    let position = 0;
    let closed = false;
    stats.active++;
    const close = (cancelled = false) => {
      if (!closed) {
        closed = true;
        stats.active--;
        if (cancelled) stats.cancellations++;
        request.signal.removeEventListener("abort", abort);
        delay.abort();
      }
    };
    const abort = () => close(true);
    if (request.signal.aborted) abort();
    else request.signal.addEventListener("abort", abort, { once: true });

    return new Response(
      new ReadableStream<Uint8Array>(
        {
          async pull(writer) {
            if (closed) {
              writer.close();
              return;
            }
            try {
              if (paced) {
                if (abortAfter !== undefined && frame >= abortAfter) {
                  close();
                  writer.error(new Error("mock_stream_aborted"));
                  return;
                }
                if (duration !== undefined) {
                  const sendAt =
                    started + duration * (Math.max(0, frame - 1) / Math.max(1, paced.length - 2));
                  for (
                    let wait = sendAt - performance.now();
                    wait > 0;
                    wait = sendAt - performance.now()
                  ) {
                    await sleep(Math.ceil(wait), undefined, { signal: delay.signal });
                  }
                } else if (scenario.chunkDelayMs) {
                  await sleep(scenario.chunkDelayMs, undefined, { signal: delay.signal });
                }
                const chunk = paced[frame++]!;
                stats.bytes += chunk.byteLength;
                writer.enqueue(chunk);
                if (frame < paced.length) return;
              } else {
                if (position === 0 && scenario.firstEventDelayMs) {
                  await sleep(scenario.firstEventDelayMs, undefined, { signal: delay.signal });
                }
                if (scenario.chunkDelayMs) {
                  await sleep(scenario.chunkDelayMs, undefined, { signal: delay.signal });
                }
                if (position < all!.length) {
                  const size = scenario.chunkBytes ?? 16384;
                  const chunk = all!.slice(position, position + size);
                  position += chunk.byteLength;
                  stats.bytes += chunk.byteLength;
                  writer.enqueue(chunk);
                  return;
                }
              }
            } catch (error) {
              if (closed) return;
              close();
              throw error;
            }
            close();
            writer.close();
          },
          cancel() {
            abort();
          },
        },
        { highWaterMark: 16384, size: (chunk) => chunk?.byteLength ?? 0 },
      ),
      {
        headers: {
          "content-type": "text/event-stream",
          "x-request-id": id,
          ...(scenario.providerTag ? { "x-mock-provider": scenario.providerTag } : {}),
          ...(simulatedKv ? { "x-mock-cache-hit": simulatedKv.cacheHit ? "1" : "0" } : {}),
        },
      },
    );
  };
}
