'use client';
import { fetchPageApi } from '../../../lib/page-language';
import { useQuery } from '@tanstack/react-query';
import { contentBudgets } from '../../../lib/content/content-policy';
import {
  queryGcTime,
  QueryReadError,
  runQueryRead,
  usePublicQueryClient,
} from '../../../lib/query';
import { parseIntegrationExamples } from './integration-contract';
import type { PublicIntegrationExamples } from '../../../lib/content/contracts.generated';

interface Options {
  target: string | null;
  modelId: string;
  initial: PublicIntegrationExamples | null;
  initialTarget: string | null;
  dataUpdatedAt?: number;
}

export function useIntegrationExamples({
  target,
  modelId,
  initial,
  initialTarget,
  dataUpdatedAt,
}: Options) {
  const client = usePublicQueryClient();
  const result = useQuery(
    {
      queryKey: ['public', 'models', 'integration', modelId, target, dataUpdatedAt ?? null],
      enabled: target !== null,
      initialData:
        target !== null && target === initialTarget && initial?.modelId === modelId
          ? initial
          : undefined,
      initialDataUpdatedAt: dataUpdatedAt,
      staleTime: 300000,
      gcTime: queryGcTime(300000),
      retry: false,
      refetchOnWindowFocus: false,
      queryFn: ({ signal }) => readIntegrationExamples(target, modelId, signal),
    },
    client,
  );
  return {
    data: target && !result.isError ? (result.data ?? null) : null,
    failure: integrationFailure(result.error),
    retry: () => void result.refetch(),
  };
}

function integrationFailure(error: Error | null) {
  if (!error) return null;
  return error instanceof QueryReadError && error.httpStatus === 404
    ? ('not-found' as const)
    : ('unavailable' as const);
}

function readIntegrationExamples(target: string | null, modelId: string, signal: AbortSignal) {
  return runQueryRead(
    async (readSignal) => {
      if (!target) throw new QueryReadError({ kind: 'validation' });
      const response = await fetchPageApi(target, {
        cache: 'no-store',
        credentials: 'same-origin',
        signal: readSignal,
      });
      if (!response.ok) throw new QueryReadError({ kind: 'business', httpStatus: response.status });
      try {
        const examples = parseIntegrationExamples(await response.json());
        const query = new URL(target, 'https://oneaster.invalid').searchParams;
        if (
          examples.modelId !== modelId ||
          examples.exampleId !== query.get('exampleId') ||
          examples.recipeKey !== query.get('recipeKey')
        )
          throw new Error('Integration identity changed');
        return examples;
      } catch {
        throw new QueryReadError({ kind: 'invalid-response' });
      }
    },
    { signal, budgetMs: contentBudgets.jsonTimeoutMilliseconds, retry: false },
  );
}
