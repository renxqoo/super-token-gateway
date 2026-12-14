import { ModelError, object, providerObject } from "../values/errors.ts";
import type { Protocol, Usage, UsageDialect } from "../values/vocabulary.ts";
import { copyExact, parseProviderJson, stringifyExact } from "../protocol/json.ts";
import type { ThinkingDisplay } from "../protocol/request.ts";
import type { ResponsesToolBindings } from "../protocol/responses-tools.ts";
import type { SSEEvent } from "../protocol/sse.ts";
import { isNamedStreamFailure } from "../protocol/finish.ts";
import { StreamTranslator } from "../protocol/stream.ts";
import type { StreamNonTextOutput } from "../protocol/stream-decode.ts";
import { clearStreamMediaUsage } from "../protocol/stream-usage.ts";
import { cacheWriteUsage, clearCacheWriteUsage, validateUsageObject } from "../protocol/usage.ts";
import {
  hasPositivePromptCache,
  observedOutputUsageFloor,
  streamUsageForSettlement,
  withoutOutputUsage,
} from "../protocol/usage-input.ts";
import {
  evaluateErrorRules,
  classifyProviderResponseError,
  mergeUsageSources,
  mergeUsageWithAliases,
  type MatchedProviderError,
  UpstreamStreamError,
} from "./declarative.ts";
import type { MergedProviderOverrides } from "./request-config.ts";

export type StreamBillingEvidence = {
  finalInputUsage?: boolean;
  canOmitChatUsage?: boolean;
  usage: Usage | undefined;
  finalOutputUsage: boolean;
  requiresReportedOutput?: true;
  outputTokenFloor?: string | undefined;
  reportedTotal?: string | undefined;
  validateUsage?: (usage: Usage | undefined) => void;
};

export type ProviderStreamFrame = ReturnType<StreamTranslator["consume"]>;

export type ProviderStreamOptions = {
  source: Protocol;
  target: Protocol;
  usageDialect: UsageDialect;
  model: string;
  overrides: MergedProviderOverrides;
  upstreamStatus: number;
  eagerInputTools?: ReadonlySet<string> | undefined;
  responsesToolBindings?: ResponsesToolBindings | undefined;
  thinkingDisplay?: ThinkingDisplay | undefined;
  includeChatUsage: boolean;
  pluginUsage: boolean;
  observeTerminalUsageError?: (error: ModelError) => void;
  observeResponse?: (
    body: Record<string, unknown> | undefined,
    event: string,
    error?: MatchedProviderError,
  ) => void;
};

export type ProviderStream = ReturnType<typeof createProviderStream>;

type StreamAliasedUsage = {
  usage: Usage | undefined;
  lastOutput: string | undefined;
  lastChatOutput: string | undefined;
  finalOutputUsage: boolean;
  latestFinalOutput: { source: "native" | "alias" | "both"; count: string } | undefined;
  inlineChatOutputUsage: boolean;
  finalInputUsage: boolean;
};

