import {
  createStreamTextReview,
  type TextReviewDecision,
  type TextReviewSession,
} from "@gateway/ai";
import type { Protocol } from "@gateway/ai/values";
import { GatewayError } from "@gateway/contracts";
import type { ModerationWebhookClient, PiiGuard, PiiGuardMode } from "@gateway/providers";

const STREAM_PII_HOLDBACK = 96;
const MAX_PEM_BUFFER_CHARS = 16_384;

export class PolicyBlockError extends GatewayError {
  constructor(status: number, code: string, message: string) {
    super(status, code, message);
    this.name = "PolicyBlockError";
  }
}

export type StreamPolicyConfig = {
  readonly protocol: Protocol;
  readonly piiGuard: PiiGuard;
  readonly piiMode: PiiGuardMode;
  readonly moderationWebhook: ModerationWebhookClient | null;
  readonly requestId: string;
  readonly organizationId: string;
  readonly modelPublicId: string;
  readonly chatReasoningPath?: readonly string[] | undefined;
};

type PolicyReviewDecision = TextReviewDecision & {
  readonly blockError?: PolicyBlockError | undefined;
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

function hasUnclosedPem(text: string): boolean {
  const beginIdx = text.lastIndexOf("-----BEGIN ");
  if (beginIdx === -1) return false;
  return (
    text.indexOf("-----END ", beginIdx) === -1 && text.length - beginIdx < MAX_PEM_BUFFER_CHARS
  );
}

export function createStreamResponsePolicy(config: StreamPolicyConfig): StreamResponsePolicy {
  const piiEnabled = config.piiMode !== "off";
  const active = piiEnabled || config.moderationWebhook !== null;
  if (!active) {
    return {
      active: false,
      hasPending: false,
      consumeChunk: async (chunk) => [chunk],
      finalize: async () => [],
      cancelPending: async () => undefined,
    };
  }

  let activeSignal: AbortSignal | undefined;
  let lastBlockError: PolicyBlockError | null = null;
  let totalPendingChars = 0;

  const openSession = (): TextReviewSession<PolicyReviewDecision> => {
    let pendingText = "";
    let accumulatedText = "";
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
        if (!piiEnabled) {
          accumulatedText += text;
          return { emit: text, blocked: false };
        }
        pendingText += text;
        totalPendingChars += text.length;
        if (pendingText.length > STREAM_PII_HOLDBACK && !hasUnclosedPem(pendingText)) {
          const cut = findSafeCut(pendingText, pendingText.length - STREAM_PII_HOLDBACK);
          if (cut > 0) {
            const head = pendingText.slice(0, cut);
            pendingText = pendingText.slice(cut);
            totalPendingChars = Math.max(0, totalPendingChars - head.length);
            const res = inspectPii(head);
            if (res.blocked) return { emit: "", blocked: true };
            accumulatedText += res.text;
            return { emit: res.text, blocked: false };
          }
        }
        return { emit: "", blocked: false };
      },

      async finalize(): Promise<PolicyReviewDecision> {
        if (sessionBlock) {
          return { blocked: true, emit: "", audit: [], blockError: sessionBlock };
        }
        let tailEmit = "";
        if (pendingText.length > 0) {
          const tail = pendingText;
          pendingText = "";
          totalPendingChars = Math.max(0, totalPendingChars - tail.length);
          const res = inspectPii(tail);
          if (res.blocked) {
            return { blocked: true, emit: "", audit: [], blockError: sessionBlock ?? undefined };
          }
          tailEmit = res.text;
          accumulatedText += tailEmit;
        }
        if (config.moderationWebhook && accumulatedText.length > 0) {
          const decision = await config.moderationWebhook.check(
            {
              request_id: config.requestId,
              stage: "response",
              model: config.modelPublicId,
              operation: config.protocol,
              organization_id: config.organizationId,
              text: accumulatedText,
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
        }
        return { blocked: false, emit: tailEmit, audit: [] };
      },

      isBlocked() {
        return sessionBlock !== null;
      },

      async cancelPending() {
        totalPendingChars = Math.max(0, totalPendingChars - pendingText.length);
        pendingText = "";
      },

      preservesTextPositions() {
        return !piiEnabled;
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
      return totalPendingChars > 0;
    },

    async consumeChunk(chunk: Uint8Array, terminal: boolean): Promise<Uint8Array[]> {
      const res = await review.consume(chunk, terminal);
      if (res.blocked) throw requireBlockError();
      return res.output.map((frame) => frame.chunk);
    },

    async finalize(signal?: AbortSignal): Promise<Uint8Array[]> {
      activeSignal = signal;
      const decision = await review.finalize();
      if (decision.blocked) {
        throw decision.blockError ?? requireBlockError();
      }
      return [...review.prepareTerminal()];
    },

    async cancelPending(): Promise<void> {
      await review.cancelPending();
    },
  };
}
