import { QueryReadError, runQueryRead } from '../../lib/query';
import type { z } from 'zod';
import { identityHeaders, maxMediaBytes } from './contract';
import { fetchPageApi, pageLanguageHeaders } from '../../lib/page-language';
import {
  generationDetailSchema,
  generationIdPattern,
  generationPageSchema,
  historyAssetPath,
  historyCursorSchema,
  historyMimeAllowed,
  historyReferenceRoleAllowed,
  historyRetryAfterSeconds,
  historyPath,
  historyQuery,
  historyTargetSchema,
  type GenerationDetail,
  type GenerationPage,
  type GenerationSummary,
  type HistoryAsset,
  type HistoryScope,
} from './history-contract';

export class HistoryReadError extends QueryReadError {
  constructor(
    readonly status: number,
    readonly code?: string,
    readonly retryAfterSeconds?: number,
  ) {
    super({
      kind: historyFailureKind(status, code),
      httpStatus: status,
      upstreamCode: code,
      retryAfterSeconds,
    });
  }
}

function historyFailureKind(status: number, code?: string) {
  if (status === 401) return 'unauthenticated';
  if (status === 409 && code === 'playground_history_unavailable') return 'session-changed';
  if (status === 403) return 'forbidden';
  if (status === 429) return 'rate-limited';
  if (status === 502) return 'invalid-response';
  if (status >= 500) return 'network';
  return 'business';
}

interface HistoryReadOptions {
  signal: AbortSignal;
  fetcher?: typeof fetch;
}

export async function fetchPlaygroundHistory(
  scope: HistoryScope,
  { cursor, limit = 20, ...options }: HistoryReadOptions & { cursor?: string; limit?: number },
): Promise<GenerationPage> {
  validateScope(scope);
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50 ||
    (cursor !== undefined && !historyCursorSchema.safeParse(cursor).success)
  )
    throw new HistoryReadError(400);
  const query = historyQuery(scope);
  query.set('limit', String(limit));
  if (cursor !== undefined) query.set('cursor', cursor);
  const page = await readHistoryJson(`${historyPath}?${query}`, scope, {
    ...options,
    schema: generationPageSchema,
  });
  if (
    page.items.length > limit ||
    new Set(page.items.map(({ id }) => id)).size !== page.items.length
  )
    throw new HistoryReadError(502);
  page.items.forEach((item) => validateGeneration(item, scope));
  return page;
}

export async function fetchPlaygroundGeneration(
  scope: HistoryScope,
  generationId: string,
  options: HistoryReadOptions,
): Promise<GenerationDetail> {
  validateScope(scope);
  if (!generationIdPattern.test(generationId)) throw new HistoryReadError(400);
  const detail = await readHistoryJson(
    `${historyPath}/${generationId}?${historyQuery(scope)}`,
    scope,
    {
      ...options,
      schema: generationDetailSchema,
    },
  );
  validateGeneration(detail, scope);
  if (detail.id !== generationId || detail.input_available !== (detail.input !== null))
    throw new HistoryReadError(502);
  const assets = [...detail.artifacts, ...(detail.input?.reference_assets ?? [])];
  if (new Set(assets.map(({ key }) => key)).size !== assets.length) throw new HistoryReadError(502);
  const indices = new Map<string, number>();
  for (const asset of detail.input?.reference_assets ?? []) {
    if (
      !historyReferenceRoleAllowed(detail.operation, asset.role) ||
      asset.index !== (indices.get(asset.role) ?? 0) ||
      (['first_frame', 'last_frame'].includes(asset.role) && asset.index !== 0)
    )
      throw new HistoryReadError(502);
    indices.set(asset.role, asset.index + 1);
    validateAsset(asset, detail.id, scope);
  }
  return detail;
}

