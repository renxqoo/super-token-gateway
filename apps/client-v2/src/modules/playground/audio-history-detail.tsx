'use client';

import { useContext, useEffect, useRef, useState } from 'react';
import { CreationStyle, MediaDialog } from './creation-style';
import { RefreshButton } from '../../components/ui/refresh-button';
import { useTranslations } from '../../lib/i18n';
import { fetchPlaygroundHistoryAsset } from './history-client';
import type { GenerationDetail, HistoryReference, HistoryScope } from './history-contract';
import { mediaDraftSignal, useMediaDraftEdit } from './media-draft';
import { HistoryAssetView } from './history-asset';
import { historyStatusKey, historyErrorMessage } from './history-feedback';
import { usePlaygroundGeneration } from './history-query';

export interface RestoredReference {
  reference: HistoryReference;
  file?: File;
}
export interface RestoredGeneration {
  detail: GenerationDetail;
  references: RestoredReference[];
}

interface DetailProps {
  scope: HistoryScope;
  id: string;
  onClose: () => void;
  onReuse: (generation: RestoredGeneration) => void;
}

export function AudioHistoryDetail(props: DetailProps) {
  const query = usePlaygroundGeneration(props.scope, props.id);
  return (
    <AudioHistoryDetailContent
      key={`${JSON.stringify(props.scope)}:${props.id}:${query.authorized}`}
      {...props}
      query={query}
    />
  );
}

function AudioHistoryDetailContent({
  scope,
  id,
  onClose,
  onReuse,
  query,
}: DetailProps & { query: ReturnType<typeof usePlaygroundGeneration> }) {
  const t = useTranslations('playground');
  const editDraft = useMediaDraftEdit();
  const creation = useContext(CreationStyle);
  const { data: detail } = query;
  const [preparationError, setError] = useState<unknown>();
  const error = query.error ?? preparationError;
  const [restoring, setRestoring] = useState(false);
  const active = useRef<{ controller: AbortController; scope: HistoryScope; id: string } | null>(
    null,
  );
  useEffect(() => {
    const controller = new AbortController();
    if (!query.authorized) controller.abort();
    active.current = { controller, scope, id };
    return () => {
      controller.abort();
      active.current = null;
    };
  }, [scope, id, query.authorized]);
  async function reuse() {
    const observation = active.current;
    const observationSignal =
      observation?.scope === scope && observation.id === id
        ? observation.controller.signal
        : undefined;
    if (!query.authorized || !detail?.input || !observationSignal || restoring) return;
    const draftSignal = editDraft?.();
    const signal = mediaDraftSignal(observationSignal, draftSignal);
    setRestoring(true);
    const canceled = () => {
      if (!observationSignal.aborted) setRestoring(false);
    };
    signal.addEventListener('abort', canceled, { once: true });
    try {
      const references = await restoreGenerationReferences(
        { scope, id },
        detail.input.reference_assets,
        signal,
      );
      signal.throwIfAborted();
      if (!query.current()) return;
      onReuse({ detail, references });
      onClose();
    } catch (error_) {
      if (!signal.aborted) setError(error_);
    } finally {
      signal.removeEventListener('abort', canceled);
      if (!signal.aborted) setRestoring(false);
    }
  }
  return (
    <MediaDialog
      title={t('historyDetails')}
      closeLabel={t('close')}
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {Boolean(error) && <p role="alert">{t(historyErrorMessage(error))}</p>}
      <RefreshButton
        pending={query.isFetching}
        onClick={() => {
          setError(undefined);
          void query.refresh();
        }}
      >
        {t('historyRefresh')}
      </RefreshButton>
      {!detail && !error && <p role="status">{t('checking')}</p>}
      {detail && (
        <div className="grid min-w-0 gap-3">
          <p className="whitespace-pre-wrap wrap-anywhere">
            {detail.input?.prompt ?? detail.prompt_excerpt}
          </p>
          <p role="status">{t(historyStatusKey(detail.status))}</p>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            {detail.artifacts.map((asset) => (
              <HistoryAssetView key={asset.key} scope={scope} generationId={id} asset={asset} />
            ))}
          </div>
          {detail.input ? (
            <button
              type="button"
              disabled={restoring}
              onClick={() => {
                void reuse();
              }}
              className={`justify-self-start rounded-lg px-4 py-2 text-sm focus-visible:outline-2 disabled:opacity-50 ${creation ? 'min-h-11 bg-white font-semibold text-black hover:bg-white/90' : 'border'}`}
            >
              {t(restoring ? 'checking' : 'historyReuse')}
            </button>
          ) : (
            <p>{t('historyInputUnavailable')}</p>
          )}
        </div>
      )}
    </MediaDialog>
  );
}

async function restoreGenerationReferences(
  { scope, id }: { scope: HistoryScope; id: string },
  assets: HistoryReference[],
  signal: AbortSignal,
) {
  const references: RestoredReference[] = [];
  for (const reference of assets.toSorted((first, second) => first.index - second.index)) {
    signal.throwIfAborted();
    let file: File | undefined;
    if (
      reference.availability === 'available' &&
      (!reference.expires_at || reference.expires_at > Date.now() / 1000)
    ) {
      try {
        const blob = await fetchPlaygroundHistoryAsset(scope, id, { asset: reference, signal });
        const source = new File([blob], reference.name || `${reference.key}.png`, {
          type: blob.type,
        });
        file = source;
      } catch {
        signal.throwIfAborted();
      }
    }
    references.push({ reference, file });
  }
  return references;
}
