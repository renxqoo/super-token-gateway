import { ModelError } from "../values/errors.ts";
import type { Operation, UsageDialect } from "../values/vocabulary.ts";
import { hasChoiceFinishReason, isNamedStreamFailure } from "../protocol/finish.ts";
import { observeCompletionsPlaintext, type PlaintextStats } from "../protocol/plaintext.ts";
import type { SSEEvent } from "../protocol/sse.ts";
import {
  evaluateErrorRules,
  classifyProviderResponseError,
  matchesMediaStreamTerminal,
  type MatchedProviderError,
  UpstreamStreamError,
} from "./declarative.ts";
import { createProviderMediaStream } from "./media.ts";
import { parseProviderSseObject } from "./stream.ts";
import { safeProviderIdentifier } from "./response-observation.ts";
import type { MergedProviderOverrides } from "./request-config.ts";

export type RelayedFrame = {
  parsed: Record<string, unknown> | undefined;
  hold: boolean;
  businessOutput: boolean;
};

export type ProviderRelayStream = ReturnType<typeof createProviderRelayStream>;

export function createProviderRelayStream(
  operation: Operation,
  usageDialect: UsageDialect,
  overrides: MergedProviderOverrides,
  upstreamStatus: number,
  observeResponse?: (
    body: Record<string, unknown> | undefined,
    event: string,
    error?: MatchedProviderError,
  ) => void,
) {
  const media = createProviderMediaStream(operation, usageDialect, overrides);
  const { error_rules: errorRules, media_stream_terminal: mediaTerminal } = overrides;
  const outputStats: PlaintextStats = { asciiChars: 0, nonAsciiChars: 0, chunks: 0 };
  let terminal = false;
  let terminalEvent: string | undefined;
  let holding = false;
  let sawDone = false;
  let failedFrame: Record<string, unknown> | undefined;

  function parseFrame(event: SSEEvent): Record<string, unknown> {
    const parsed = parseProviderSseObject(event);
    const providerError =
      evaluateErrorRules(upstreamStatus, parsed, errorRules) ??
      classifyProviderResponseError(upstreamStatus, parsed, event.event);
    observeResponse?.(parsed, event.event, providerError ?? undefined);
    if (
      !parsed ||
      providerError ||
      isNamedStreamFailure(event.event) ||
      isNamedStreamFailure(parsed.type) ||
      parsed.error
    ) {
      failedFrame = parsed;
      if (providerError)
        throw new UpstreamStreamError(providerError, "Upstream reported a media stream error");
      throw new ModelError(502, "upstream_stream_error", "Upstream reported a media stream error");
    }
    return parsed;
  }

  return {
    media,
    outputStats,
    get terminal() {
      return terminal;
    },
    get terminalEvent() {
      return terminalEvent;
    },
    get failedFrame() {
      return failedFrame;
    },
    observe(event: SSEEvent): RelayedFrame {
      if (event.data && sawDone) {
        throw new ModelError(
          502,
          "unexpected_trailing_event",
          "Upstream sent media data after terminal completion",
        );
      }
      if (isNamedStreamFailure(event.event) && !event.data.trimStart().startsWith("{")) {
        observeResponse?.(undefined, event.event);
        throw new ModelError(
          502,
          "upstream_stream_error",
          "Upstream reported a media stream error",
        );
      }
      const namedTerminal = matchesMediaStreamTerminal(mediaTerminal, event.event);
      let parsed: Record<string, unknown> | undefined;
      if (event.data === "[DONE]") {
        observeResponse?.(undefined, "[DONE]");
        terminal = true;
        sawDone = true;
      } else if (event.data && (!namedTerminal || event.data.trimStart().startsWith("{"))) {
        parsed = parseFrame(event);
      }
      const before = outputStats.chunks;
      if (parsed && operation === "completions") observeCompletionsPlaintext(outputStats, parsed);
      const { completed, imageResult, businessOutput } = media.observe(event, parsed);
      terminal ||= completed;
      if (completed)
        terminalEvent ??= safeProviderIdentifier(
          namedTerminal || event.event !== "message" ? event.event : parsed?.type,
        );
      holding ||=
        terminal ||
        imageResult ||
        (operation === "completions" && !!parsed && hasChoiceFinishReason(parsed));
      return {
        parsed,
        hold: holding,
        businessOutput: businessOutput || outputStats.chunks > before,
      };
    },
    assertComplete(incompleteFrame: boolean): void {
      if (
        operation === "completions" &&
        outputStats.chunks > 0 &&
        media.usage?.output_tokens === "0"
      ) {
        throw new ModelError(
          502,
          "usage_alias_conflict",
          "Final zero usage conflicts with streamed output",
        );
      }
      if (!terminal || incompleteFrame) {
        throw new ModelError(
          502,
          "stream_interrupted",
          "Media stream ended without a complete terminal event",
        );
      }
    },
  };
}
