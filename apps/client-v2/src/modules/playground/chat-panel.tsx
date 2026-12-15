'use client';
import { useTranslations } from '../../lib/i18n';
import { ChatHeader } from './chat-controls';
import { Transcript, type TranscriptView } from './chat-content';
import { ChatMetrics } from './chat-metrics';
import { editBranch, messageText } from './chat-window';
import type { ChatSession } from './text-playground';

export function ConversationPanel({
  session,
  errorId,
  view,
  onClear,
}: {
  session: ChatSession;
  errorId: string;
  view?: TranscriptView;
  onClear: () => void;
}) {
  const { model, request, busy, availability, feedback, storageUnavailable } = session;
  const { messages, status, clearError, setMessages } = request;
  const t = useTranslations('playground');
  const availabilityNotice = availability.error === 'unknown' ? 'preflight' : availability.error;
  const visibleFeedback = feedback ?? availabilityFeedback(availabilityNotice);
  return (
    <>
      {!view && (
        <ChatHeader
          available={!model.availability}
          busy={busy}
          canClear={messages.length > 0 || Boolean(request.detachedReply)}
          onClear={onClear}
        />
      )}
      {storageUnavailable && (
        <p
          role="status"
          className={
            view ? 'px-6 pt-3 text-xs text-on-surface-variant' : 'px-4 pt-2 text-xs text-amber-200'
          }
        >
          {t(storageUnavailable === 'conflict' ? 'historyConflict' : 'historyUnavailable')}
        </p>
      )}
      <Transcript
        view={view}
        model={model}
        messages={messages}
        recoveredReply={request.detachedReply}
        busy={busy}
        streaming={status === 'streaming'}
        recovering={request.recovering}
        waiting={busy && (status === 'submitted' || messages.at(-1)?.role === 'user')}
        field={session.failureField}
        errorId={errorId}
        feedback={visibleFeedback}
        onEdit={(id) => {
          const branch = editBranch(messages, id);
          if (!branch) return;
          request.clearSubmission();
          clearError();
          setMessages(branch.messages);
          session.changeDraft(branch.draft);
          session.clearFeedback();
        }}
        onRegenerate={() => {
          const last = messages.findLast((message) => message.role === 'user');
          const branch = last ? editBranch(messages, last.id) : null;
          if (branch && last) void session.send(messageText(last), branch.messages);
        }}
      />
      {!view && (
        <ChatMetrics
          model={model}
          reply={messages.at(-1)}
          busy={busy || Boolean(request.pending?.unfinished) || Boolean(visibleFeedback)}
        />
      )}
    </>
  );
}

function availabilityFeedback(
  message: Exclude<ChatSession['availability']['error'], 'unknown'> | 'preflight',
) {
  return message ? { kind: 'status' as const, message } : null;
}
