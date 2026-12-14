'use client';

import { StudioCodeExample, StudioIdentifier } from './studio-clipboard';
import type { UIMessage } from 'ai';
import { useState, type ReactNode } from 'react';
import { Switch } from '../../components/ui/switch';
import { useTranslations } from '../../lib/i18n';
import { Link } from '../../lib/navigation';
import { ChatComposer, type ComposerProps } from './chat-composer';
import { useChatUsage } from './chat-metrics';
import { ConversationPanel } from './chat-panel';
import { useChatStudioLabels } from './chat-studio-labels';
import { studioToggle } from './chat-studio-settings';
import { messageText } from './chat-window';
import type { ChatShell, ChatSession } from './text-playground';
import { useWorkspaceLabels } from './workspace-labels';

interface StudioProps extends ChatShell {
  session: ChatSession;
  errorId: string;
  controls: ReactNode;
  composer: ComposerProps & { onStop: () => void };
  estimate: string | null;
  onClear: () => void;
}

export function ChatStudio({
  renderNavigation,
  renderHeader,
  session,
  errorId,
  controls,
  composer,
  estimate,
  onClear,
}: StudioProps) {
  const t = useTranslations('playground');
  const labels = useChatStudioLabels();
  const workspace = useWorkspaceLabels();
  const [live, setLive] = useState(true);
  const [json, setJson] = useState(false);
  const { busy, blocked, request, config } = session;
  const locked = busy || blocked;
  const reply = request.messages.at(-1);
  const hasReply =
    reply?.role === 'assistant' && !request.pending?.unfinished && !busy && !session.feedback;
  const usage = useChatUsage(session.model, hasReply ? reply : undefined);
  return (
    <>
      {renderHeader?.(locked)}
      <div className="mx-auto grid w-full max-w-[1232px] min-w-0 items-stretch gap-5 p-4 sm:p-6 lg:min-h-[calc(100dvh-8rem)] lg:grid-cols-[368px_minmax(0,1fr)]">
        <aside className="flex min-w-0 flex-col justify-between gap-5 rounded-3xl bg-card p-5 text-foreground shadow-[0_8px_30px_rgba(15,23,42,0.05)]">
          <div className="grid min-w-0 gap-5">
            {renderNavigation?.(locked)}
            {controls}
            <div className="flex flex-wrap items-center justify-between gap-4 text-xs font-medium">
              <div className="flex items-center gap-3">
                {labels('stream')}
                <Switch
                  aria-label={labels('stream')}
                  checked={live}
                  className={studioToggle}
                  onCheckedChange={setLive}
                />
              </div>
              <div className="flex items-center gap-3">
                {workspace('outputJson')}
                <Switch
                  checked={json}
                  className={studioToggle}
                  aria-label={workspace('outputJson')}
                  onCheckedChange={setJson}
                />
              </div>
            </div>
          </div>
          <div>
            <Usage
              usage={usage}
              locked={locked}
              onReset={() => {
                onClear();
                config.reset();
                session.availability.clear();
              }}
            />
            <Link
              href="/coding-agents"
              className="mt-3 inline-flex items-center gap-1 rounded px-1 text-xs font-medium text-brand-teal hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            >
              {labels('agents')} <span aria-hidden>↗</span>
            </Link>
            <StudioCodeExample code={session.model.curlExample} />
          </div>
        </aside>
        <section
          aria-label={t('conversation')}
          className="flex min-h-[30rem] min-w-0 flex-col overflow-hidden rounded-3xl bg-card text-foreground shadow-[0_8px_30px_rgba(15,23,42,0.05)] lg:h-0 lg:min-h-full"
        >
          <Toolbar session={session} onClear={onClear} hasReply={hasReply} time={usage.time} />
          <ConversationPanel
            session={session}
            errorId={errorId}
            view={{ live, json }}
            onClear={onClear}
          />
          <div className="shrink-0 border-t border-surface-container bg-surface p-3 sm:p-4">
            <ChatComposer {...composer} studio={{ estimate }} />
          </div>
        </section>
      </div>
    </>
  );
}

