import { createDeadline, runAbortable } from '../../lib/async';
import { fetchPageApi } from '../../lib/page-language';
import { QueryObserver, type QueryClient } from '@tanstack/react-query';
import { queryGcTime, runQueryRead } from '../../lib/query';
import type { z } from 'zod';
import type { PlaygroundModel, PlaygroundRate, VisualCapabilities } from './contract';
import type { ModelShowcase, ShowcaseRecipe } from '../models';
import { supportsShowcaseRecipe } from './showcase-eligibility';
import { prepareReferenceImage } from './reference-images';
import type { CreationSource } from './creation-source';
import { manifestSchema } from './showcase-manifest-schema';
import { boundedBytes, sha256 } from './showcase-bytes';
import { ShowcasePreparationError } from './showcase-errors';
export { ShowcasePreparationError } from './showcase-errors';

export interface PreparedShowcase {
  recipe: ShowcaseRecipe;
  files: File[];
  capabilities: VisualCapabilities;
  rates: PlaygroundRate[];
  source: CreationSource;
}
export async function prepareShowcase(
  model: PlaygroundModel,
  item: ModelShowcase,
  { signal: cancellation, queryClient: client }: { signal: AbortSignal; queryClient: QueryClient },
): Promise<PreparedShowcase> {
  const lifetime = createDeadline(30000, { signal: cancellation });
  const { signal } = lifetime;
  try {
    signal.throwIfAborted();
    return await runAbortable(signal, () => prepareReadyShowcase({ model, item }, signal, client));
  } catch (error) {
    if (cancellation.aborted) throw cancellation.reason;
    throw error instanceof ShowcasePreparationError
      ? error
      : new ShowcasePreparationError('referenceFailed');
  } finally {
    lifetime.cancel();
  }
}
async function prepareReadyShowcase(
  { model, item }: { model: PlaygroundModel; item: ModelShowcase },
  signal: AbortSignal,
  client: QueryClient,
): Promise<PreparedShowcase> {
  const query = showcaseParameters(model, item);
  const manifest = await readManifest(client, { query, model, item }, signal);
  const files = await prepareFiles(manifest, query, signal);
  signal.throwIfAborted();
  return {
    recipe: manifest.recipe,
    files,
    capabilities: manifest.capabilities,
    rates: manifest.rates,
    source: {
      modelDocumentId: manifest.modelDocumentId,
      modelVersionId: manifest.modelVersionId,
      showcaseId: item.id,
      recipeHash: manifest.recipeHash,
      applyId: crypto.randomUUID(),
      modified: false,
    },
  };
}
function showcaseParameters(model: PlaygroundModel, item: ModelShowcase) {
  if (!model.versionId || !model.documentId || item.usage !== 'remix')
    throw new ShowcasePreparationError('recipeUnavailable');
  return new URLSearchParams({
    locale: model.locale,
    modelSlug: model.slug,
    versionId: model.versionId,
    showcaseId: item.id,
  });
}
async function showcaseFetch(
  path: string,
  signal: AbortSignal,
  failure: 'recipeUnavailable' | 'referenceFailed',
) {
  const response = await fetchPageApi(path, {
    signal,
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new ShowcasePreparationError(response.status === 409 ? 'showcaseChanged' : failure);
  }
  return response;
}
async function loadManifest(
  { query, model, item }: { query: URLSearchParams; model: PlaygroundModel; item: ModelShowcase },
  signal: AbortSignal,
) {
  const response = await showcaseFetch(
    `/api/creation/showcase?${query}`,
    signal,
    'recipeUnavailable',
  );
  const bytes = await boundedBytes(response, 256 * 1024, signal);
  const manifest = manifestSchema.parse(
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
  );
  if (
    manifest.modelDocumentId !== model.documentId ||
    manifest.modelVersionId !== model.versionId ||
    manifest.modelId !== model.id ||
    manifest.showcase.id !== item.id ||
    manifest.showcase.recipeHash !== item.recipeHash
  )
    throw new ShowcasePreparationError('showcaseChanged');
  const { recipe, recipeHash } = manifest.showcase;
  const { capabilities } = manifest;
  if (
    manifest.availability.state !== 'ready' ||
    !recipe ||
    !recipeHash ||
    !capabilities ||
    capabilities.modelId !== model.id ||
    !supportsShowcaseRecipe(recipe, capabilities)
  )
    throw new ShowcasePreparationError('recipeUnavailable');
  const ready = { ...manifest, recipe, recipeHash, capabilities };
  await verifyRecipe(ready);
  signal.throwIfAborted();
  return ready;
}
type ReadyManifest = z.infer<typeof manifestSchema> & {
  recipe: ShowcaseRecipe;
  recipeHash: string;
  capabilities: VisualCapabilities;
};

async function readManifest(
  client: QueryClient,
  input: { query: URLSearchParams; model: PlaygroundModel; item: ModelShowcase },
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const observer = new QueryObserver(client, manifestOptions(input));
  const unsubscribe = observer.subscribe(() => {});
  try {
    signal.throwIfAborted();
    const result = await runAbortable(signal, () =>
      observer.refetch({ cancelRefetch: false, throwOnError: true }),
    );
    signal.throwIfAborted();
    if (!result.data) throw new ShowcasePreparationError('recipeUnavailable');
    return result.data;
  } finally {
    unsubscribe();
    observer.destroy();
  }
}
function manifestOptions(input: {
  query: URLSearchParams;
  model: PlaygroundModel;
  item: ModelShowcase;
}) {
  const { model, item } = input;
  return {
    queryKey: [
      'public',
      'playground',
      'showcase',
      model.locale,
      model.id,
      model.slug,
      model.documentId,
      model.versionId,
      item.id,
      item.recipeHash,
    ],
    queryFn: ({ signal }: { signal: AbortSignal }) => readVerifiedManifest(input, signal),
    staleTime: 0,
    gcTime: queryGcTime(0),
    enabled: false,
    retry: false,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  };
}
async function readVerifiedManifest(
  input: { query: URLSearchParams; model: PlaygroundModel; item: ModelShowcase },
  signal: AbortSignal,
) {
  const outcome = await runQueryRead(
    async (requestSignal) => {
      try {
        return { data: await loadManifest(input, requestSignal) };
      } catch (error) {
        requestSignal.throwIfAborted();
        if (error instanceof ShowcasePreparationError) return { error };
        throw error;
      }
    },
    { signal, retry: false },
  );
  if (outcome.error) throw outcome.error;
  return outcome.data;
}
async function verifyRecipe(manifest: ReadyManifest) {
  const { recipe } = manifest;
  const references = recipe.references.map((reference) => {
    const asset = manifest.media[reference.media];
    if (!asset || asset.bindingId !== reference.media)
      throw new ShowcasePreparationError('referenceFailed');
    return {
      role: reference.role,
      mediaDocumentId: asset.mediaDocumentId,
      digest: asset.digest,
      mimeType: asset.mimeType,
    };
  });
  const original = {
    modelId: manifest.modelId,
    operation: recipe.operation,
    prompt: recipe.prompt,
    settings: recipe.settings,
    references,
  };
  if ((await hashRecipe(original)) !== manifest.recipeHash)
    throw new ShowcasePreparationError('referenceFailed');
}
async function prepareFiles(manifest: ReadyManifest, query: URLSearchParams, signal: AbortSignal) {
  const files = new Map<number, File>();
  let cursor = 0;
  async function worker() {
    for (;;) {
      signal.throwIfAborted();
      const index = cursor++;
      const reference = manifest.recipe.references[index];
      if (!reference) return;
      files.set(index, await downloadReference(manifest, reference, { query, signal }));
    }
  }
  await Promise.all([worker(), worker()]);
  return manifest.recipe.references.map((_, index) => {
    const file = files.get(index);
    if (!file) throw new ShowcasePreparationError('referenceFailed');
    return file;
  });
}
async function downloadReference(
  manifest: ReadyManifest,
  reference: ShowcaseRecipe['references'][number],
  { query, signal }: { query: URLSearchParams; signal: AbortSignal },
) {
  const asset = manifest.media[reference.media];
  const download = new URLSearchParams(query);
  download.set('referenceId', reference.id);
  const response = await showcaseFetch(
    `/api/creation/showcase-reference?${download}`,
    signal,
    'referenceFailed',
  );
  if (response.headers.get('content-type') !== asset.mimeType || asset.bytes > 8 * 1024 * 1024) {
    await response.body?.cancel();
    throw new ShowcasePreparationError('referenceFailed');
  }
  const bytes = await boundedBytes(response, Math.min(asset.bytes, 8 * 1024 * 1024), signal);
  if (bytes.length !== asset.bytes || (await sha256(bytes)) !== asset.digest)
    throw new ShowcasePreparationError('referenceFailed');
  return prepareReferenceImage(
    new File([bytes], `${reference.id}.${asset.mimeType.split('/')[1]}`, { type: asset.mimeType }),
    signal,
    {
      maxBytes: Math.min(8 * 1024 * 1024, manifest.capabilities.referenceMaxBytes ?? Infinity),
      maxDimension: Math.min(8192, manifest.capabilities.referenceMaxDimension ?? Infinity),
    },
  );
}
export async function hashRecipe(value: unknown) {
  return sha256(new TextEncoder().encode(JSON.stringify(canonical(value))));
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .toSorted(([a], [b]) => compareKeys(a, b))
        .map(([key, child]) => [key, canonical(child)]),
    );
  return value;
}
function compareKeys(a: string, b: string) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}
