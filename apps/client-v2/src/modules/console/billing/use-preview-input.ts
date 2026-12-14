'use client';

import { hashKey, type QueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useAccountQueryScope } from '../../../lib/query';
import { useDebouncedValue } from '../../../lib/use-debounced-value';

const preparationsByClient = new WeakMap<QueryClient, Set<string>>();

export function previewPreparations(client: QueryClient) {
  let preparations = preparationsByClient.get(client);
  if (!preparations) {
    preparations = new Set<string>();
    preparationsByClient.set(client, preparations);
  }
  return preparations;
}

export function useInactivePreview(
  key: readonly unknown[],
  enabled: boolean,
  preparing: Set<string>,
) {
  const { client } = useAccountQueryScope();
  const hash = hashKey(key);
  useEffect(() => {
    if (!enabled) void clearInactivePreview(client, hash, preparing);
  }, [client, enabled, hash, preparing]);
}

export async function clearInactivePreview(
  client: QueryClient,
  hash: string,
  preparing: Set<string>,
) {
  if (preparing.has(hash)) return;
  const cache = client.getQueryCache();
  const resource = cache.get(hash);
  if (!resource || resource.isActive()) return;
  await client.cancelQueries({ predicate: (query) => query === resource });
  if (cache.get(hash) === resource && !resource.isActive() && !preparing.has(hash))
    client.removeQueries({ predicate: (query) => query === resource });
}
interface PreviewAmountInput {
  value: string | null;
  raw: string;
  boundary: unknown;
  mode: 'preset' | 'custom';
  active: boolean;
}
interface PreviewAmountDraft extends PreviewAmountInput {
  generation: number;
  deferred: boolean;
}
export function usePreviewAmount(input: PreviewAmountInput) {
  const { value, mode, active } = input;
  const [draft, setDraft] = useState({
    ...input,
    generation: 0,
    deferred: mode === 'custom',
  });
  const debounced = useDebouncedValue(
    draft,
    300,
    draft.active && draft.value !== null && draft.deferred,
  );
  const readyGeneration = debounced.ready ? debounced.value.generation : -1;
  if (previewAmountChanged(draft, input)) setDraft(nextPreviewDraft(draft, input, readyGeneration));
  return {
    ready: active && value !== null && (!draft.deferred || debounced.ready),
    generation: draft.generation,
  };
}

function previewAmountChanged(draft: PreviewAmountDraft, input: PreviewAmountInput) {
  return (
    draft.value !== input.value ||
    draft.raw !== input.raw ||
    draft.boundary !== input.boundary ||
    draft.mode !== input.mode ||
    draft.active !== input.active
  );
}

function nextPreviewDraft(
  draft: PreviewAmountDraft,
  input: PreviewAmountInput,
  readyGeneration: number,
): PreviewAmountDraft {
  const changedSelection = draft.value !== input.value || draft.mode !== input.mode;
  const changedBoundary = draft.boundary !== input.boundary;
  const stillWaiting = draft.deferred && readyGeneration !== draft.generation;
  return {
    ...input,
    deferred: input.mode === 'custom' && (changedSelection || stillWaiting),
    generation:
      draft.generation +
      Number(changedSelection || changedBoundary || (input.active && !draft.active)),
  };
}
