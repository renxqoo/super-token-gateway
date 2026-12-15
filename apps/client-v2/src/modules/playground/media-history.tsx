'use client';

import { useContext, useState } from 'react';
import { CreationStyle } from './creation-style';
import { RefreshButton } from '../../components/ui/refresh-button';
import { MediaLoading } from '../../components/ui/media-loading';
import { LocalTime } from '../../components/ui/local-time';
import { useTranslations } from '../../lib/i18n';
import type { GenerationSummary, HistoryScope } from './history-contract';
import { usePlaygroundHistory, type HistorySnapshot } from './history-query';
import { AudioHistoryDetail, type RestoredGeneration } from './audio-history-detail';
import { HistoryAssetView } from './history-asset';
import { HistoryMediaProvider } from './history-media-provider';
import { historyStatusKey, historyErrorMessage } from './history-feedback';

export function MediaHistory({
  scope,
  ...props
}: {
  scope: HistoryScope | null;
  active?: boolean;
  onReuse?: (generation: RestoredGeneration) => void;
}) {
  const history = usePlaygroundHistory(scope, props.active);
  return (
    <HistoryContent
      key={`${JSON.stringify(scope)}:${history.epoch}:${history.authorized}`}
      scope={scope}
      history={history}
      {...props}
    />
  );
}

function HistoryContent({
  scope,
  history,
  onReuse,
}: {
  scope: HistoryScope | null;
  history: ReturnType<typeof usePlaygroundHistory>;
  onReuse?: (generation: RestoredGeneration) => void;
}) {
  const t = useTranslations('playground');
  const creation = useContext(CreationStyle);
  const linkStyle = creation ? 'text-brand-secondary' : 'text-sky-400 dark:text-brand';
  const { snapshot } = history;
  const [selection, setSelection] = useState<{ scopeKey: string; id: string }>();
  const [refreshRevision, setRefreshRevision] = useState(0);
  const scopeKey = JSON.stringify(scope);
  return (
    <div className="grid min-w-0 gap-3 p-4">
      {snapshot.phase === 'signed-out' ? (
        <p>{t('historySignIn')}</p>
      ) : (
        <RefreshButton
          variant="ghost"
          onClick={() => {
            setRefreshRevision((revision) => revision + 1);
            void history.refresh();
          }}
          className={`min-h-0 justify-self-start rounded-none p-0 text-xs underline focus-visible:outline-2 ${linkStyle}`}
          pending={snapshot.phase === 'loading'}
        >
          {t('historyRefresh')}
        </RefreshButton>
      )}
      <HistoryFeedback snapshot={snapshot} />
      <HistoryMediaProvider
        key={`${scopeKey}:${refreshRevision}`}
        scope={history.authorized ? scope : null}
        items={snapshot.items}
      >
        <div className="grid min-w-0 items-start gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {snapshot.items.map((item) => (
            <HistoryEntry
              key={item.id}
              item={item}
              scope={scope}
              creation={creation}
              linkStyle={linkStyle}
              onDetails={onReuse ? () => setSelection({ scopeKey, id: item.id }) : undefined}
            />
          ))}
        </div>
      </HistoryMediaProvider>
      {snapshot.nextCursor && (
        <button
          type="button"
          onClick={() => void history.loadMore()}
          disabled={snapshot.loadingMore}
          className={`justify-self-start rounded border px-3 py-2 text-sm focus-visible:outline-2 ${creation ? 'lg:scroll-mt-[60dvh]' : ''}`}
        >
          {t('historyLoadMore')}
        </button>
      )}
      {history.authorized &&
        scope?.kind === 'audio' &&
        onReuse &&
        selection?.scopeKey === scopeKey && (
          <AudioHistoryDetail
            key={`${scopeKey}:${selection.id}`}
            scope={scope}
            id={selection.id}
            onClose={() => setSelection(undefined)}
            onReuse={onReuse}
          />
        )}
    </div>
  );
}

function HistoryEntry({
  item,
  scope,
  creation,
  linkStyle,
  onDetails,
}: {
  item: GenerationSummary;
  scope: HistoryScope | null;
  creation: boolean;
  linkStyle: string;
  onDetails?: () => void;
}) {
  const t = useTranslations('playground');
  const createdAt = new Date(item.created_at * 1000).toJSON();
  return (
    <article
      className={`grid min-w-0 content-start gap-2 rounded-xl border p-2.5 ${creation ? 'border-transparent bg-surface-low' : 'border-white/12 bg-white/8'}`}
    >
      {createdAt && (
        <p className="text-xs opacity-75">
          <LocalTime timestamp={createdAt} precision="minute" />
        </p>
      )}
      <p className="line-clamp-2 text-xs whitespace-pre-wrap wrap-anywhere">
        {item.prompt_excerpt}
      </p>
      {(scope?.kind === 'audio' || !['queued', 'running'].includes(item.status)) && (
        <p role="status" className="text-xs">
          {t(historyStatusKey(item.status))}
        </p>
      )}
      {scope &&
        item.artifacts.map((asset) => (
          <HistoryAssetView
            key={asset.key}
            scope={scope}
            generationId={item.id}
            asset={asset}
            alt={item.prompt_excerpt ?? asset.key}
            compact
          />
        ))}
      {scope &&
        scope.kind !== 'audio' &&
        item.artifacts.length === 0 &&
        ['queued', 'running'].includes(item.status) && (
          <MediaLoading
            label={t('generating')}
            className={scope.kind === 'video' ? 'aspect-video h-36' : 'h-36'}
          />
        )}
      {scope?.kind === 'audio' && onDetails && (
        <button
          type="button"
          className={`justify-self-start text-xs underline focus-visible:outline-2 ${linkStyle}`}
          onClick={onDetails}
        >
          {t('historyDetails')}
        </button>
      )}
    </article>
  );
}

function HistoryFeedback({ snapshot }: { snapshot: HistorySnapshot }) {
  const t = useTranslations('playground');
  return (
    <>
      {snapshot.phase === 'loading' && snapshot.items.length === 0 && (
        <MediaLoading label={t('checking')} className="max-w-xs" />
      )}
      {snapshot.phase === 'error' && (
        <p role="alert" className="text-sm text-destructive">
          {t(historyErrorMessage(snapshot.error))}
          {snapshot.error?.retryAfterSeconds !== undefined && (
            <span className="block">
              {t('retryAfter', { seconds: snapshot.error.retryAfterSeconds })}
            </span>
          )}
        </p>
      )}
      {snapshot.phase === 'ready' && snapshot.items.length === 0 && (
        <p className="text-sm opacity-75">{t('historyEmpty')}</p>
      )}
    </>
  );
}
