import type { Usage } from "@gateway/kernel";
import { invokeTokenizer, WasmCapacityError, type TokenizerCounts } from "@gateway/plugin-engine";
import { TokenizerOutputCapture, type PlaintextStats } from "@gateway/protocol";
import type { AttemptResponse } from "./attempt-response.ts";
import { observedPromptCacheTokens, streamUsageForSettlement } from "./usage.ts";

function tokenizerBinding(context: AttemptResponse) {
  const binding = context.candidate.route.adapter_overrides?.tokenizer;
  if (!binding) return;
  const { snap } = context.request;
  const plugin = snap.plugins.get(binding.plugin_id);
  if (!plugin?.enabled || plugin.capability !== "TOKENIZER" || snap.revokedPlugins.has(plugin.id))
    return { binding, fallback: "revision_unavailable" as const };
  const profile = plugin.manifest.tokenizer as Record<string, unknown> | undefined;
  if (
    !profile ||
    profile.provider !== context.prepared.resolvedProvider.name ||
    profile.upstream_model !== context.candidate.route.upstream_model ||
    profile.protocol !== context.prepared.upstreamProtocol
  )
    return { binding, fallback: "profile_mismatch" as const };
  return { binding, plugin };
}

export function enableStreamTokenizer(context: AttemptResponse, stats: PlaintextStats): void {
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
  context: AttemptResponse,
  stats: PlaintextStats,
  observed: Usage | undefined,
  finalOutput: boolean,
  completed: boolean,
) {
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
  const usable = streamUsageForSettlement(observed, finalOutput);
  const requestText =
    shadow || usable?.input_tokens === undefined
      ? readPreparedBodyText(context.prepared.body, context.request.isMultipartOp)
      : undefined;
  const estimateInput = requestText !== undefined;
  const output =
    shadow || usable?.output_tokens === undefined ? stats.capture?.output() : undefined;
  const chatFinish = output?.length ? stats.capture?.chatFinishReasons() : undefined;
  const promptCache = observedPromptCacheTokens(usable);
  if (!estimateInput && !output?.length) return;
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
        ...(completed && usable?.input_tokens !== undefined && promptCache !== undefined
          ? { provider_total_input_tokens: (BigInt(usable.input_tokens) + promptCache).toString() }
          : {}),
        ...(finalOutput && usable?.output_tokens !== undefined
          ? { provider_output_tokens: usable.output_tokens }
          : {}),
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
