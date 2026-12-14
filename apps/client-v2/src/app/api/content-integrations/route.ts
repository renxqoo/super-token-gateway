import { cookies } from 'next/headers';
import {
  PREVIEW_COOKIE,
  MODEL_PREVIEW_HEADERS,
  validPreviewGrant,
} from '../../../modules/model-content/server';
import { ContentReadError } from '../../../lib/content/server';
import { readModelIntegrations } from '../../../modules/models/server';

export async function GET(request: Request) {
  const query = integrationQuery(request);
  if (!query) return failure(400);
  const preview = query.get('preview') === '1';
  const grant = preview ? (await cookies()).get(PREVIEW_COOKIE)?.value : undefined;
  if (preview && !validPreviewGrant(grant)) return failure(401, true);
  const selection = Object.fromEntries(
    [...query].filter(([key]) => key !== 'slug' && key !== 'locale' && key !== 'preview'),
  );
  try {
    const data = await readModelIntegrations(query.get('slug') ?? '', query.get('locale') ?? '', {
      selection,
      signal: request.signal,
      grant,
    });
    return Response.json(data, {
      headers: preview ? MODEL_PREVIEW_HEADERS : { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return failure(errorStatus(error), preview);
  }
}

function failure(status: number, preview = false) {
  return Response.json(
    { error: 'integration_unavailable' },
    { status, headers: preview ? MODEL_PREVIEW_HEADERS : { 'Cache-Control': 'no-store' } },
  );
}

function integrationQuery(request: Request) {
  const query = new URL(request.url).searchParams;
  const allowed = ['slug', 'locale', 'exampleId', 'recipeKey', 'preview'];
  if (
    [...query.keys()].some((key) => !allowed.includes(key) || query.getAll(key).length !== 1) ||
    !query.has('slug') ||
    !query.has('locale')
  )
    return null;
  if (query.has('preview') && query.get('preview') !== '1') return null;
  return query;
}
function errorStatus(error: unknown) {
  if (error instanceof ContentReadError && error.reason === 'not-found') return 404;
  if (error instanceof ContentReadError && error.reason === 'rejected') return 400;
  return 503;
}