export async function fetchPlaygroundHistoryAsset(
  scope: HistoryScope,
  generationId: string,
  { asset, ...options }: HistoryReadOptions & { asset: HistoryAsset },
): Promise<Blob> {
  validateScope(scope);
  validateAsset(asset, generationId, scope);
  if (asset.expires_at !== null && asset.expires_at <= Date.now() / 1000)
    throw new HistoryReadError(410);
  if (asset.availability === 'expired') throw new HistoryReadError(410);
  if (asset.availability === 'pending') throw new HistoryReadError(409);
  if (asset.availability === 'unavailable')
    throw new HistoryReadError(503, 'generation_artifacts_unavailable');
  if (asset.availability !== 'available') throw new HistoryReadError(404);
  const response = await readResponse(
    historyAssetPath(scope, generationId, asset.key),
    scope,
    options,
  );
  const mime = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (!historyMimeAllowed(asset, mime) || mime !== asset.mime_type || response.status !== 200) {
    void response.body?.cancel().catch(() => {});
    throw new HistoryReadError(502);
  }
  const bytes = await readBody(response, maxMediaBytes, options.signal);
  if (bytes.length === 0) throw new HistoryReadError(502);
  return new Blob([bytes], { type: mime });
}

function validateScope(scope: HistoryScope) {
  const { identity, ...target } = scope;
  if (!historyTargetSchema.safeParse(target).success || !identity.id || !identity.issuer)
    throw new HistoryReadError(400);
}

function validateGeneration(item: GenerationSummary, scope: HistoryScope) {
  if (
    item.model !== scope.expectedModelId ||
    item.kind !== scope.kind ||
    item.id !== item.request_id ||
    !item.operation.startsWith(`${scope.kind}.`)
  )
    throw new HistoryReadError(502);
  if (item.failure && item.failure.message !== 'Generation failed') throw new HistoryReadError(502);
  if (new Set(item.artifacts.map(({ key }) => key)).size !== item.artifacts.length)
    throw new HistoryReadError(502);
  item.artifacts.forEach((asset) => {
    const type =
      item.operation === 'audio.transcribe' || item.operation === 'audio.translate'
        ? 'text'
        : item.kind;
    if (asset.type !== type) throw new HistoryReadError(502);
    validateAsset(asset, item.id, scope);
  });
}

function validateAsset(asset: HistoryAsset, id: string, scope: HistoryScope) {
  if (
    (asset.availability === 'available') !== (asset.content_url !== null) ||
    (asset.content_url !== null &&
      (asset.content_url !== historyAssetPath(scope, id, asset.key) ||
        !historyMimeAllowed(asset, asset.mime_type)))
  )
    throw new HistoryReadError(502);
}

async function readResponse(path: string, scope: HistoryScope, options: HistoryReadOptions) {
  options.signal.throwIfAborted();
  const response = await (options.fetcher ?? fetchPageApi)(path, {
    method: 'GET',
    headers: pageLanguageHeaders(identityHeaders(scope.identity), scope.locale),
    signal: options.signal,
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
  });
  if (options.signal.aborted) {
    void response.body?.cancel().catch(() => {});
    options.signal.throwIfAborted();
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new HistoryReadError(
      response.status,
      response.headers.get('X-OneAster-Playground-Error') ?? undefined,
      response.status === 429
        ? historyRetryAfterSeconds(response.headers.get('Retry-After'))
        : undefined,
    );
  }
  return response;
}

async function readHistoryJson<T>(
  path: string,
  scope: HistoryScope,
  options: HistoryReadOptions & { schema: z.ZodType<T> },
) {
  try {
    return await runQueryRead((signal) => readJson(path, scope, { ...options, signal }), {
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal.aborted) throw options.signal.reason;
    if (error instanceof HistoryReadError) throw error;
    throw new HistoryReadError(
      error instanceof QueryReadError && error.kind === 'timeout' ? 504 : 503,
    );
  }
}

async function readJson<T>(
  path: string,
  scope: HistoryScope,
  options: HistoryReadOptions & { schema: z.ZodType<T> },
) {
  const response = await readResponse(path, scope, options);
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    void response.body?.cancel().catch(() => {});
    throw new HistoryReadError(502);
  }
  const bytes = await readBody(response, 1024 * 1024, options.signal);
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    const parsed = options.schema.safeParse(value);
    if (!parsed.success) throw new HistoryReadError(502);
    return parsed.data;
  } catch {
    throw new HistoryReadError(502);
  }
}

async function readBody(response: Response, maximum: number, signal: AbortSignal) {
  const length = response.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maximum)) {
    void response.body?.cancel().catch(() => {});
    throw new HistoryReadError(502);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new HistoryReadError(502);
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) throw new HistoryReadError(502);
      chunks.push(value);
    }
    if (length !== null && size !== Number(length)) throw new HistoryReadError(502);
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}
