import type { TokenizerObservation } from "../observation.ts";
import { invokeTokenizer, WasmCapacityError, type TokenizerCounts } from "@gateway/plugin-engine";
import {
  isPlainTextChatRequest,
  retainInputEvidence,
  type StreamBillingEvidence,
  streamUsageForSettlement,
  usageTotalConflicts,
  TokenizerOutputCapture,
  type PlaintextStats,
} from "@gateway/ai";
import type { AttemptContext } from "../host.ts";
import { observedPromptCacheTokens } from "../usage.ts";
import { resolveTokenizerBinding } from "../../tokenizer-binding.ts";

function tokenizerBinding(context: AttemptContext) {
  return resolveTokenizerBinding(
    context.request.snap,
    context.candidate.route,
    context.prepared.resolvedProvider.name,
    context.prepared.upstreamProtocol,
  );
}

export function enableStreamTokenizer(context: AttemptContext, stats: PlaintextStats): void {
  const resolved = tokenizerBinding(context);
  if (
    resolved?.plugin &&
    (resolved.binding.mode === "shadow"
      ? context.request.deps.metrics.isAccessLogEnabled
      : context.request.deps.config.streamEstimatedSettlement !== false)
  )
    stats.capture = new TokenizerOutputCapture(context.prepared.upstreamProtocol ?? undefined);
}

const utf8Decoder = new TextDecoder();

function readPreparedBodyText(
  body: string | Uint8Array,
  isMultipartOp: boolean,
): string | undefined {
  if (typeof body === "string") return body;
  if (!isMultipartOp && body instanceof Uint8Array) return utf8Decoder.decode(body);
  return undefined;
}

