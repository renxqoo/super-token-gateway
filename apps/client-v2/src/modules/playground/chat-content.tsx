'use client';

import type { UIMessage } from 'ai';
import { ArrowUpRight, Pencil, RefreshCw, Sparkles } from 'lucide-react';
import { useDeferredValue, useEffect, useRef } from 'react';
import { cn } from '../../lib/cn';
import { useTranslations } from '../../lib/i18n';
import { useWorkspaceLabels } from './workspace-labels';
import { settingLabels, type SettingField, type PlaygroundModel } from './contract';
import { iconButton } from './fields';
import type { ChatFeedback } from './chat-feedback';
import { ChatMarkdown } from './chat-markdown';
import { CopyText } from './copy-text';
import { messageText } from './chat-window';
import type { ComposerProps } from './chat-composer';
import { ChatStudioMessage } from './chat-studio-message';
export { messageText } from './chat-window';

export interface TranscriptView {
  json: boolean;
  live: boolean;
}

const streamingMarkdownLimit = 16 * 1024;

const primary =
  'inline-flex min-h-10 shrink-0 items-center gap-2 rounded-full bg-primary px-5 text-xs font-semibold text-primary-foreground shadow-lg transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400 dark:focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60';

export function Transcript({
  view,
  model,
  messages,
  recoveredReply,
  busy,
  streaming,
  recovering,
  waiting,
  feedback,
  field,
  errorId,
  onEdit,
  onRegenerate,
}: {
  view?: TranscriptView;
  model: PlaygroundModel;
  messages: UIMessage[];
  recoveredReply?: UIMessage;
  busy: boolean;
  streaming?: boolean;
  recovering?: boolean;
  waiting: boolean;
  feedback: ChatFeedback | null;
  field?: SettingField;
  errorId: string;
  onEdit?: (id: string) => void;
  onRegenerate?: () => void;
}) {
  const t = useTranslations('playground');
  const viewport = useRef<HTMLDivElement>(null);
  const keepBottom = useRef(true);
  const deferredMessages = useDeferredValue(messages);
  const deferredReply = useDeferredValue(recoveredReply);
  const { visibleMessages, waitingForFinish } = displayedMessages(
    busy ? deferredMessages : messages,
    view,
    streaming,
  );
  const visibleReply = busy ? deferredReply : recoveredReply;
  const growingId = streaming ? messages.at(-1)?.id : undefined;
  useEffect(() => {
    const log = viewport.current;
    if (log && (keepBottom.current || (visibleMessages.length === 0 && !visibleReply)))
      log.scrollTop = log.scrollHeight;
  }, [visibleMessages, visibleReply]);
  return (
    <div
      ref={viewport}
      role="log"
      aria-label={t('conversation')}
      className={
        view
          ? 'max-h-[65dvh] min-h-56 flex-1 space-y-5 overflow-y-auto p-4 [scrollbar-width:thin] sm:p-6 lg:max-h-none lg:min-h-0'
          : 'max-h-[460px] min-h-28 flex-1 space-y-3 overflow-y-auto rounded-xl pe-1 py-1 [&_button]:text-white/70 [&_button:hover]:bg-white/10 [&_button:hover]:text-white [scrollbar-width:thin] lg:max-h-none lg:min-h-0'
      }
      onScroll={(event) => {
        const log = event.currentTarget;
        keepBottom.current = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
      }}
    >
      {visibleMessages.length === 0 && !visibleReply && (
        <ChatBubble
          view={view && { ...view, json: false }}
          model={model}
          assistant
          text={t('greeting')}
        />
      )}
      {visibleMessages.map((message) => {
        const text = messageText(message);
        return text ? (
          <ChatBubble
            view={view}
            key={message.id}
            model={model}
            assistant={message.role === 'assistant'}
            text={text}
            growing={message.id === growingId}
            copy={message.role === 'assistant' && !busy}
            onEdit={
              message.role === 'user' && !busy && onEdit ? () => onEdit(message.id) : undefined
            }
            onRegenerate={
              message === visibleMessages.at(-1) && message.role === 'assistant' && !busy
                ? onRegenerate
                : undefined
            }
          />
        ) : null;
      })}
      {visibleReply && (
        <ChatBubble
          view={view}
          model={model}
          assistant
          text={messageText(visibleReply)}
          growing={recovering}
          copy={!busy}
        />
      )}
      <TranscriptNotice
        {...{ view, waiting: waiting || waitingForFinish, feedback, errorId, field }}
      />
    </div>
  );
}

function TranscriptNotice({
  view,
  waiting,
  feedback,
  errorId,
  field,
}: Pick<React.ComponentProps<typeof Transcript>, 'view' | 'feedback' | 'errorId' | 'field'> & {
  waiting?: boolean;
}) {
  const t = useTranslations('playground');
  const studio = useTranslations('studio');
  return (
    <>
      {' '}
      {waiting && (
        <p
          role="status"
          className={view ? 'text-sm text-on-surface-variant' : 'text-sm text-[#a6a6a6]'}
        >
          {t('thinking')}
        </p>
      )}
      {feedback && (
        <div
          id={errorId}
          role={feedback.kind === 'error' ? 'alert' : 'status'}
          className={cn(
            'text-xs',
            feedback.kind === 'error' ? 'text-red-200' : 'text-[#a6a6a6]',
            view && 'text-on-surface-variant',
            view && feedback.kind === 'error' && 'text-destructive',
          )}
        >
          {feedbackText(feedback.message, { t, studio, field })}
        </div>
      )}
    </>
  );
}

