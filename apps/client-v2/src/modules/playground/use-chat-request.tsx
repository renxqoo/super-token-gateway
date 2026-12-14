'use client';

import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport, type ChatOnFinishCallback, type UIMessage } from 'ai';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  chatPath,
  coreChatStreamError,
  operations,
  playgroundPath,
  recoveryStatusHeader,
  submissionTarget,
  type PlaygroundIdentity,
  type PlaygroundModel,
} from './contract';
import {
  createRequestLifecycle,
  createSubmission,
  forgetSubmission,
  recoveryCompleteness,
  restoreSubmission,
  sendSubmission,
  type Submission,
  type SubmissionRecord,
} from './request-recovery';
import {
  completedHistory,
  conversationWindow,
  hasCompleteReply,
  requestMessages,
  requestWindow,
} from './chat-window';
import type { ChatSnapshot, PendingChat } from './chat-history';
import { chatResponseFeedback } from './chat-feedback';
import { createChatRequestState, type ChatCallbacks } from './chat-request-state';
import { useChatRecovery } from './use-chat-recovery';
import { useGenerationConfirmationCapture } from './generation-confirmation';

export function useChatRequest(
  model: PlaygroundModel,
  owner: PlaygroundIdentity | null,
  callbacks: ChatCallbacks & { snapshot?: ChatSnapshot | null },
) {
  const { snapshot } = callbacks;
  const captureConfirmation = useGenerationConfirmationCapture(model);
  const identity = useChatIdentity(owner);
  const [restored] = useState(() =>
    restoreChatRequest(snapshot, identity ? restoreSubmission(identity, model.id) : undefined),
  );
  const [session] = useState(() => createRequestLifecycle(restored.record));
  const handlers = { ...callbacks, captureConfirmation };
  const [runtime] = useState(() =>
    createChatRequestState(handlers, restored.pending, snapshot?.requests),
  );
  useChatHandlers(runtime, callbacks);
  const { pending, requests, publishPending, clearTurns } = useChatTurns(runtime);
  const [recovering, setRecovering] = useState(false);
  const [transport] = useState(() =>
    chatTransport(model, identity, {
      original: () => runtime.read().original,
      requests: () => runtime.read().requests,
      retain: (submission, userMessageId, messages) => {
        runtime.stopRecovery();
        runtime.resetFeedback();
        runtime.update({
          original: submission,
          confirmation: runtime.captureConfirmation(),
          response: undefined,
          requests: runtime
            .read()
            .requests.filter((item) =>
              messages.some((message) => message.id === item.userMessageId),
            ),
        });
        setRecovering(false);
        session.retain(submission);
        const next = { original: submission, userMessageId, unfinished: true };
        runtime.update({ pending: next });
        publishPending(next);
      },
      valid: (submission) =>
        runtime.read().mounted && runtime.read().original?.intentId === submission.intentId,
      onResponse: (response) => {
        if (!runtime.read().mounted) return;
        runtime.update({
          response: {
            ok: response.ok,
            capture: recoveryCompleteness(response),
            recoveryStatus: response.headers.get(recoveryStatusHeader),
            preflight: response.headers.get('X-OneAster-Playground-Error') === 'preflight',
          },
        });
        const { pending: currentPending } = runtime.read();
        if (currentPending) {
          publishPending({ ...currentPending });
          if (!response.ok)
            runtime.publishFeedback(
              currentPending.original.intentId,
              chatResponseFeedback(response),
            );
        }
        runtime.read().handlers.onResponse(response);
      },
    }),
  );
  const chat = useChat({
    id: snapshot?.conversationId,
    messages: snapshot?.messages,
    transport,
    onError: (error) => reportChatError(runtime, error),
    onFinish: (result) =>
      finishChat(result, runtime, {
        identity,
        publishPending,
        recoverOriginal,
        discardRejected: (userId) => {
          chat.setMessages((current) => current.filter((item) => item.id !== userId));
          clearSubmission(false, userId);
        },
      }),
  });
  const { setMessages, clearError } = chat;
  const { recoverOriginal, detachedReply, clearRecoveryResult } = useChatRecovery({
    identity,
    session,
    runtime,
    setMessages,
    clearError,
    setPending: publishPending,
    setRecovering,
  });
  useChatRestore({
    identity,
    session,
    runtime,
    shouldRestore: restored.shouldRestore,
    recoverOriginal,
  });
  const stopRef = useRef(chat.stop);
  useEffect(() => {
    stopRef.current = chat.stop;
  }, [chat.stop]);
  useEffect(() => () => void stopRef.current(), []);
  function stop() {
    runtime.stopRecovery();
    void chat.stop();
    setRecovering(false);
  }
  function clearSubmission(clearHistory = false, rejectedUserId?: string) {
    stop();
    session.forget();
    runtime.clearOriginal();
    clearTurns(clearHistory, rejectedUserId);
    clearRecoveryResult();
    if (identity) forgetSubmission(identity, model.id);
  }
  const messages = conversationWindow(chat.messages, pending, requests);
  return {
    ...chat,
    sendMessage: (...args: Parameters<typeof chat.sendMessage>) => {
      clearRecoveryResult();
      chat.setMessages((current) => completedHistory(current, runtime.read().requests));
      return chat.sendMessage(...args);
    },
    messages,
    detachedReply,
    stop,
    recovering,
    clearSubmission,
    pending,
    requests: requests.filter((item) =>
      messages.some((message) => message.id === item.userMessageId),
    ),
  };
}