export function estimateStreamTokens(
  context: AttemptContext,
  stats: PlaintextStats,
  evidence: StreamBillingEvidence,
  completed: boolean,
) {
  const { usage: observed, finalOutputUsage: finalOutput } = evidence;
  const resolved = tokenizerBinding(context);
  if (!resolved) return;
  const { binding, plugin, fallback } = resolved;
  const scope = completed ? "completed" : "interrupted";
  if (!plugin) {
    context.telemetry.noteTokenizer({
      plugin_id: binding.plugin_id,
      mode: binding.mode,
      scope,
      fallback,
    });
    return;
  }
  const shadow = binding.mode === "shadow";
  const { deps, billingAccount } = context.request;
  if (
    shadow
      ? !deps.metrics.isAccessLogEnabled
      : deps.config.streamEstimatedSettlement === false || stats.chunks === 0
  )
    return;
  const usable = streamUsageForSettlement(observed, finalOutput, completed);
  const requestText =
    shadow ||
    (context.prepared.inputMeasurement?.coverage === "complete" &&
      usable?.input_tokens === undefined)
      ? readPreparedBodyText(context.prepared.body, context.request.isMultipartOp)
      : undefined;
  const estimateInput = requestText !== undefined;
  const output =
    shadow || usable?.output_tokens === undefined ? stats.capture?.output() : undefined;
  const chatFinish = output?.length ? stats.capture?.chatFinishReasons() : undefined;
  const promptCache = observedPromptCacheTokens(usable);
  if (!estimateInput && !output?.length) return;
  const profile = plugin.manifest.tokenizer as Record<string, unknown>;
  const held = shadow ? context.accounting.heldLimits : undefined;
  const quote = shadow ? context.pricing.prepareShadowQuote?.() : undefined;
  const providerInput =
    completed && usable?.input_tokens !== undefined && promptCache !== undefined
      ? BigInt(usable.input_tokens) + promptCache
      : undefined;
  const providerOutput =
    finalOutput && usable?.output_tokens !== undefined ? BigInt(usable.output_tokens) : undefined;
  function validate(counts: TokenizerCounts): Partial<TokenizerObservation> {
    const { output_tokens } = counts;
    if (!completed) return { validation: "interrupted" };
    if (
      !requestText ||
      context.prepared.upstreamProtocol !== "chat" ||
      context.prepared.usageDialect !== "openai" ||
      context.prepared.resolvedProvider.kind !== "DECLARATIVE" ||
      !isPlainTextChatRequest(requestText, context.candidate.route.upstream_model) ||
      !stats.capture?.isPlainChat ||
      context.prepared.mergedOverrides.response_transforms.length > 0 ||
      !output ||
      output.length !== 1 ||
      output[0]?.kind !== "text" ||
      output[0].index !== 0 ||
      output[0].part !== 0 ||
      chatFinish?.length !== 1 ||
      chatFinish[0]?.index !== 0 ||
      !["stop", "length"].includes(chatFinish[0].reason) ||
      evidence.requiresReportedOutput ||
      BigInt(usable?.reasoning_tokens ?? "0") > 0n
    )
      return { validation: "unsupported" };
    if (!output_tokens) return { validation: "missing_count" };
    if (providerOutput !== undefined)
      return { validation: BigInt(output_tokens) === providerOutput ? "match" : "mismatch" };
    if (!usable || providerInput === undefined || usable.cached_input_tokens === undefined)
      return { validation: "incomplete_input" };
    if (evidence.reportedTotal !== undefined) return { validation: "conflict" };
    if (
      Object.keys(usable).some(
        (key) =>
          !["input_tokens", "cached_input_tokens", "reasoning_tokens", "requests"].includes(key),
      )
    )
      return { validation: "unsupported" };
    if (!deps.config.pluginSigningPublicKeyPem || !plugin?.signature)
      return { validation: "unverified" };
    if (
      BigInt(output_tokens) < BigInt(evidence.outputTokenFloor ?? "0") ||
      BigInt(output_tokens) < BigInt(observed?.output_tokens ?? "0")
    )
      return { validation: "below_floor" };
    const candidate = retainInputEvidence(usable, {
      ...usable,
      output_tokens: String(output_tokens),
    });
    if (usageTotalConflicts(candidate, undefined)) return { validation: "conflict" };
    try {
      return quote && held ? quote(candidate, held) : { validation: "unpriced" };
    } catch {
      return { validation: "unpriced" };
    }
  }
  const started = performance.now();
  const deadline = AbortSignal.timeout(shadow ? 2000 : 75);
  const cancel = AbortSignal.any([
    deadline,
    context.pluginSignal,
    deps.snapshot.pluginRevisionSignal(plugin.id),
  ]);
  const pending = invokeTokenizer(
    deps.getTokenizerExecutor?.() ?? null,
    plugin,
    {
      scope,
      ...(requestText !== undefined ? { request: requestText } : {}),
      ...(output?.length ? { output_sequences: output } : {}),
      ...(chatFinish?.length ? { chat_finish_reasons: chatFinish } : {}),
    },
    {
      signingKey: deps.config.pluginSigningPublicKeyPem,
      signal: cancel,
      tenantId: billingAccount.id,
    },
  ).then(
    (counts) => {
      const { input_tokens, output_tokens } = counts;
      context.telemetry.noteTokenizer({
        plugin_id: plugin.id,
        mode: binding.mode,
        scope,
        ...(input_tokens !== undefined ? { input_tokens } : {}),
        ...(output_tokens !== undefined ? { output_tokens } : {}),
        ...(providerInput !== undefined && { provider_total_input_tokens: String(providerInput) }),
        ...(providerOutput !== undefined && { provider_output_tokens: String(providerOutput) }),
        ...(shadow && {
          version: plugin.version,
          latency_us: Math.round((performance.now() - started) * 1000),
          ...(typeof profile.model_revision === "string" && {
            model_revision: profile.model_revision,
          }),
          ...(typeof profile.template_sha256 === "string" && {
            template_sha256: profile.template_sha256,
          }),
          ...(providerInput !== undefined &&
            input_tokens !== undefined && {
              input_delta_tokens: String(BigInt(input_tokens) - providerInput),
            }),
          ...(completed &&
            providerOutput !== undefined &&
            output_tokens !== undefined && {
              output_delta_tokens: String(BigInt(output_tokens) - providerOutput),
            }),
          ...validate(counts),
        }),
      });
      if (shadow) return;
      const estimated: TokenizerCounts = {};
      if (
        input_tokens !== undefined &&
        input_tokens > 0 &&
        promptCache !== undefined &&
        BigInt(input_tokens) >= promptCache
      )
        estimated.input_tokens = input_tokens;
      if (output_tokens !== undefined && output_tokens > 0) estimated.output_tokens = output_tokens;
      if (estimated.input_tokens === undefined && estimated.output_tokens === undefined) return;
      return {
        counts: estimated,
        audit: {
          plugin_id: plugin.id,
          version: plugin.version,
          hook: "count_tokens",
          action: "PASS" as const,
          rule_code: "tokenizer_estimate",
          latency_us: Math.round((performance.now() - started) * 1000),
        },
      };
    },
    (err: unknown) => {
      context.telemetry.noteTokenizer({
        plugin_id: plugin.id,
        mode: binding.mode,
        scope,
        fallback: deadline.aborted
          ? "deadline"
          : cancel.aborted
            ? "interrupted"
            : err instanceof WasmCapacityError
              ? "capacity"
              : "plugin_fault",
      });
      return undefined;
    },
  );
  if (shadow) {
    void pending.catch(() => undefined);
    return;
  }
  return pending;
}
