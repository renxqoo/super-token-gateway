import {
  createStreamTextReview,
  type ReviewedOperation,
  type TextReviewDecision,
  type TextReviewSession,
} from "@gateway/ai";
import { GatewayError } from "@gateway/contracts";
import type { ModerationWebhookClient, PiiGuard, PiiGuardMode } from "@gateway/providers";

const STREAM_PII_HOLDBACK = 96;
const MAX_PEM_BUFFER_CHARS = 16_384;
const DEFAULT_MAX_MODERATION_BUFFER_BYTES = 8 * 1024 * 1024;
const PEM_BEGIN_RE = /-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----/g;
const PEM_END_RE = /-----END [A-Z0-9 ]{0,32}PRIVATE KEY-----/g;

export class PolicyBlockError extends GatewayError {
  constructor(status: number, code: string, message: string) {
    super(status, code, message);
    this.name = "PolicyBlockError";
  }
}

export type StreamPolicyConfig = {
  readonly protocol: ReviewedOperation;
  readonly piiGuard: PiiGuard;
  readonly piiMode: PiiGuardMode;
  readonly moderationWebhook: ModerationWebhookClient | null;
  readonly requestId: string;
  readonly organizationId: string;
  readonly modelPublicId: string;
  readonly chatReasoningPath?: readonly string[] | undefined;
  readonly maxBufferBytes?: number | undefined;
};

type PolicyReviewDecision = TextReviewDecision & {
  readonly blockError?: PolicyBlockError | undefined;
};

type PemSpan = {
  readonly start: number;
  readonly end: number | null;
};

export type StreamResponsePolicy = {
  readonly active: boolean;
  readonly hasPending: boolean;
  consumeChunk(chunk: Uint8Array, terminal: boolean): Promise<Uint8Array[]>;
  finalize(signal?: AbortSignal): Promise<Uint8Array[]>;
  cancelPending(): Promise<void>;
};

function findSafeCut(text: string, target: number): number {
  const minPos = Math.max(0, target - 48);
  for (let i = target; i > minPos; i--) {
    const ch = text[i - 1];
    if (ch !== undefined && /\s/.test(ch)) return i;
  }
  return target;
}

function collectPemSpans(text: string): PemSpan[] {
  const spans: PemSpan[] = [];
  PEM_BEGIN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PEM_BEGIN_RE.exec(text)) !== null) {
    const start = match.index;
    const afterBegin = start + match[0].length;
    const searchWindowEnd = Math.min(text.length, start + MAX_PEM_BUFFER_CHARS);
    PEM_END_RE.lastIndex = afterBegin;
    const endMatch = PEM_END_RE.exec(text.slice(0, searchWindowEnd));
    if (endMatch) {
      const end = endMatch.index + endMatch[0].length;
      spans.push({ start, end });
      PEM_BEGIN_RE.lastIndex = end;
    } else if (text.length - start < MAX_PEM_BUFFER_CHARS) {
      spans.push({ start, end: null });
      break;
    }
  }
  return spans;
}

function hasUnclosedPem(spans: readonly PemSpan[]): boolean {
  return spans.some((span) => span.end === null);
}

function adjustCutForPemSpans(cut: number, spans: readonly PemSpan[]): number {
  for (const span of spans) {
    if (span.end === null) {
      if (cut > span.start) return span.start;
      break;
    }
    if (cut > span.start && cut < span.end) {
      return span.end;
    }
  }
  return cut;
}

