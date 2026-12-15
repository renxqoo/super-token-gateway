'use client';

import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useTranslations } from '../../lib/i18n';
import type { GenerationSummary, HistoryScope } from './history-contract';
import { createHistoryMediaResource, historyMediaSource } from './history-media-resource';
import { historyErrorMessage } from './history-feedback';
import { MediaGallery } from './media-gallery';

export const HistoryMediaContext = createContext<ReturnType<
  typeof createHistoryMediaResource
> | null>(null);

export function HistoryMediaProvider({
  scope,
  items,
  children,
}: {
  scope: HistoryScope | null;
  items: readonly GenerationSummary[];
  children: ReactNode;
}) {
  return scope ? (
    <ScopedMedia scope={scope} items={items}>
      {children}
    </ScopedMedia>
  ) : (
    children
  );
}

function ScopedMedia({
  scope,
  items,
  children,
}: {
  scope: HistoryScope;
  items: readonly GenerationSummary[];
  children: ReactNode;
}) {
  const t = useTranslations('playground');
  const [resource] = useState(() => createHistoryMediaResource(scope));
  useSyncExternalStore(resource.subscribe, resource.getSnapshot, resource.getSnapshot);
  useEffect(() => () => resource.cancel(), [resource]);
  const sources = useMemo(
    () =>
      items.flatMap((item) =>
        item.artifacts.map((asset) => ({
          ...historyMediaSource(item.id, asset),
          alt: item.prompt_excerpt ?? asset.key,
        })),
      ),
    [items],
  );
  const byId = useMemo(() => new Map(sources.map((source) => [source.id, source])), [sources]);
  const select = useCallback(
    (id: string) => {
      const source = byId.get(id);
      return source ? resource.acquire(source) : undefined;
    },
    [resource, byId],
  );
  const gallery = sources.flatMap((source) => {
    if (
      (source.kind !== 'image' && source.kind !== 'video') ||
      source.asset.availability !== 'available'
    )
      return [];
    const state = resource.getState(source);
    return [
      {
        id: source.id,
        kind: source.kind,
        src: state.url,
        alt: source.alt,
        error: state.phase === 'error' ? t(historyErrorMessage(state.error)) : undefined,
      },
    ];
  });
  return (
    <HistoryMediaContext value={resource}>
      <MediaGallery items={gallery} onSelect={select}>
        {children}
      </MediaGallery>
    </HistoryMediaContext>
  );
}