function mergeStreamUsageAliases(
  previous: StreamAliasedUsage | undefined,
  reported: Usage | undefined,
  frame: {
    replaceInputUsage?: true;
    outputUsageBoundary?: "replace" | "ignore";
    nonTextOutput?: StreamNonTextOutput;
    finalUsageFrame?: true;
    inlineChatUsageFrame?: true;
  },
  nativeFinalOutput: string | undefined,
  nativeHasPromptCache: boolean,
  chatSample?: { nativeOutput: string | undefined },
): StreamAliasedUsage | undefined {
  if (
    !reported &&
    !previous &&
    nativeFinalOutput === undefined &&
    chatSample?.nativeOutput === undefined
  )
    return undefined;
  const priorUsage = previous?.usage;
  if (frame.replaceInputUsage && priorUsage) {
    delete priorUsage.input_tokens;
    delete priorUsage.cached_input_tokens;
  }
  const boundary = frame.outputUsageBoundary;
  if (boundary === "replace" && priorUsage) {
    delete priorUsage.output_tokens;
    delete priorUsage.reasoning_tokens;
    clearStreamMediaUsage(priorUsage, frame.nonTextOutput);
  }
  const output = boundary === "ignore" ? undefined : reported?.output_tokens;
  if (
    reported?.input_tokens === "0" &&
    !nativeHasPromptCache &&
    !hasPositivePromptCache({ ...priorUsage, ...reported }) &&
    !frame.finalUsageFrame &&
    !frame.inlineChatUsageFrame
  )
    delete reported.input_tokens;
  if (
    frame.finalUsageFrame &&
    priorUsage?.input_tokens === "0" &&
    !nativeHasPromptCache &&
    !hasPositivePromptCache({ ...priorUsage, ...reported }) &&
    !previous?.finalInputUsage &&
    reported?.input_tokens === undefined
  )
    delete priorUsage.input_tokens;
  let lastChatOutput = previous?.lastChatOutput;
  if (chatSample) {
    const { nativeOutput } = chatSample;
    if (nativeOutput !== undefined && output !== undefined && nativeOutput !== output)
      throw new ModelError(502, "usage_alias_conflict", "Provider Chat output counts disagree");
    const sample = nativeOutput ?? output;
    if (sample !== undefined) {
      if (lastChatOutput !== undefined && BigInt(sample) < BigInt(lastChatOutput))
        throw new ModelError(
          502,
          "usage_alias_conflict",
          "Provider cumulative Chat output usage regressed",
        );
      lastChatOutput = sample;
    }
  }
  const lastOutput = previous?.lastOutput;
  if (output !== undefined && lastOutput !== undefined && BigInt(output) < BigInt(lastOutput))
    throw new ModelError(
      502,
      "usage_alias_conflict",
      "Provider cumulative alias output usage regressed",
    );
  const aliasFinalOutput = frame.finalUsageFrame ? output : undefined;
  if (
    nativeFinalOutput !== undefined &&
    aliasFinalOutput !== undefined &&
    nativeFinalOutput !== aliasFinalOutput
  ) {
    throw new ModelError(502, "usage_alias_conflict", "Provider final output counts disagree");
  }
  const count = nativeFinalOutput ?? aliasFinalOutput;
  const last = previous?.latestFinalOutput;
  let latestFinalOutput = boundary === undefined ? last : undefined;
  if (count !== undefined) {
    const source =
      nativeFinalOutput === undefined
        ? "alias"
        : aliasFinalOutput === undefined
          ? "native"
          : "both";
    if (
      last &&
      (source !== "native" || last.source !== "native") &&
      BigInt(count) < BigInt(last.count)
    ) {
      throw new ModelError(
        502,
        "usage_alias_conflict",
        "Provider cumulative final output regressed",
      );
    }
    latestFinalOutput = { source, count };
  }
  if (output !== undefined && priorUsage) delete priorUsage.output_tokens;
  const usage = mergeUsageSources(priorUsage, reported);
  if (boundary === "ignore" && usage) {
    delete usage.output_tokens;
    delete usage.reasoning_tokens;
  }
  return {
    usage,
    lastOutput: output ?? lastOutput,
    lastChatOutput,
    latestFinalOutput,
    finalOutputUsage: Boolean(
      (frame.finalUsageFrame && output !== undefined) ||
      (boundary === undefined && previous?.finalOutputUsage),
    ),
    inlineChatOutputUsage: Boolean(
      (frame.inlineChatUsageFrame && output !== undefined) ||
      (boundary === undefined && previous?.inlineChatOutputUsage),
    ),
    finalInputUsage: Boolean(
      (!frame.replaceInputUsage && previous?.finalInputUsage) ||
      (frame.finalUsageFrame && reported?.input_tokens !== undefined),
    ),
  };
}

function preferFinalOutput(
  usage: Usage | undefined,
  finalOutputUsage: boolean,
  otherFinalOutput: string | undefined,
): Usage | undefined {
  if (
    !usage ||
    finalOutputUsage ||
    otherFinalOutput === undefined ||
    usage.output_tokens === undefined
  )
    return streamUsageForSettlement(usage, finalOutputUsage);
  if (BigInt(usage.output_tokens) > BigInt(otherFinalOutput))
    throw new ModelError(502, "usage_alias_conflict", "Final usage is below observed output usage");
  return withoutOutputUsage(usage);
}

