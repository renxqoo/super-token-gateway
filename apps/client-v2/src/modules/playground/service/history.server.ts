import { createDeadline } from '../../../lib/async';
import 'server-only';
import { ContentReadError } from '../../../lib/content/server';
import type { PublishedModel } from '../../models/server';
import type { AuthenticatedAccess } from '../../auth/server';
import {
  generationIdPattern,
  generationPageSchema,
  generationDetailSchema,
  historyAssetKeyPattern,
  historyCursorSchema,
  historyTargetSchema,
  type HistoryTarget,
} from '../history-contract';
import { createCore, type Core } from './core.server';
import { rejectRequest } from './errors.server';
import { historyUnavailable, readHistoryJson, requestHistory } from './history-response.server';
import {
  projectHistoryDetail,
  projectHistoryGeneration,
  readHistoryContent,
  validateHistoryDetail,
  validateHistoryGeneration,
} from './history-content.server';

export interface HistoryRoute {
  generationId?: string;
  assetKey?: string;
}
type HistoryModel = Pick<PublishedModel, 'modelId' | 'modelKind'>;

interface HistoryOptions {
  readModel: (locale: string, slug: string, signal: AbortSignal) => Promise<HistoryModel>;
  headers: Headers;
  route?: HistoryRoute;
  fetcher?: typeof fetch;
}
interface HistoryInput {
  target: HistoryTarget;
  limit: number;
  cursor: string | null;
}

export async function readPlaygroundHistory(
  request: Request,
  access: AuthenticatedAccess,
  options: HistoryOptions,
) {
  const input = readHistoryQuery(request, options.route ?? {});
  const deadline = createDeadline(access.timeoutMs, { signal: request.signal });
  const { signal } = deadline;
  try {
    await assertPublication(input.target, options.readModel, signal);
    const transport = createCore(access, signal, {
      fetcher: options.fetcher,
      acceptStatuses: [400, 401, 403, 404, 405, 409, 410, 416, 429, 500, 501, 502, 503, 504],
    });
    const core: Core = {
      ...transport,
      request: (path, init) => requestHistory(transport, path, init),
    };
    return await readHistoryResult(request, input, { core, ...options });
  } catch (error) {
    if (!request.signal.aborted && signal.aborted) historyUnavailable();
    throw error;
  } finally {
    deadline.dispose();
  }
}

async function assertPublication(
  target: HistoryTarget,
  readModel: HistoryOptions['readModel'],
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const model = await readModel(target.locale, target.modelSlug, signal).catch((error) => {
    signal.throwIfAborted();
    if (error instanceof ContentReadError && error.reason === 'not-found')
      rejectRequest(422, 'unavailable');
    return rejectRequest(503, 'preflight');
  });
  signal.throwIfAborted();
  if (model.modelId !== target.expectedModelId) rejectRequest(409, 'modelChanged');
  if (model.modelKind !== target.kind) rejectRequest(422, 'unavailable');
}

async function readHistoryResult(
  request: Request,
  input: HistoryInput,
  { core, route = {}, headers }: HistoryOptions & { core: Core },
) {
  const { target } = input;
  const query = new URLSearchParams({
    model: target.expectedModelId,
    kind: target.kind,
    source: 'playground',
  });
  if (route.generationId) {
    const detail = await readDetail(core, route.generationId, { query, target });
    if (route.assetKey)
      return readHistoryContent(request, detail, { target, key: route.assetKey, core, headers });
    return Response.json(projectHistoryDetail(detail, target), { headers });
  }
  query.set('limit', String(input.limit));
  if (input.cursor) query.set('cursor', input.cursor);
  const parsed = generationPageSchema.safeParse(
    await readHistoryJson(core, `/pg/generations?${query}`),
  );
  if (!parsed.success || parsed.data.items.length > input.limit) historyUnavailable();
  if (new Set(parsed.data.items.map(({ id }) => id)).size !== parsed.data.items.length)
    historyUnavailable();
  return Response.json(
    {
      items: parsed.data.items.map((item) =>
        projectHistoryGeneration(validateHistoryGeneration(item, target), target),
      ),
      next_cursor: parsed.data.next_cursor,
    },
    { headers },
  );
}

function readHistoryQuery(request: Request, route: HistoryRoute): HistoryInput {
  assertHistoryRoute(request, route);
  const query = new URL(request.url).searchParams;
  const fields = [
    'locale',
    'modelSlug',
    'expectedModelId',
    'kind',
    ...(route.generationId ? [] : ['limit', 'cursor']),
  ];
  for (const key of query.keys())
    if (!fields.includes(key) || query.getAll(key).length !== 1) rejectRequest(400, 'invalid');
  const result = historyTargetSchema.safeParse({
    locale: query.get('locale'),
    modelSlug: query.get('modelSlug'),
    expectedModelId: query.get('expectedModelId'),
    kind: query.get('kind'),
  });
  if (!result.success) rejectRequest(400, 'invalid');
  const limit = query.get('limit') ?? '20';
  if (!/^(?:[1-9]|[1-4]\d|50)$/.test(limit)) rejectRequest(400, 'invalid');
  const cursor = query.get('cursor');
  if (cursor !== null && !historyCursorSchema.safeParse(cursor).success)
    rejectRequest(400, 'invalid');
  return { target: result.data, limit: Number(limit), cursor };
}

function assertHistoryRoute(request: Request, route: HistoryRoute) {
  if (request.method !== 'GET' && !(request.method === 'HEAD' && route.assetKey))
    rejectRequest(405);
  if (route.generationId !== undefined && !generationIdPattern.test(route.generationId))
    rejectRequest(404);
  if (
    route.assetKey !== undefined &&
    (!route.generationId || !historyAssetKeyPattern.test(route.assetKey))
  )
    rejectRequest(404);
}

async function readDetail(
  core: Core,
  id: string,
  { query, target }: { query: URLSearchParams; target: HistoryTarget },
) {
  const parsed = generationDetailSchema.safeParse(
    await readHistoryJson(core, `/pg/generations/${id}?${query}`, 'detail'),
  );
  if (!parsed.success || parsed.data.id !== id) historyUnavailable();
  return validateHistoryDetail(parsed.data, target);
}
