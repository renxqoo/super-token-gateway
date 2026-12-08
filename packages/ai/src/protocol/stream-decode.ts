import type { ModelError } from "../values/errors.ts";
import type { Protocol } from "../values/vocabulary.ts";
import type { SSEEvent } from "./sse.ts";
import type { StreamDelta } from "./stream-encode.ts";
import type { Completion } from "./response.ts";
import type { chatCitation } from "./response-citations.ts";
import type { PlaintextStats } from "./plaintext.ts";
import type { StreamUsage } from "./stream-usage.ts";
import type { ClosedStreamBlock, StreamConverter } from "./stream-convert.ts";
import type { ThinkingDisplay } from "./request.ts";

export type StreamNonTextOutput = { audio?: true; image?: true; other?: true };

export type DecodedStreamEvent = {
  terminal: boolean;
  hasSourceText: boolean;
  hasChatTool?: boolean;
  hasNativeReasoning?: boolean;
  addsThought: boolean;
  nonTextOutput?: StreamNonTextOutput;
  ignoreOutputUsage?: boolean;
  usageDelta?: boolean;
  finish?: Completion["finish"] | undefined;
  truncatedTools?: number[];
  closedBlock?: ClosedStreamBlock;
};

export type StreamDecoderContext = {
  readonly target: Protocol;
  readonly convert: boolean;
  readonly observed: PlaintextStats;
  readonly metering: StreamUsage;
  readonly converter: StreamConverter | undefined;
  readonly maxAggregate: number;
  readonly reasoningPath: readonly string[] | undefined;
  readonly thinkingDisplay: ThinkingDisplay | undefined;
};

export type StreamDecoder = {
  providerError(rawType: string, body: Record<string, unknown>): ModelError | undefined;
  decode(
    event: SSEEvent,
    body: Record<string, unknown>,
    rawType: string,
    trackSourceContent: boolean,
    pushDelta: (delta: StreamDelta) => void,
  ): DecodedStreamEvent;
  chatCitations(): ReturnType<typeof chatCitation>[] | undefined;
};
