import { setTimeout as sleep } from "node:timers/promises";
import { obj } from "./http.ts";

export type FailSequenceStep =
  | "ok"
  | {
      status?: number | undefined;
      retryAfterSeconds?: number | undefined;
      errorCode?: string | undefined;
      errorMessage?: string | undefined;
      pingOnlyStallMs?: number | undefined;
    };

export type SimulatedUsage = {
  totalPromptTokens: number;
  uncachedInputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  cacheHit: boolean;
};

export type AgentWorkflowDecision =
  | {
      kind: "tool_call";
      stepIndex: number;
      callId: string;
      name: string;
      inputObj: Record<string, unknown>;
      argumentsJson: string;
      argumentDeltas: readonly string[];
    }
  | {
      kind: "final";
      stepIndex: number;
      text: string;
    };

const AGENT_WORKFLOW_STEPS: readonly {
  name: string;
  input: Record<string, unknown>;
}[] = [
  {
    name: "search_codebase",
    input: { query: "fallback_margin_policy", scope: "apps/gateway/src/inference" },
  },
  {
    name: "read_source_file",
    input: {
      path: "apps/gateway/src/inference/failover-guards.ts",
      start_line: 140,
      end_line: 320,
    },
  },
  {
    name: "analyze_ledger_impact",
    input: { context_tokens: 48000, cache_discount: 0.9, compare_modes: true },
  },
  {
    name: "run_verification_suite",
    input: { target: "tests/integration/intelligent-routing-failover.test.ts", mode: "full" },
  },
  {
    name: "generate_cost_report",
    input: { include_ledger_audit: true, currency: "USD" },
  },
];

function asRecordList(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(obj) : [];
}

function estimateSerializedChars(body: Record<string, unknown>): number {
  let chars = 0;
  for (const field of ["system", "tools", "messages", "input", "contents", "instructions"]) {
    if (body[field] !== undefined) {
      chars += JSON.stringify(body[field]).length;
    }
  }
  return chars;
}

function extractKvPrefixKey(model: string, dialect: string, body: Record<string, unknown>): string {
  if (typeof body.prompt_cache_key === "string" && body.prompt_cache_key.trim()) {
    return `${model}\0key:${body.prompt_cache_key.trim()}`;
  }
  const parts: string[] = [model, dialect];
  if (body.tools !== undefined) {
    parts.push(`tools:${Bun.hash(JSON.stringify(body.tools)).toString(36)}`);
  }
  if (body.system !== undefined) {
    parts.push(`sys:${Bun.hash(JSON.stringify(body.system)).toString(36)}`);
  }
  const messages = asRecordList(body.messages);
  const firstSystem = messages.find((m) => m.role === "system" || m.role === "developer");
  if (firstSystem) {
    parts.push(`msys:${Bun.hash(JSON.stringify(firstSystem.content)).toString(36)}`);
  }
  const firstUser = messages.find((m) => m.role === "user");
  if (firstUser) {
    const raw = JSON.stringify(firstUser.content).slice(0, 512);
    parts.push(`u0:${Bun.hash(raw).toString(36)}`);
  }
  return parts.join("\0");
}

export function computeSimulatedKvUsage(input: {
  model: string;
  dialect: string;
  body: Record<string, unknown>;
  kvCache: Map<string, number>;
  promptTokensOverride?: number | undefined;
  outputTokens?: number | undefined;
}): SimulatedUsage {
  const { model, dialect, body, kvCache, promptTokensOverride, outputTokens = 200 } = input;
  const totalPromptTokens =
    promptTokensOverride !== undefined
      ? Math.max(1, Math.floor(promptTokensOverride))
      : Math.max(100, Math.ceil(estimateSerializedChars(body) / 4));
  const prefixKey = extractKvPrefixKey(model, dialect, body);
  const prevCached = kvCache.get(prefixKey) ?? 0;
  const cacheHit = prevCached > 0;
  const cachedInputTokens = cacheHit ? Math.min(prevCached, Math.max(0, totalPromptTokens - 1)) : 0;
  const freshDelta = Math.max(1, totalPromptTokens - cachedInputTokens);
  let cacheWriteTokens = 0;
  let uncachedInputTokens = freshDelta;
  if (dialect === "anthropic") {
    if (!cacheHit && totalPromptTokens >= 1024) {
      cacheWriteTokens = Math.floor(totalPromptTokens * 0.9);
      uncachedInputTokens = Math.max(1, totalPromptTokens - cacheWriteTokens);
    } else if (cacheHit && freshDelta >= 1024) {
      cacheWriteTokens = Math.floor(freshDelta * 0.8);
      uncachedInputTokens = Math.max(1, freshDelta - cacheWriteTokens);
    }
  }
  kvCache.set(prefixKey, totalPromptTokens);
  return {
    totalPromptTokens,
    uncachedInputTokens,
    cachedInputTokens,
    cacheWriteTokens,
    outputTokens: Math.max(1, Math.floor(outputTokens)),
    cacheHit,
  };
}

