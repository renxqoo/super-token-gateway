'use client';

import { useState } from 'react';
import { ArrowRight, AudioLines, ChevronRight, Mic } from 'lucide-react';
import { Link } from '../../lib/navigation';
import { useTranslations } from '../../lib/i18n';
import { RefreshButton } from '../../components/ui/refresh-button';
import { LocalTime } from '../../components/ui/local-time';
import { getConsoleHref } from '../console/routes';
import { AudioHistoryDetail, type RestoredGeneration } from './audio-history-detail';
import { historyErrorMessage, historyStatusKey } from './history-feedback';
import type { HistoryScope, GenerationSummary } from './history-contract';
import { usePlaygroundHistory, type HistorySnapshot } from './history-query';
import { useAudioStudioLabels } from './audio-studio-labels';
import { CopyText } from './copy-text';

interface HistoryProps {
  scope: HistoryScope | null;
  onReuse: (generation: RestoredGeneration) => void;
}
type Filter = 'all' | 'tts' | 'transcription' | 'music' | 'translation';

function operationFilter(operation: GenerationSummary['operation']): Filter {
  if (operation === 'audio.speech') return 'tts';
  if (operation === 'audio.transcribe') return 'transcription';
  if (operation === 'audio.translate') return 'translation';
  return 'music';
}

export function AudioStudioHistory({ scope, onReuse }: HistoryProps) {
  const history = usePlaygroundHistory(scope);
  return (
    <AudioHistory
      key={JSON.stringify([scope, history.epoch, history.authorized])}
      scope={scope}
      history={history}
      onReuse={onReuse}
    />
  );
}

function AudioHistory({
  scope,
  onReuse,
  history,
}: HistoryProps & { history: ReturnType<typeof usePlaygroundHistory> }) {
  const copy = useAudioStudioLabels();
  const t = useTranslations('playground');
  const [selected, setSelected] = useState<string>();
  const [filter, setFilter] = useState<Filter>('all');
  const { snapshot } = history;
  const types = Array.from(new Set(snapshot.items.map((item) => operationFilter(item.operation))));
  const active = types.includes(filter) ? filter : 'all';
  const visible = snapshot.items.filter(
    (item) => active === 'all' || operationFilter(item.operation) === active,
  );
  return (
    <section
      aria-label={t('historyGenerations')}
      className="min-w-0 flex-1 rounded-[24px] bg-card p-5 text-xs shadow-[0_8px_30px_rgba(15,23,42,0.05)]"
    >
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h2 className="text-[14.5px] font-bold">{copy('recent')}</h2>
        {types.length > 1 && (
          <div className="flex flex-wrap gap-1 rounded-full bg-surface-low p-1">
            {(['all', ...types] as const).map((key) => (
              <button
                type="button"
                aria-pressed={key === active}
                key={key}
                onClick={() => setFilter(key)}
                className="rounded-full px-3 py-1 text-[11px] font-medium text-on-surface-variant focus-visible:outline-2 aria-pressed:bg-primary aria-pressed:text-primary-foreground"
              >
                {key === 'all' ? copy('all') : t(key)}
              </button>
            ))}
          </div>
        )}
        <div className="ms-auto flex items-center gap-2 text-brand-teal">
          {scope && (
            <RefreshButton
              variant="ghost"
              className="size-8 p-0"
              pending={snapshot.phase === 'loading'}
              onClick={() => void history.refresh()}
            >
              <span className="sr-only">{t('historyRefresh')}</span>
            </RefreshButton>
          )}
          <Link
            href={getConsoleHref('usage')}
            className="inline-flex items-center gap-1 font-medium hover:underline focus-visible:outline-2"
          >
            {copy('usage')}
            <ArrowRight aria-hidden className="size-3 rtl:-scale-x-100" />
          </Link>
        </div>
      </div>
      <HistoryStatus snapshot={snapshot} empty={visible.length === 0} />
      <div className="max-h-80 divide-y divide-divider overflow-y-auto">
        {visible.map((item) => (
          <HistoryRow key={item.id} item={item} onSelect={() => setSelected(item.id)} />
        ))}
      </div>
      {snapshot.nextCursor && (
        <button
          type="button"
          disabled={snapshot.loadingMore}
          className="mt-3 rounded-full bg-surface-low px-3 py-2 font-medium focus-visible:outline-2 disabled:opacity-50"
          onClick={() => void history.loadMore()}
        >
          {t('historyLoadMore')}
        </button>
      )}
      {history.authorized && scope && selected && (
        <AudioHistoryDetail
          key={selected}
          scope={scope}
          id={selected}
          onClose={() => setSelected(undefined)}
          onReuse={onReuse}
        />
      )}
    </section>
  );
}

function HistoryStatus({ snapshot, empty }: { snapshot: HistorySnapshot; empty: boolean }) {
  const t = useTranslations('playground');
  return (
    <>
      {' '}
      {snapshot.phase === 'signed-out' && <p role="status">{t('historySignIn')}</p>}
      {snapshot.phase === 'ready' && empty && <p role="status">{t('historyEmpty')}</p>}
      {snapshot.phase === 'loading' && empty && <p role="status">{t('checking')}</p>}
      {snapshot.phase === 'error' && (
        <p role="alert" className="text-destructive">
          {t(historyErrorMessage(snapshot.error))}
          {snapshot.error?.retryAfterSeconds !== undefined && (
            <span className="block">
              {t('retryAfter', { seconds: snapshot.error.retryAfterSeconds })}
            </span>
          )}
        </p>
      )}
    </>
  );
}

function HistoryRow({ item, onSelect }: { item: GenerationSummary; onSelect: () => void }) {
  const t = useTranslations('playground');
  const type = operationFilter(item.operation);
  const title = item.prompt_excerpt?.trim() ? item.prompt_excerpt : item.id;
  const timestamp = new Date(item.created_at * 1000).toJSON();
  const Icon = type === 'transcription' || type === 'translation' ? Mic : AudioLines;
  return (
    <article className="flex min-w-0 items-center gap-2 py-2">
      <button
        type="button"
        onClick={onSelect}
        aria-label={`${t('historyDetails')}: ${title}`}
        className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-xl px-1 text-start hover:bg-surface-subtle focus-visible:outline-2 focus-visible:-outline-offset-2"
      >
        <span className="grid size-7 shrink-0 place-items-center rounded-full bg-brand-teal/10 text-brand-teal">
          <Icon className="size-3.5" aria-hidden />
        </span>
        <span className="grid min-w-0 flex-1 gap-0.5 text-[13px]">
          <span className="truncate">{title}</span>
          {timestamp && (
            <span className="text-[11px] text-muted-foreground">
              <LocalTime timestamp={timestamp} precision="minute" />
            </span>
          )}
        </span>
        <span className="hidden rounded-full bg-surface-low px-2 py-1 text-[11px] text-on-surface-variant sm:block">
          {t(type)}
        </span>
        <span className="max-w-1/3 text-[11px] font-medium text-muted-foreground">
          {t(historyStatusKey(item.status))}
        </span>
        <ChevronRight className="size-4 shrink-0 rtl:-scale-x-100" aria-hidden />
      </button>
      {item.prompt_excerpt && <CopyText key={item.prompt_excerpt} text={item.prompt_excerpt} />}
    </article>
  );
}