function streamOutputEvidence(
  translator: StreamTranslator,
  usage: Usage | undefined,
  finalOutputUsage: boolean,
  outputTokenFloor: string | undefined,
): StreamBillingEvidence {
  const unmeteredNonText = translator.hasUnmeteredNonTextOutput(usage);
  if (
    finalOutputUsage &&
    usage?.output_tokens === "0" &&
    (unmeteredNonText || translator.observedOutput.chunks > 0)
  )
    throw new ModelError(
      502,
      "usage_alias_conflict",
      "Final zero usage conflicts with streamed output",
    );
  return {
    usage,
    finalOutputUsage,
    outputTokenFloor,
    ...(unmeteredNonText && !finalOutputUsage ? { requiresReportedOutput: true } : {}),
  };
}

function readNativeBillingEvidence(
  translator: StreamTranslator,
  aliases: StreamAliasedUsage | undefined,
): StreamBillingEvidence {
  const native = translator.settlementEvidence;
  const nativeFinal =
    native.finality !== undefined && aliases?.latestFinalOutput?.source !== "alias";
  const aliasesFinal = Boolean(
    (aliases?.finalOutputUsage && aliases.latestFinalOutput?.source !== "native") ||
    (translator.source === "chat" &&
      translator.terminal &&
      native.finality !== "explicit" &&
      aliases?.inlineChatOutputUsage),
  );
  const observed = mergeUsageSources(
    preferFinalOutput(
      native.usage,
      nativeFinal,
      aliasesFinal ? aliases?.usage?.output_tokens : undefined,
    ),
    preferFinalOutput(
      aliases?.usage,
      aliasesFinal,
      nativeFinal ? native.usage?.output_tokens : undefined,
    ),
  );
  const reportedFinalOutput = nativeFinal || aliasesFinal;
  const inputForCompletion = streamUsageForSettlement(
    observed,
    reportedFinalOutput,
    translator.protocolComplete,
  );
  const completed = translator.completeFinalUsage(inputForCompletion);
  const usage = completed === inputForCompletion ? observed : completed;
  const finalOutputUsage =
    reportedFinalOutput || completed?.output_tokens !== inputForCompletion?.output_tokens;
  const nativeFloor = native.outputTokenFloor;
  const aliasFloor = aliases?.lastOutput;
  let outputTokenFloor =
    aliasFloor === undefined ||
    (nativeFloor !== undefined && BigInt(nativeFloor) >= BigInt(aliasFloor))
      ? nativeFloor
      : aliasFloor;
  const observedFloor = usage ? observedOutputUsageFloor(usage) : 0n;
  if (observedFloor > BigInt(outputTokenFloor ?? "0")) outputTokenFloor = observedFloor.toString();
  if (
    finalOutputUsage &&
    usage?.output_tokens !== undefined &&
    outputTokenFloor !== undefined &&
    BigInt(usage.output_tokens) < BigInt(outputTokenFloor)
  )
    throw new ModelError(502, "usage_alias_conflict", "Final usage is below observed output usage");
  const validateUsage = (usage: Usage | undefined) => translator.assertUsageTotal(usage);
  validateUsage(usage && !finalOutputUsage ? withoutOutputUsage(usage) : usage);
  return {
    ...streamOutputEvidence(translator, usage, finalOutputUsage, outputTokenFloor),
    finalInputUsage: native.finalInputUsage,
    canOmitChatUsage: native.canOmitChatUsage,
    reportedTotal: native.reportedTotal,
    validateUsage,
  };
}

function createPluginStreamUsage(translator: StreamTranslator) {
  let usage: Usage | undefined;
  let finalOutput = false;
  let lastReportedOutput: string | undefined;
  return {
    resetOutput(nonText: StreamNonTextOutput | undefined): void {
      if (!usage) return;
      delete usage.output_tokens;
      delete usage.reasoning_tokens;
      clearStreamMediaUsage(usage, nonText);
      finalOutput = false;
    },
    report(reported: unknown, done: boolean): void {
      if (reported !== undefined) {
        const validated = validateUsageObject(reported);
        if (validated.cache_write_tokens !== undefined && usage) {
          delete usage.cache_write_5m_tokens;
          delete usage.cache_write_1h_tokens;
        }
        const merged = { ...usage, ...validated };
        if (
          merged.input_tokens === "0" &&
          !hasPositivePromptCache(merged) &&
          !(done && validated.input_tokens === "0")
        ) {
          if (usage?.input_tokens && usage.input_tokens !== "0")
            merged.input_tokens = usage.input_tokens;
          else delete merged.input_tokens;
        }
        if (validated.output_tokens !== undefined) {
          if (
            lastReportedOutput !== undefined &&
            BigInt(validated.output_tokens) < BigInt(lastReportedOutput)
          )
            throw new ModelError(
              502,
              "usage_alias_conflict",
              "Provider cumulative plugin output usage regressed",
            );
          lastReportedOutput = validated.output_tokens;
        }
        usage = validateUsageObject(merged);
      }
      if (done) finalOutput = usage?.output_tokens !== undefined;
    },
    evidence(): StreamBillingEvidence {
      return streamOutputEvidence(
        translator,
        streamUsageForSettlement(usage, finalOutput),
        finalOutput,
        lastReportedOutput,
      );
    },
  };
}