export function buildSimulatedDialectUsage(
  dialect: string,
  variant: string | undefined,
  sim: SimulatedUsage,
): Record<string, unknown> {
  if (dialect === "anthropic") {
    return {
      input_tokens: sim.uncachedInputTokens,
      output_tokens: sim.outputTokens,
      cache_read_input_tokens: sim.cachedInputTokens,
      cache_creation_input_tokens: sim.cacheWriteTokens,
    };
  }
  if (dialect === "gemini") {
    return {
      promptTokenCount: sim.totalPromptTokens,
      candidatesTokenCount: sim.outputTokens,
      cachedContentTokenCount: sim.cachedInputTokens,
      totalTokenCount: sim.totalPromptTokens + sim.outputTokens,
    };
  }
  if (dialect === "responses") {
    return {
      input_tokens: sim.totalPromptTokens,
      output_tokens: sim.outputTokens,
      total_tokens: sim.totalPromptTokens + sim.outputTokens,
      input_tokens_details: { cached_tokens: sim.cachedInputTokens },
    };
  }
  if (variant === "deepseek") {
    return {
      prompt_tokens: sim.totalPromptTokens,
      completion_tokens: sim.outputTokens,
      total_tokens: sim.totalPromptTokens + sim.outputTokens,
      prompt_cache_hit_tokens: sim.cachedInputTokens,
      prompt_cache_miss_tokens: sim.totalPromptTokens - sim.cachedInputTokens,
    };
  }
  return {
    prompt_tokens: sim.totalPromptTokens,
    completion_tokens: sim.outputTokens,
    total_tokens: sim.totalPromptTokens + sim.outputTokens,
    prompt_tokens_details: { cached_tokens: sim.cachedInputTokens },
  };
}

export function resolveAgentWorkflowStep(
  dialect: string,
  body: Record<string, unknown>,
  providerTag?: string,
  maxSteps = AGENT_WORKFLOW_STEPS.length,
): AgentWorkflowDecision {
  const messages = asRecordList(body.messages);
  let completedToolResults = 0;
  if (dialect === "anthropic") {
    for (const msg of messages) {
      if (msg.role !== "user") continue;
      for (const block of asRecordList(msg.content)) {
        if (block.type === "tool_result") completedToolResults++;
      }
    }
  } else {
    for (const msg of messages) {
      if (msg.role === "tool") completedToolResults++;
    }
  }
  const effectiveMax = Math.max(1, Math.min(maxSteps, AGENT_WORKFLOW_STEPS.length));
  if (completedToolResults < effectiveMax) {
    const step = AGENT_WORKFLOW_STEPS[completedToolResults]!;
    const argsJson = JSON.stringify(step.input);
    const mid = Math.max(1, Math.floor(argsJson.length / 2));
    return {
      kind: "tool_call",
      stepIndex: completedToolResults,
      callId: `call_agent_${completedToolResults + 1}`,
      name: step.name,
      inputObj: step.input,
      argumentsJson: argsJson,
      argumentDeltas: [argsJson.slice(0, mid), argsJson.slice(mid)],
    };
  }
  const tag = providerTag ? `[${providerTag}] ` : "";
  return {
    kind: "final",
    stepIndex: completedToolResults,
    text: `${tag}Agent completed ${completedToolResults} tool steps and verified failover cost and ledger conservation.`,
  };
}

export function createPingOnlyStallResponse(
  request: Request,
  stallMs: number,
  requestId: string,
  providerTag?: string,
): Response {
  const encoder = new TextEncoder();
  const pingBytes = encoder.encode(": ping\n\n");
  const ac = new AbortController();
  const onAbort = () => ac.abort();
  if (request.signal.aborted) ac.abort();
  else request.signal.addEventListener("abort", onAbort, { once: true });
  return new Response(
    new ReadableStream<Uint8Array>({
      async start(controller) {
        const deadline = Date.now() + stallMs;
        try {
          while (!ac.signal.aborted && Date.now() < deadline) {
            controller.enqueue(pingBytes);
            await sleep(40, undefined, { signal: ac.signal });
          }
          if (!ac.signal.aborted) controller.close();
        } catch {
          void 0;
        } finally {
          request.signal.removeEventListener("abort", onAbort);
        }
      },
      cancel() {
        ac.abort();
        request.signal.removeEventListener("abort", onAbort);
      },
    }),
    {
      headers: {
        "content-type": "text/event-stream",
        "x-request-id": requestId,
        ...(providerTag ? { "x-mock-provider": providerTag } : {}),
      },
    },
  );
}