function useChatIdentity(owner: PlaygroundIdentity | null) {
  const id = owner?.id;
  const issuer = owner?.issuer;
  return useMemo(() => (id && issuer ? { id, issuer } : null), [id, issuer]);
}

function finishChat(
  { finishReason, isAbort, isError, message }: Parameters<ChatOnFinishCallback<UIMessage>>[0],
  runtime: ReturnType<typeof createChatRequestState>,
  actions: {
    identity: PlaygroundIdentity | null;
    publishPending: (next: PendingChat) => void;
    recoverOriginal: () => Promise<void>;
    discardRejected: (userId: string) => void;
  },
) {
  const { mounted, pending, response } = runtime.read();
  if (!mounted || isAbort || !pending) return;
  const { intentId } = pending.original;
  if (response?.preflight) {
    actions.discardRejected(pending.userMessageId);
    return;
  }
  if (!response) {
    if (isError) runtime.publishFeedback(intentId, { kind: 'status', message: 'uncertain' });
    return;
  }
  if (!response.ok || response.coreStreamError) return;
  if (isError || !hasCompleteReply(response, finishReason, message)) {
    if (response.capture === null && response.recoveryStatus === null)
      void actions.recoverOriginal();
    else runtime.publishFeedback(intentId, { kind: 'status', message: 'uncertain' });
    return;
  }
  if (actions.identity) runtime.confirm(actions.identity, intentId);
  const next = { ...pending, unfinished: false };
  runtime.update({ pending: next });
  actions.publishPending(next);
}

function useChatTurns(runtime: ReturnType<typeof createChatRequestState>) {
  const [pending, setPending] = useState(runtime.read().pending);
  const [requests, setRequests] = useState(runtime.read().requests);
  const publishPending = useCallback(
    function publishPending(value: PendingChat) {
      const retained = runtime
        .read()
        .requests.filter(
          (item) =>
            item.userMessageId !== value.userMessageId && (!value.unfinished || !item.unfinished),
        );
      const next = [...retained, value].slice(-21);
      runtime.update({ requests: next });
      setRequests(next);
      if (runtime.read().pending?.userMessageId === value.userMessageId) setPending(value);
    },
    [runtime],
  );
  function clearTurns(all: boolean, rejectedUserId?: string) {
    runtime.update({ pending: undefined });
    setPending(undefined);
    if (all || rejectedUserId !== undefined) {
      const next = all
        ? []
        : runtime.read().requests.filter((item) => item.userMessageId !== rejectedUserId);
      runtime.update({ requests: next });
      setRequests(next);
    }
  }
  return { pending, requests, publishPending, clearTurns };
}

