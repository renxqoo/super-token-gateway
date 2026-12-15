import type { PendingChat } from './chat-history';
import type { ChatFeedback } from './chat-feedback';
import type { PlaygroundIdentity } from './contract';
import type { Submission } from './request-recovery';

export interface ChatCallbacks {
  onResponse: (response: Response) => void;
  onFeedback: (feedback: ChatFeedback | null) => void;
}

type ChatConfirmation = (identity: PlaygroundIdentity) => boolean;

interface ChatResponse {
  ok: boolean;
  capture: string | null;
  recoveryStatus: string | null;
  preflight: boolean;
  coreStreamError?: boolean;
}

export function createChatRequestState(
  handlers: ChatCallbacks & { captureConfirmation?: () => ChatConfirmation },
  pending?: PendingChat,
  requests = pending ? [pending] : [],
) {
  const { captureConfirmation } = handlers;
  let state = {
    handlers,
    original: undefined as Submission | undefined,
    pending,
    requests,
    response: undefined as ChatResponse | undefined,
    recovery: null as AbortController | null,
    confirmation: undefined as ChatConfirmation | undefined,
    generation: 0,
    mounted: true,
  };
  const confirmed = createChatConfirmation();
  const feedback = createRequestFeedback((notice) => state.handlers.onFeedback(notice));
  return {
    ...feedback,
    clearOriginal: () => {
      feedback.resetFeedback();
      state = { ...state, original: undefined, response: undefined };
    },
    read: () => state,
    update: (change: Partial<typeof state>) => {
      state = { ...state, ...change };
    },
    current: (controller: AbortController, version: number) =>
      !controller.signal.aborted && state.generation === version && state.mounted,
    stopRecovery: () => {
      state.generation++;
      state.recovery?.abort();
      state.recovery = null;
    },
    dispose: () => {
      state.recovery?.abort();
      state = { ...state, mounted: false, recovery: null };
    },
    captureConfirmation: () => captureConfirmation?.(),
    confirm: (
      identity: PlaygroundIdentity,
      intentId: string,
      confirmation = state.confirmation,
    ) => {
      confirmed({ identity, intentId, confirmation });
    },
  };
}

function createRequestFeedback(publish: ChatCallbacks['onFeedback']) {
  const failures = new Map<string, ChatFeedback>();
  return {
    resetFeedback() {
      failures.clear();
    },
    publishFeedback(intentId: string, feedback: ChatFeedback | null) {
      if (feedback?.kind === 'error') failures.set(intentId, feedback);
      if (feedback === null) failures.delete(intentId);
      publish(feedback?.kind === 'status' ? (failures.get(intentId) ?? feedback) : feedback);
    },
  };
}

function createChatConfirmation() {
  let confirmed: string[] = [];
  return ({
    identity,
    intentId,
    confirmation,
  }: {
    identity: PlaygroundIdentity;
    intentId: string;
    confirmation?: ChatConfirmation;
  }) => {
    if (confirmed.includes(intentId) || !confirmation?.(identity)) return;
    confirmed = [...confirmed, intentId].slice(-21);
  };
}
