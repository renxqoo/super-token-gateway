'use client';

import {
  parseJsonEventStream,
  readUIMessageStream,
  uiMessageChunkSchema,
  type UIMessage,
} from 'ai';
import { useCallback, useState } from 'react';
import { coreChatStreamError, recoveryStatusHeader, type PlaygroundIdentity } from './contract';
import { chatResponseFeedback, type ChatFeedback } from './chat-feedback';
import type { PendingChat } from './chat-history';
import type { createChatRequestState } from './chat-request-state';
import { conversationWindow, hasCompleteReply, messageText } from './chat-window';
import {
  type createRequestLifecycle,
  recoveryCompleteness,
  recoverSubmission,
  type SubmissionRecord,
} from './request-recovery';

export function useChatRecovery({
  identity,
  session,
  runtime,
  setMessages,
  clearError,
  setPending,
  setRecovering,
}: {
  identity: PlaygroundIdentity | null;
  session: ReturnType<typeof createRequestLifecycle>;
  runtime: ReturnType<typeof createChatRequestState>;
  setMessages: (messages: UIMessage[] | ((current: UIMessage[]) => UIMessage[])) => void;
  clearError: () => void;
  setPending: (value: PendingChat) => void;
  setRecovering: (value: boolean) => void;
}) {
  const [detachedReply, setDetachedReply] = useState<UIMessage>();
  function clearRecoveryResult() {
    setDetachedReply(undefined);
  }
  const recoverOriginal = useCallback(
    async function recoverOriginal() {
      const record = session.record();
      if (!identity || !record || runtime.read().recovery) return;
      const turn = turnForRequest(runtime.read().pending, record);
      const confirmation = runtime.captureConfirmation();
      const controller = new AbortController();
      const version = runtime.read().generation;
      runtime.update({ recovery: controller });
      setRecovering(true);
      const publishFeedback = (feedback: ChatFeedback | null) =>
        runtime.publishFeedback(record.intentId, feedback);
      const publishReply = (message: UIMessage, complete = false) => {
        if (!runtime.current(controller, version)) return;
        const reply = { ...message, id: `request:${record.requestId ?? record.intentId}` };
        if (!turn) {
          setDetachedReply((previous) => {
            if (complete || canExtendReply(previous, reply)) return reply;
            return previous;
          });
          return;
        }
        setMessages((current) =>
          replaceReply(current, reply, {
            userId: turn.userMessageId,
            pending: runtime.read().pending,
            requests: runtime.read().requests,
            complete,
          }),
        );
      };
      try {
        const result = await readRecovery({
          identity,
          record,
          signal: controller.signal,
          publishReply,
        });
        if (!runtime.current(controller, version)) return;
        if (!result) {
          publishFeedback({ kind: 'status', message: 'uncertain' });
        } else if ('kind' in result) {
          publishFeedback(result);
          if (result.kind === 'status') return;
        } else {
          runtime.confirm(identity, record.intentId, confirmation);
          publishReply(result, true);
          completeTurn(turn, runtime, setPending);
          clearError();
          publishFeedback(null);
        }
      } catch {
        if (runtime.current(controller, version))
          publishFeedback({ kind: 'status', message: 'uncertain' });
      } finally {
        releaseRecovery(runtime, controller, setRecovering);
        controller.abort();
      }
    },
    [identity, setMessages, session, clearError, runtime, setPending, setRecovering],
  );
  return { recoverOriginal, detachedReply, clearRecoveryResult };
}

function turnForRequest(turn: PendingChat | undefined, record: SubmissionRecord) {
  return turn?.original.intentId === record.intentId ? turn : undefined;
}

function completeTurn(
  turn: PendingChat | undefined,
  runtime: ReturnType<typeof createChatRequestState>,
  setPending: (value: PendingChat) => void,
) {
  if (!turn?.unfinished) return;
  const next = { ...turn, unfinished: false };
  if (runtime.read().pending?.userMessageId === next.userMessageId)
    runtime.update({ pending: next });
  setPending(next);
}

async function readRecovery({
  identity,
  record,
  signal,
  publishReply,
}: {
  identity: PlaygroundIdentity;
  record: SubmissionRecord;
  signal: AbortSignal;
  publishReply: (message: UIMessage) => void;
}) {
  const response = await recoverSubmission(identity, record, { signal });
  signal.throwIfAborted();
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => {});
    return chatResponseFeedback(response);
  }
  return readRecoveredChat(response, { signal, publishReply });
}

async function readRecoveredChat(
  response: Response,
  { signal, publishReply }: { signal: AbortSignal; publishReply: (message: UIMessage) => void },
): Promise<UIMessage | ChatFeedback | null> {
  if (!response.body) return null;
  const coreError = new Error(coreChatStreamError);
  let finishReason: string | undefined;
  const chunks = parseJsonEventStream({
    stream: response.body,
    schema: uiMessageChunkSchema,
  }).pipeThrough(
    new TransformStream({
      transform(chunk, sink) {
        if (!chunk.success) throw chunk.error;
        const { value } = chunk;
        if (value.type === 'finish') ({ finishReason } = value);
        if (value.type === 'abort') throw new Error('Chat replay interrupted');
        if (value.type === 'error') {
          if (value.errorText === coreChatStreamError) throw coreError;
          throw new Error('Chat replay interrupted');
        }
        sink.enqueue(value);
      },
    }),
  );
  const replay = readUIMessageStream({ stream: chunks, terminateOnError: true }).getReader();
  const cancel = () => void replay.cancel().catch(() => {});
  signal.addEventListener('abort', cancel, { once: true });
  let recovered: UIMessage | undefined;
  try {
    signal.throwIfAborted();
    for (;;) {
      const { done, value } = await replay.read();
      signal.throwIfAborted();
      if (done) break;
      if (!messageText(value).trim()) continue;
      recovered = value;
      publishReply(value);
    }
  } catch (error) {
    if (error === coreError) return { kind: 'error', message: 'failed' };
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    replay.releaseLock();
  }
  const evidence = {
    capture: recoveryCompleteness(response),
    recoveryStatus: response.headers.get(recoveryStatusHeader),
  };
  return hasCompleteReply(evidence, finishReason, recovered) ? (recovered ?? null) : null;
}

function replaceReply(
  current: UIMessage[],
  message: UIMessage,
  {
    userId,
    pending,
    requests,
    complete,
  }: { userId: string; pending?: PendingChat; requests: PendingChat[]; complete: boolean },
) {
  const index = current.findIndex((item) => item.id === userId && item.role === 'user');
  if (index < 0) return current;
  const previous = current[index + 1];
  if (!complete && !canExtendReply(previous?.role === 'assistant' ? previous : undefined, message))
    return current;
  const nextUser = current.findIndex((item, position) => position > index && item.role === 'user');
  const tail = nextUser < 0 ? current.length : nextUser;
  return conversationWindow(
    [...current.slice(0, index + 1), message, ...current.slice(tail)],
    pending,
    requests,
  );
}

function canExtendReply(previous: UIMessage | undefined, next: UIMessage) {
  if (!previous) return true;
  const text = messageText(previous);
  const replay = messageText(next);
  return replay.length > text.length && replay.startsWith(text);
}

function releaseRecovery(
  runtime: ReturnType<typeof createChatRequestState>,
  controller: AbortController,
  setRecovering: (value: boolean) => void,
) {
  if (runtime.read().recovery !== controller) return;
  runtime.update({ recovery: null });
  if (runtime.read().mounted) setRecovering(false);
}