function pluginChunkEvent(protocol: Protocol, chunk: Record<string, unknown>): SSEEvent {
  const name =
    (protocol === "messages" || protocol === "responses") && typeof chunk.type === "string"
      ? chunk.type
      : undefined;
  const data = stringifyExact(chunk);
  return {
    event: name ?? "message",
    data,
    id: "",
    wire: `${name ? `event: ${name}\n` : ""}data: ${data}\n\n`,
  };
}

const clientUsageDialect: Record<Protocol, UsageDialect> = {
  chat: "openai",
  responses: "openai",
  messages: "anthropic",
  gemini: "gemini",
};

const doneEvent: SSEEvent = { event: "message", data: "[DONE]", id: "", wire: "data: [DONE]\n\n" };

export function parseProviderSseObject(event: SSEEvent): Record<string, unknown> | undefined {
  try {
    return providerObject(parseProviderJson(event.data));
  } catch (error) {
    if (!isNamedStreamFailure(event.event)) throw error;
  }
}

export function createProviderStream(options: ProviderStreamOptions) {
  const { overrides, upstreamStatus, pluginUsage } = options;
  const translator = new StreamTranslator(
    options.source,
    options.target,
    pluginUsage ? clientUsageDialect[options.target] : options.usageDialect,
    options.model,
    {
      cachePartition: overrides.usage_cache_partition,
      reasoningPath: overrides.chatReasoningPath,
      eagerInputTools: options.eagerInputTools,
      responsesToolBindings: options.responsesToolBindings,
      thinkingDisplay: options.thinkingDisplay,
      includeChatUsage: options.includeChatUsage,
      meterFrames: !pluginUsage,
      strictTrailers: pluginUsage,
    },
  );
  const errorRules = pluginUsage ? [] : overrides.error_rules;
  const usageAliases = pluginUsage ? [] : overrides.usage_aliases;
  const plugin = pluginUsage ? createPluginStreamUsage(translator) : undefined;
  let pluginDone = false;
  let hasTargetOutput = false;
  let aliases: StreamAliasedUsage | undefined;
  let failedFrame: Record<string, unknown> | undefined;

  function translate(
    event: SSEEvent,
    trackSourceContent: boolean,
    parsedBody: Record<string, unknown> | undefined,
  ): ProviderStreamFrame {
    const observe = options.observeResponse;
    const eventName =
      event.data === "[DONE]" && !isNamedStreamFailure(event.event) ? "[DONE]" : event.event;
    if (observe && (!event.data || event.data === "[DONE]")) observe(undefined, eventName);
    if (
      (!errorRules.length &&
        !usageAliases.length &&
        !isNamedStreamFailure(event.event) &&
        !event.data.includes('"error"') &&
        !event.data.includes('"response.failed"')) ||
      !event.data ||
      event.data === "[DONE]"
    ) {
      if (observe && event.data && event.data !== "[DONE]") {
        if (isNamedStreamFailure(event.event)) {
          parsedBody ??= parseProviderSseObject(event);
        } else if (!translator.terminal || translator.source === "gemini") {
          parsedBody ??= object(parseProviderJson(event.data));
        }
        observe(parsedBody, eventName);
      }
      return translator.consume(
        event,
        trackSourceContent,
        parsedBody,
        aliases?.finalOutputUsage === true,
      );
    }
    const providerBody = parsedBody ?? parseProviderSseObject(event);
    if (!providerBody) {
      observe?.(undefined, eventName);
      return translator.consume(event, trackSourceContent);
    }
    const error =
      evaluateErrorRules(upstreamStatus, providerBody, errorRules) ??
      classifyProviderResponseError(upstreamStatus, providerBody, event.event);
    observe?.(providerBody, eventName, error ?? undefined);
    if (error) {
      failedFrame = providerBody;
      throw new UpstreamStreamError(error, "Upstream stream error");
    }
    const reportChatOutputSample = translator.source === "chat" && usageAliases.length > 0;
    let reported: Usage | undefined;
    let aliasFailure: { error: unknown } | undefined;
    if (!translator.terminalChatUsageError) {
      try {
        reported = mergeUsageWithAliases(undefined, providerBody, usageAliases);
      } catch (error) {
        if (translator.source !== "chat") throw error;
        aliasFailure = { error };
      }
    }
    const aliasedCacheWrites = cacheWriteUsage(reported);
    if (aliasedCacheWrites && reported) clearCacheWriteUsage(reported);
    const frame = translator.consume(
      event,
      trackSourceContent,
      usageAliases.length > 0 ? copyExact(providerBody, { ...providerBody }) : providerBody,
      false,
      reportChatOutputSample,
      aliasedCacheWrites,
      reported,
    );
    const aliasError = aliasFailure;
    translator.observeTerminalChatUsage(() => {
      if (aliasError) throw aliasError.error;
      if (usageAliases.length > 0)
        aliases = mergeStreamUsageAliases(
          aliases,
          reported && Object.keys(reported).length ? reported : undefined,
          frame,
          frame.finalOutputUsageFrame ? translator.usage?.output_tokens : undefined,
          hasPositivePromptCache(translator.usage),
          reportChatOutputSample ? { nativeOutput: frame.chatOutputSample } : undefined,
        );
    });
    return frame;
  }

  function consume(
    event: SSEEvent,
    trackSourceContent: boolean,
    parsedBody?: Record<string, unknown>,
  ): ProviderStreamFrame {
    const previousUsageError = translator.terminalChatUsageError;
    const frame = translate(event, trackSourceContent, parsedBody);
    const usageError = translator.terminalChatUsageError;
    if (usageError) {
      if (usageError !== previousUsageError) options.observeTerminalUsageError?.(usageError);
      return { chunks: [], terminal: frame.terminal };
    }
    if (frame.hasTargetContent) hasTargetOutput = true;
    if (frame.hasNewOutput) plugin?.resetOutput(frame.nonTextOutput);
    return frame;
  }

  function assertPluginComplete(): void {
    if (plugin && !pluginDone)
      throw new ModelError(
        502,
        "stream_interrupted",
        "Provider plugin ended without reporting completion",
      );
  }

  return {
    observedOutput: translator.observedOutput,
    targetOutput: translator.targetOutput,
    get hasTargetOutput() {
      return (
        hasTargetOutput ||
        (translator.targetOutput !== translator.observedOutput &&
          translator.targetOutput.chunks > 0)
      );
    },
    get terminal(): boolean {
      return translator.terminal;
    },
    get protocolComplete(): boolean {
      return translator.protocolComplete && (!plugin || pluginDone);
    },
    get holdTerminal(): boolean {
      return translator.holdTerminal;
    },
    get pluginDone(): boolean {
      return pluginDone;
    },
    get failed(): boolean {
      return translator.failed;
    },
    get failedFrame(): Record<string, unknown> | undefined {
      return failedFrame;
    },
    consume,
    consumePluginChunk(chunk: Record<string, unknown>, trackSourceContent: boolean) {
      return consume(pluginChunkEvent(options.target, chunk), trackSourceContent, chunk);
    },
    reportPluginUsage(usage: unknown, done: boolean): ProviderStreamFrame | undefined {
      plugin?.report(usage, done);
      pluginDone ||= done;
      if (!done || options.target !== "chat" || translator.terminal) return undefined;
      return consume(doneEvent, false);
    },
    assertComplete(): void {
      assertPluginComplete();
      translator.assertComplete();
    },
    billingEvidence(): StreamBillingEvidence {
      return plugin ? plugin.evidence() : readNativeBillingEvidence(translator, aliases);
    },
    finalize(usage: Usage | undefined): Uint8Array[] {
      assertPluginComplete();
      return translator.finalize(usage);
    },
  };
}