function restoreChatRequest(
  snapshot: ChatSnapshot | null | undefined,
  stored: SubmissionRecord | undefined,
): { record?: SubmissionRecord; pending?: PendingChat; shouldRestore: boolean } {
  const retained = stored?.path === chatPath ? stored : undefined;
  const pending = snapshot?.pending;
  if (!retained || (pending && retained.createdAt < pending.original.createdAt))
    return { record: pending?.original, pending, shouldRestore: Boolean(pending?.unfinished) };
  const matching =
    pending?.original.intentId === retained.intentId
      ? pending
      : snapshot?.requests?.find((item) => item.original.intentId === retained.intentId);
  if (!matching) return { record: retained, pending, shouldRestore: true };
  const original = {
    ...matching.original,
    requestId: retained.requestId ?? matching.original.requestId,
  };
  return {
    record: original,
    pending: { ...matching, original },
    shouldRestore: matching.unfinished,
  };
}

function useChatRestore({
  identity,
  session,
  runtime,
  shouldRestore,
  recoverOriginal,
}: {
  identity: PlaygroundIdentity | null;
  session: ReturnType<typeof createRequestLifecycle>;
  runtime: ReturnType<typeof createChatRequestState>;
  shouldRestore: boolean;
  recoverOriginal: () => Promise<void>;
}) {
  useEffect(() => {
    let active = true;
    runtime.update({ mounted: true });
    queueMicrotask(() => {
      if (active && identity && shouldRestore && session.beginRestore()) void recoverOriginal();
    });
    return () => {
      active = false;
      runtime.dispose();
    };
  }, [identity, recoverOriginal, session, shouldRestore, runtime]);
}

interface TransportCallbacks {
  original: () => Submission | undefined;
  requests: () => PendingChat[];
  valid: (submission: Submission) => boolean;
  retain: (submission: Submission, userMessageId: string, messages: UIMessage[]) => void;
  onResponse: (response: Response) => void;
}

function chatTransport(
  model: PlaygroundModel,
  identity: PlaygroundIdentity | null,
  callbacks: TransportCallbacks,
) {
  return new DefaultChatTransport({
    api: playgroundPath,
    fetch: async (_url, options) => {
      const original = callbacks.original();
      if (!identity || !original) throw new Error('Missing Playground intent');
      const signal = options?.signal ?? new AbortController().signal;
      const response = await sendSubmission(identity, original, signal);
      if (signal.aborted || !callbacks.valid(original)) {
        void response.body?.cancel().catch(() => {});
        throw new DOMException('Discarded Playground response', 'AbortError');
      }
      callbacks.onResponse(response);
      return response;
    },
    prepareSendMessagesRequest: ({ messages, body }) => {
      if (!identity) throw new Error('Missing Playground account');
      const submission = createSubmission(identity, {
        ...submissionTarget(model, operations.chat),
        settings: body?.settings ?? {},
        systemPrompt: body?.systemPrompt,
        messages:
          body?.contextMessages ?? requestMessages(requestWindow(messages, callbacks.requests())),
      });
      callbacks.retain(
        submission,
        messages.findLast((message) => message.role === 'user')?.id ?? '',
        messages,
      );
      return { body: JSON.parse(submission.payload) };
    },
  });
}

function reportChatError(runtime: ReturnType<typeof createChatRequestState>, error: Error) {
  const { mounted, response, pending } = runtime.read();
  if (!mounted || !response?.ok || !pending || error.message !== coreChatStreamError) return;
  runtime.update({ response: { ...response, coreStreamError: true } });
  runtime.publishFeedback(pending.original.intentId, { kind: 'error', message: 'failed' });
}

function useChatHandlers(
  runtime: ReturnType<typeof createChatRequestState>,
  handlers: ChatCallbacks,
) {
  useEffect(() => {
    runtime.update({ handlers });
  }, [handlers, runtime]);
}