function feedbackText(
  message: ChatFeedback['message'],
  {
    t,
    studio,
    field,
  }: {
    t: ReturnType<typeof useTranslations<'playground'>>;
    studio: ReturnType<typeof useTranslations<'studio'>>;
    field?: SettingField;
  },
) {
  if (message === 'unavailable') return studio('unavailable');
  if (message === 'uncertain' || message === 'notFound') return t('historyUnknown');
  return message === 'invalid' && field
    ? t('invalidSetting', { field: t(settingLabels[field]) })
    : t(message);
}

export function ChatForm({
  children,
  draft,
  onReset,
  busy,
  onSend,
  blocked,
  estimate,
}: Omit<ComposerProps, 'onDraft'> & {
  children: React.ReactNode;
  onReset: () => void;
  estimate: string | null;
}) {
  const t = useTranslations('playground');
  const labels = useWorkspaceLabels();
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-6">
      {children}
      <div className="mt-auto flex flex-wrap items-center justify-between gap-3 pt-2">
        <button
          type="button"
          className="min-h-10 rounded-full px-3 text-xs font-semibold text-on-surface-variant hover:bg-surface-low focus-visible:outline-2 focus-visible:outline-ring"
          disabled={busy}
          onClick={onReset}
        >
          {labels('reset')}
        </button>
        <button
          type="button"
          className={cn(primary, 'max-w-full disabled:opacity-85')}
          disabled={busy || blocked || !draft.trim()}
          onClick={(event) => onSend(event.currentTarget)}
          title={estimate ? t('contextEstimate') : t('estimateUnavailable')}
        >
          <span className="wrap-anywhere">
            {labels('run')}
            {estimate && (
              <>
                {' '}
                · {labels('est')} <bdi>{estimate}</bdi>
              </>
            )}
          </span>
          <ArrowUpRight className="size-4 shrink-0 rtl:-scale-x-100" aria-hidden />
        </button>
      </div>
    </div>
  );
}

function codePresentation(text: string, assistant: boolean, copy?: boolean) {
  const code = assistant && /^\s*```[^\n`]*\n/.test(text);
  const copyInHeader =
    code && copy && text.split('```').length === 3 && text.trimEnd().endsWith('```');
  return { code, copyInHeader };
}

function ChatBubble({
  view,
  model,
  assistant,
  text,
  growing,
  copy,
  onEdit,
  onRegenerate,
}: {
  view?: TranscriptView;
  model: PlaygroundModel;
  assistant: boolean;
  text: string;
  growing?: boolean;
  copy?: boolean;
  onEdit?: () => void;
  onRegenerate?: () => void;
}) {
  const t = useTranslations('playground');
  if (view)
    return (
      <ChatStudioMessage
        {...{ model, assistant, text, growing, copy, onEdit, onRegenerate }}
        json={view.json}
      />
    );
  const { code, copyInHeader } = codePresentation(text, assistant, copy);
  return (
    <div className={cn('flex min-w-0 items-start gap-3', !assistant && 'justify-end')}>
      {assistant && !code && (
        <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-white/8 text-white/85 ring-1 ring-white/10">
          {model.logo ? (
            <img src={model.logo} alt="" className="size-6 object-contain" />
          ) : (
            <Sparkles className="size-5" aria-hidden />
          )}
        </div>
      )}
      <div className={cn('min-w-0 space-y-1', code ? 'w-full' : 'max-w-[85%]')}>
        <div
          className={cn(
            'min-w-0 rounded-xl px-4 py-3 text-sm leading-5 wrap-anywhere',
            assistant
              ? 'bg-white/8 text-white'
              : 'bg-brand-secondary/35 text-white dark:bg-white/15',
            code && 'bg-transparent p-0',
          )}
        >
          <ChatBubbleText
            assistant={assistant}
            growing={growing}
            text={text}
            highlight={Boolean(copy)}
            copyInHeader={copyInHeader}
          />
        </div>
        {[copy, onEdit, onRegenerate].some(Boolean) ? (
          <div className={cn('flex flex-wrap items-center gap-1', !assistant && 'justify-end')}>
            {copy && !copyInHeader && <CopyText text={text} />}
            {onEdit && (
              <button
                type="button"
                className={iconButton}
                aria-label={t('editMessage')}
                onClick={onEdit}
              >
                <Pencil className="size-3.5" />
              </button>
            )}
            {onRegenerate && (
              <button
                type="button"
                className={iconButton}
                aria-label={t('regenerate')}
                onClick={onRegenerate}
              >
                <RefreshCw className="size-3.5" />
              </button>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ChatBubbleText({
  highlight,
  copyInHeader,
  assistant,
  growing,
  text,
}: {
  highlight: boolean;
  copyInHeader?: boolean;
  assistant: boolean;
  growing?: boolean;
  text: string;
}) {
  return assistant && (!growing || text.length < streamingMarkdownLimit) ? (
    <ChatMarkdown text={text} highlight={highlight} copyInHeader={copyInHeader} />
  ) : (
    <div className="whitespace-pre-wrap">{text}</div>
  );
}

function displayedMessages(pending: UIMessage[], view?: TranscriptView, streaming?: boolean) {
  const waitingForFinish =
    view?.live === false && streaming && pending.at(-1)?.role === 'assistant';
  return { visibleMessages: waitingForFinish ? pending.slice(0, -1) : pending, waitingForFinish };
}