export function createStreamResponsePolicy(config: StreamPolicyConfig): StreamResponsePolicy {
  const piiEnabled = config.piiMode !== "off";
  const moderationEnabled = config.moderationWebhook !== null;
  const active = piiEnabled || moderationEnabled;
  if (!active) {
    return {
      active: false,
      hasPending: false,
      consumeChunk: async (chunk) => [chunk],
      finalize: async () => [],
      cancelPending: async () => undefined,
    };
  }

  const maxBufferBytes = config.maxBufferBytes ?? DEFAULT_MAX_MODERATION_BUFFER_BYTES;
  let activeSignal: AbortSignal | undefined;
  let lastBlockError: PolicyBlockError | null = null;
  let totalPendingChars = 0;
  let totalPendingBytes = 0;
  const bufferedOutputChunks: Uint8Array[] = [];
  let bufferedOutputBytes = 0;

  const assertBufferBudget = (): void => {
    if (totalPendingBytes + bufferedOutputBytes > maxBufferBytes) {
      throw new GatewayError(
        502,
        "stream_interrupted",
        "Moderated stream exceeds configured size limit",
      );
    }
  };

  const openSession = (): TextReviewSession<PolicyReviewDecision> => {
    let pendingText = "";
    let sessionPendingBytes = 0;
    let sessionBlock: PolicyBlockError | null = null;

    const inspectPii = (text: string): { blocked: boolean; text: string } => {
      if (!piiEnabled || text.length === 0) return { blocked: false, text };
      const checked = config.piiGuard.inspect(text);
      if (checked.action === "blocked") {
        sessionBlock = new PolicyBlockError(
          400,
          "content_blocked",
          `Response blocked by PII guard policy (${checked.findings[0]?.rule ?? "pii_detected"})`,
        );
        lastBlockError = sessionBlock;
        return { blocked: true, text: "" };
      }
      return { blocked: false, text: checked.text };
    };

    return {
      async push(text: string) {
        if (sessionBlock) return { emit: "", blocked: true };
        if (moderationEnabled) {
          const addedBytes = Buffer.byteLength(text);
          pendingText += text;
          sessionPendingBytes += addedBytes;
          totalPendingChars += text.length;
          totalPendingBytes += addedBytes;
          assertBufferBudget();
          return { emit: "", blocked: false };
        }
        pendingText += text;
        totalPendingChars += text.length;
        if (pendingText.length > STREAM_PII_HOLDBACK) {
          const spans = collectPemSpans(pendingText);
          if (!hasUnclosedPem(spans)) {
            const rawCut = findSafeCut(pendingText, pendingText.length - STREAM_PII_HOLDBACK);
            const cut = adjustCutForPemSpans(rawCut, spans);
            if (cut > 0) {
              const head = pendingText.slice(0, cut);
              pendingText = pendingText.slice(cut);
              totalPendingChars = Math.max(0, totalPendingChars - head.length);
              const res = inspectPii(head);
              if (res.blocked) return { emit: "", blocked: true };
              return { emit: res.text, blocked: false };
            }
          }
        }
        return { emit: "", blocked: false };
      },

      async finalize(): Promise<PolicyReviewDecision> {
        if (sessionBlock) {
          return { blocked: true, emit: "", audit: [], blockError: sessionBlock };
        }
        const tail = pendingText;
        pendingText = "";
        totalPendingChars = Math.max(0, totalPendingChars - tail.length);
        totalPendingBytes = Math.max(0, totalPendingBytes - sessionPendingBytes);
        sessionPendingBytes = 0;

        let finalEmit = "";
        if (tail.length > 0) {
          const res = inspectPii(tail);
          if (res.blocked) {
            return { blocked: true, emit: "", audit: [], blockError: sessionBlock ?? undefined };
          }
          finalEmit = res.text;
        }
        if (config.moderationWebhook && finalEmit.length > 0) {
          const decision = await config.moderationWebhook.check(
            {
              request_id: config.requestId,
              stage: "response",
              model: config.modelPublicId,
              operation: config.protocol,
              organization_id: config.organizationId,
              text: finalEmit,
            },
            activeSignal,
          );
          if (decision.action === "block") {
            sessionBlock = new PolicyBlockError(
              decision.http_status,
              decision.rule_code,
              decision.message,
            );
            lastBlockError = sessionBlock;
            return { blocked: true, emit: "", audit: [], blockError: sessionBlock };
          }
          if (decision.action === "redact") {
            finalEmit = decision.text;
          }
        }
        return { blocked: false, emit: finalEmit, audit: [] };
      },

      isBlocked() {
        return sessionBlock !== null;
      },

      async cancelPending() {
        totalPendingChars = Math.max(0, totalPendingChars - pendingText.length);
        totalPendingBytes = Math.max(0, totalPendingBytes - sessionPendingBytes);
        pendingText = "";
        sessionPendingBytes = 0;
      },

      preservesTextPositions() {
        return !piiEnabled && !moderationEnabled;
      },
    };
  };

  const review = createStreamTextReview(config.protocol, openSession, {
    requestId: config.requestId,
    model: config.modelPublicId,
    reasoningPath: config.chatReasoningPath,
  });

  const requireBlockError = (): PolicyBlockError =>
    lastBlockError ??
    new PolicyBlockError(400, "content_blocked", "Response blocked by content policy");

  return {
    active: true,
    get hasPending() {
      return totalPendingChars > 0 || bufferedOutputChunks.length > 0;
    },

    async consumeChunk(chunk: Uint8Array, terminal: boolean): Promise<Uint8Array[]> {
      const res = await review.consume(chunk, terminal);
      if (res.blocked) throw requireBlockError();
      if (moderationEnabled) {
        for (const frame of res.output) {
          bufferedOutputBytes += frame.chunk.byteLength;
          assertBufferBudget();
          bufferedOutputChunks.push(frame.chunk);
        }
        return [];
      }
      return res.output.map((frame) => frame.chunk);
    },

    async finalize(signal?: AbortSignal): Promise<Uint8Array[]> {
      activeSignal = signal;
      const decision = await review.finalize();
      if (decision.blocked) {
        bufferedOutputChunks.length = 0;
        bufferedOutputBytes = 0;
        throw decision.blockError ?? requireBlockError();
      }
      const flushed = [...bufferedOutputChunks, ...review.prepareTerminal()];
      bufferedOutputChunks.length = 0;
      bufferedOutputBytes = 0;
      return flushed;
    },

    async cancelPending(): Promise<void> {
      bufferedOutputChunks.length = 0;
      bufferedOutputBytes = 0;
      await review.cancelPending();
    },
  };
}
