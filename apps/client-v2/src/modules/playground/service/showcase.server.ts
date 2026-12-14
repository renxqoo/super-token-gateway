import { createDeadline, runAbortable } from '../../../lib/async';
import 'server-only';

import { ContentReadError } from '../../../lib/content/server';
import { getLanguagePublication } from '../../../i18n/server';
import { getPublishedModel, readModelCatalog } from '../../models/server';
import type { ModelShowcase } from '../../models';
import { projectPlaygroundModel, projectVisualPlayground } from './model-projection.server';
import { supportsShowcaseRecipe } from '../showcase-eligibility';
import { readShowcaseReference } from './showcase-reference.server';
import { z } from 'zod';
import type { VisualCapabilities } from '../contract';

import { ShowcaseError, type ShowcaseQuery } from './showcase-contract.server';
const querySchema = z.strictObject({
  locale: z
    .string()
    .min(2)
    .max(100)
    .regex(/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/),
  modelSlug: z
    .string()
    .max(120)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  versionId: z.uuid(),
  showcaseId: z.uuid(),
});
export function showcaseQuery(url: string, reference: boolean): ShowcaseQuery {
  const params = new URL(url).searchParams;
  const schema = reference ? querySchema.extend({ referenceId: z.uuid() }) : querySchema;
  const parsed = schema.safeParse(Object.fromEntries(params));
  if (!parsed.success || [...params.keys()].some((key) => params.getAll(key).length !== 1))
    throw new ShowcaseError(400, 'invalidShowcaseQuery');
  return parsed.data;
}
export async function readCurrentShowcase(query: ShowcaseQuery, signal: AbortSignal) {
  const languages = await getLanguagePublication(signal);
  signal.throwIfAborted();
  if (!languages.locales.some((locale) => locale.code === query.locale))
    throw new ShowcaseError(400, 'invalidShowcaseQuery');
  const model = await getPublishedModel(query.locale, query.modelSlug, signal);
  signal.throwIfAborted();
  if (model.revision !== query.versionId) throw new ShowcaseError(409, 'showcaseChanged');
  const showcase = model.showcase.find((item) => item.id === query.showcaseId);
  if (!showcase) throw new ShowcaseError(404, 'showcaseNotFound');
  return { model, showcase };
}
export function publicShowcase(item: ModelShowcase) {
  const { assets: _, ...showcase } = item;
  return { ...showcase, provenance: showcase.provenance ?? {} };
}
async function manifest(query: ShowcaseQuery, signal: AbortSignal) {
  const { model, showcase } = await readCurrentShowcase(query, signal);
  const kind = showcase.mediaType === 'video' ? 'video' : 'image';
  const projection = projectVisualPlayground(
    kind,
    projectPlaygroundModel(
      model,
      await readModelCatalog(model.modelId, signal, query.locale),
      query.locale,
    ),
    { resolution: '', aspectRatio: '', durationInSeconds: '' },
  );
  const capabilities = projection.capabilities ?? null;
  const rates = projection.rates ?? [];
  const availability = showcaseAvailability(showcase, capabilities);
  return {
    modelDocumentId: model.id,
    modelVersionId: model.revision,
    modelId: model.modelId,
    showcase: publicShowcase(showcase),
    media: showcase.assets,
    capabilities,
    rates,
    availability,
  };
}
export async function creationShowcaseResponse(request: Request, reference = false) {
  const deadline = createDeadline(15000, { signal: request.signal });
  const { signal } = deadline;
  try {
    signal.throwIfAborted();
    const query = showcaseQuery(request.url, reference);
    const response = await runAbortable(signal, () =>
      reference
        ? readShowcaseReference(query, signal, readCurrentShowcase)
        : manifest(query, signal).then((value) => {
            const body = JSON.stringify(value);
            if (new TextEncoder().encode(body).length > 256 * 1024)
              throw new ShowcaseError(503, 'showcaseUnavailable');
            return new Response(body, {
              headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
            });
          }),
    );
    return response;
  } catch (error) {
    const failure = showcaseFailure(error, signal);
    return Response.json(
      { error: { code: failure.code } },
      {
        status: failure.status,
        headers: {
          'Cache-Control': 'no-store',
          ...retryHeaders(failure.retryAfter),
        },
      },
    );
  } finally {
    deadline.cancel();
  }
}

function showcaseAvailability(showcase: ModelShowcase, capabilities: VisualCapabilities | null) {
  if (showcase.usage === 'preview') return { state: 'preview-only', reason: 'previewOnly' };
  if (!capabilities) return { state: 'unavailable', reason: 'capabilityUnavailable' };
  if (showcase.recipe && supportsShowcaseRecipe(showcase.recipe, capabilities))
    return { state: 'ready', reason: null };
  return { state: 'unavailable', reason: 'unsupportedRecipe' };
}
function showcaseFailure(error: unknown, signal: AbortSignal) {
  if (error instanceof ShowcaseError) return error;
  if (error instanceof ContentReadError && error.upstreamStatus === 429)
    return new ShowcaseError(429, 'showcaseLimited', error.retryAfter);
  if (error instanceof ContentReadError && error.reason === 'not-found')
    return new ShowcaseError(404, 'showcaseNotFound');
  return new ShowcaseError(signal.aborted ? 504 : 503, 'showcaseUnavailable');
}

function retryHeaders(value?: string): Record<string, string> {
  if (
    value &&
    value.length <= 128 &&
    (/^\d+$/.test(value) || new Date(value).toUTCString() === value)
  )
    return { 'Retry-After': value };
  return {};
}