function Usage({
  usage,
  locked,
  onReset,
}: {
  usage: ReturnType<typeof useChatUsage>;
  locked: boolean;
  onReset: () => void;
}) {
  const t = useTranslations('playground');
  const labels = useChatStudioLabels();
  const workspace = useWorkspaceLabels();
  return (
    <div className="space-y-2.5 rounded-2xl bg-surface p-4 font-mono-tabular text-[11px] text-on-surface-variant">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[10.5px] font-semibold tracking-wider uppercase">
          {labels('usage')}
        </span>
        <button
          type="button"
          onClick={onReset}
          disabled={locked}
          className="rounded font-body text-xs font-semibold text-brand-teal hover:underline focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
        >
          {labels('reset')}
        </button>
      </div>
      <div className="space-y-1.5">
        <div className="flex flex-wrap justify-between gap-2 text-[11.5px]">
          <span className="font-medium text-foreground">
            <bdi dir="ltr">
              {usage.total ?? '—'} / {usage.capacity ?? '—'}
            </bdi>{' '}
            {workspace('tokens')}
          </span>
          <span>{usage.percentage ?? '—'}</span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-surface-high">
          <div
            className="h-full rounded-full bg-brand-teal"
            style={{ width: `${Math.min(100, (usage.proportion ?? 0) * 100)}%` }}
          />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          {labels('direction')}{' '}
          <bdi dir="ltr" className="block font-medium text-foreground">
            {usage.input} / {usage.output}
          </bdi>
        </div>
        <div className="text-end">
          {workspace('est')}{' '}
          <bdi
            className="block font-semibold wrap-anywhere text-foreground"
            title={usage.estimate ? undefined : t('estimateUnavailable')}
          >
            {usage.estimate ?? '—'}
          </bdi>
        </div>
      </div>
    </div>
  );
}

const pill =
  'min-h-7 rounded-full bg-surface-low px-3 py-1.5 text-xs font-medium text-on-surface-variant hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-45';
function Toolbar({
  session,
  hasReply,
  time,
  onClear,
}: Pick<StudioProps, 'session' | 'onClear'> & { hasReply: boolean; time: string | null }) {
  const t = useTranslations('playground');
  const labels = useChatStudioLabels();
  const { model, request, busy, draft } = session;
  const messages = request.detachedReply
    ? [...request.messages, request.detachedReply]
    : request.messages;
  const requestId = request.pending?.original.requestId;
  const ready =
    !model.availability && !request.pending && !session.feedback && !busy && messages.length === 0;
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-surface-container p-4 sm:px-6">
      <div className="flex min-w-0 flex-wrap items-center gap-2.5">
        <bdi className="min-w-0 font-mono-tabular text-sm font-semibold wrap-anywhere">
          {model.id}
        </bdi>
        {(ready || hasReply) && (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[11.5px] font-medium text-emerald-700 dark:text-emerald-300">
            <span aria-hidden className="size-1.5 rounded-full bg-emerald-500" />
            {t(hasReply ? 'historySucceeded' : 'ready')}
            {time && <bdi> · {time}s TTFT</bdi>}
          </span>
        )}
        <StudioIdentifier value={requestId} />
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={pill}
          disabled={busy || messages.length === 0}
          onClick={() => exportMarkdown(messages, model.name, labels('you'))}
        >
          {labels('download')}
        </button>
        <button
          type="button"
          className={pill}
          onClick={onClear}
          disabled={busy || (!draft && messages.length === 0)}
        >
          {t('clearChat')}
        </button>
      </div>
    </div>
  );
}
function exportMarkdown(messages: UIMessage[], model: string, user: string) {
  const content = messages
    .filter((message) => message.role !== 'system')
    .map((message) => `## ${message.role === 'user' ? user : model}\n\n${messageText(message)}`)
    .join('\n\n');
  const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'oneaster-chat.md';
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    URL.revokeObjectURL(url);
  }
}
