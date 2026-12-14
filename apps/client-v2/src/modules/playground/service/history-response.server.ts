import 'server-only';
import { z } from 'zod';
import { maxMediaBytes } from '../contract';
import { historyRetryAfterSeconds, type HistoryErrorCode } from '../history-contract';
import type { Core } from './core.server';
import { PlaygroundError, rejectRequest } from './errors.server';
import { readBytes, readJson } from './read-body.server';

const errorEnvelope = z.strictObject({
  error: z.strictObject({
    code: z.string().min(1).max(128),
    message: z.string().max(2048),
    type: z.string().max(128).optional(),
  }),
});
interface ResponseContext {
  kind: 'list' | 'detail' | 'asset';
  native?: boolean;
  range?: string | null;
}

export function historyUnavailable(): never {
  return rejectRequest(503, 'playground_history_unavailable');
}

export async function requestHistory(core: Core, path: string, init?: RequestInit) {
  try {
    return await core.request(path, init);
  } catch {
    core.signal.throwIfAborted();
    return historyUnavailable();
  }
}

export async function readHistoryJson(core: Core, path: string, kind: 'list' | 'detail' = 'list') {
  const response = await core.request(path);
  try {
    await assertHistoryResponse(response, core, { kind });
    return await readResponseJson(response, core.signal);
  } finally {
    void response.body?.cancel().catch(() => {});
  }
}

export async function assertHistoryResponse(
  response: Response,
  core: Core,
  context: ResponseContext,
) {
  if (response.ok) return;
  if (response.status === 401 || response.status === 403) rejectRequest(response.status);
  if (response.status === 429)
    throw new PlaygroundError(429, 'playground_history_unavailable', {
      retryAfterSeconds: historyRetryAfterSeconds(response.headers.get('Retry-After')),
    });
  if (response.status === 416 && context.kind === 'asset' && context.range) {
    const contentRange = safeUnsatisfiedRange(response.headers.get('Content-Range'));
    if (contentRange)
      throw new PlaygroundError(416, 'playground_history_unavailable', { contentRange });
    historyUnavailable();
  }
  const parsed = errorEnvelope.safeParse(await readResponseJson(response, core.signal));
  if (!parsed.success) historyUnavailable();
  const { code, type } = parsed.data.error;
  if (type !== undefined && type !== code) historyUnavailable();
  const safeCode = responseErrorCode(response.status, code, context);
  if (!safeCode) historyUnavailable();
  rejectRequest(response.status, safeCode);
}

function responseErrorCode(
  status: number,
  code: string,
  context: ResponseContext,
): HistoryErrorCode | undefined {
  if (status === 400 && code === 'invalid_generation_query') return code;
  if (
    status === 503 &&
    (code === 'generation_storage_unavailable' || code === 'generation_artifacts_unavailable')
  )
    return code;
  if (context.kind === 'detail' && status === 404 && code === 'generation_not_found') return code;
  if (context.kind === 'asset')
    return assetErrorCode(status, context.native ? nativeErrorCode(code) : code);
  return undefined;
}

function assetErrorCode(status: number, code: string): HistoryErrorCode | undefined {
  if (status === 404 && code === 'generation_asset_not_found') return code;
  if (status === 409 && code === 'generation_not_ready') return code;
  if (status === 410 && code === 'generation_asset_expired') return code;
  if (status === 503 && code === 'generation_artifacts_unavailable') return code;
  return undefined;
}

function nativeErrorCode(code: string) {
  switch (code) {
    case 'artifact_not_found':
      return 'generation_asset_not_found';
    case 'artifact_not_ready':
      return 'generation_not_ready';
    case 'artifact_gone':
      return 'generation_asset_expired';
    case 'artifact_plugin_unavailable':
    case 'artifact_upstream_busy':
      return 'generation_artifacts_unavailable';
    default:
      return code;
  }
}

async function readResponseJson(response: Response, signal: AbortSignal) {
  try {
    if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? ''))
      historyUnavailable();
    const bytes = await readBytes(response, 1024 * 1024, signal);
    const length = response.headers.get('content-length');
    if (length !== null && bytes.length !== Number(length)) historyUnavailable();
    return readJson(bytes);
  } catch {
    signal.throwIfAborted();
    return historyUnavailable();
  }
}

function safeUnsatisfiedRange(value: string | null): string | undefined {
  const match = /^bytes \*\/(\d+)$/.exec(value ?? '');
  if (!match || !Number.isSafeInteger(Number(match[1])) || Number(match[1]) > maxMediaBytes)
    return undefined;
  return `bytes */${Number(match[1])}`;
}
