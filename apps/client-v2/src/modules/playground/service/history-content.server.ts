import 'server-only';
import { readHistoryCDN } from './history-cdn.server';
import type {
  GenerationDetail,
  GenerationSummary,
  HistoryAsset,
  HistoryTarget,
} from '../history-contract';
import {
  historyAssetPath,
  historyMimeAllowed,
  historyReferenceRoleAllowed,
} from '../history-contract';
import { maxMediaBytes } from '../contract';
import type { Core } from './core.server';
import { rejectRequest } from './errors.server';
import { readBytes } from './read-body.server';
import { assertHistoryResponse, historyUnavailable } from './history-response.server';

export function validateHistoryGeneration<T extends GenerationSummary>(
  item: T,
  target: HistoryTarget,
): T {
  if (
    item.model !== target.expectedModelId ||
    item.kind !== target.kind ||
    item.id !== item.request_id ||
    !item.operation.startsWith(`${target.kind}.`) ||
    new Set(item.artifacts.map(({ key }) => key)).size !== item.artifacts.length
  )
    historyUnavailable();
  for (const asset of item.artifacts) {
    const type =
      item.operation === 'audio.transcribe' || item.operation === 'audio.translate'
        ? 'text'
        : item.kind;
    if (asset.type !== type) historyUnavailable();
    validateAsset(asset, item, target);
  }
  return item;
}

export function validateHistoryDetail(item: GenerationDetail, target: HistoryTarget) {
  validateHistoryGeneration(item, target);
  if (item.input_available !== (item.input !== null)) historyUnavailable();
  const assets = [...item.artifacts, ...(item.input?.reference_assets ?? [])];
  if (new Set(assets.map(({ key }) => key)).size !== assets.length) historyUnavailable();
  const indices = new Map<string, number>();
  for (const asset of item.input?.reference_assets ?? []) {
    if (
      !historyReferenceRoleAllowed(item.operation, asset.role) ||
      asset.index !== (indices.get(asset.role) ?? 0) ||
      (['first_frame', 'last_frame'].includes(asset.role) && asset.index !== 0)
    )
      historyUnavailable();
    indices.set(asset.role, asset.index + 1);
    validateAsset(asset, item, target);
  }
  return item;
}

function validateAsset(asset: HistoryAsset, item: GenerationSummary, target: HistoryTarget) {
  if (asset.delivery && (!('type' in asset) || asset.type !== 'image')) historyUnavailable();
  if ((asset.availability === 'available') !== (asset.content_url !== null)) historyUnavailable();
  if (asset.availability === 'available') {
    if (!historyMimeAllowed(asset, asset.mime_type)) historyUnavailable();
    backendHistoryAssetPath(asset, item, target);
  }
}

export function backendHistoryAssetPath(
  asset: HistoryAsset,
  item: GenerationSummary,
  target: HistoryTarget,
) {
  const path = asset.content_url;
  if (!path || !path.startsWith('/pg/') || /[\\#\s]/.test(path)) historyUnavailable();
  const url = new URL(path, 'https://history.invalid');
  const archived = `/pg/generations/${item.id}/assets/${asset.key}/content`;
  if (path.split('?')[0] === archived && url.pathname === archived) {
    assertAssetQuery(url.searchParams, target);
    return `${archived}?${new URLSearchParams({ model: target.expectedModelId, kind: target.kind, source: 'playground' })}`;
  }
  if ('role' in asset || !item.task_id || url.search) historyUnavailable();
  if (path === `/pg/tasks/${item.task_id}/artifacts/${asset.key}/content`) return path;
  if (
    target.kind === 'video' &&
    asset.type === 'video' &&
    path === `/pg/videos/${item.task_id}/content`
  )
    return path;
  return historyUnavailable();
}

function assertAssetQuery(query: URLSearchParams, target: HistoryTarget) {
  const expected = { model: target.expectedModelId, kind: target.kind, source: 'playground' };
  if ([...query.keys()].length !== 3) historyUnavailable();
  for (const [key, value] of Object.entries(expected)) {
    if (query.getAll(key).length !== 1 || query.get(key) !== value) historyUnavailable();
  }
}

export function projectHistoryGeneration<T extends GenerationSummary>(
  item: T,
  target: HistoryTarget,
): T {
  return {
    ...item,
    failure: item.failure ? { code: 'generation_failed', message: 'Generation failed' } : null,
    artifacts: item.artifacts.map((asset) => projectAsset(asset, item.id, target)),
  };
}

export function projectHistoryDetail(
  item: GenerationDetail,
  target: HistoryTarget,
): GenerationDetail {
  return {
    ...projectHistoryGeneration(item, target),
    input: item.input
      ? {
          ...item.input,
          reference_assets: item.input.reference_assets.map((asset) =>
            projectAsset(asset, item.id, target),
          ),
        }
      : null,
  };
}

function projectAsset<T extends HistoryAsset>(asset: T, id: string, target: HistoryTarget): T {
  return {
    ...asset,
    delivery: undefined,
    content_url: asset.content_url ? historyAssetPath(target, id, asset.key) : null,
  };
}

interface ContentOptions {
  target: HistoryTarget;
  key: string;
  core: Core;
  headers: Headers;
}

export async function readHistoryContent(
  request: Request,
  detail: GenerationDetail,
  { target, key, core, headers }: ContentOptions,
) {
  const asset = [...detail.artifacts, ...(detail.input?.reference_assets ?? [])].find(
    (value) => value.key === key,
  );
  assertReadable(asset);
  const range = request.headers.get('range');
  if (range && !validRange(range)) rejectRequest(416);
  const path = backendHistoryAssetPath(asset, detail, target);
  const response = asset.delivery
    ? await readHistoryCDN(request, asset.delivery, core.signal)
    : await core.request(path, {
        method: request.method,
        headers: range ? { Range: range } : undefined,
      });
  try {
    core.signal.throwIfAborted();
    await assertHistoryResponse(response, core, {
      kind: 'asset',
      native: !path.startsWith('/pg/generations/'),
      range,
    });
    const metadata = contentMetadata(response, asset, range);
    setContentHeaders(headers, metadata, asset.key);
    if (request.method === 'HEAD') return new Response(null, { headers, status: response.status });
    const bytes = await contentBody(response, metadata, core.signal);
    headers.set('Content-Length', String(bytes.length));
    return new Response(new Uint8Array(bytes), { headers, status: response.status });
  } finally {
    void response.body?.cancel().catch(() => {});
  }
}

function assertReadable(asset: HistoryAsset | undefined): asserts asset is HistoryAsset {
  if (!asset) rejectRequest(404, 'generation_asset_not_found');
  if (
    asset.availability === 'expired' ||
    (asset.expires_at !== null && asset.expires_at <= Date.now() / 1000)
  )
    rejectRequest(410, 'generation_asset_expired');
  if (asset.availability === 'pending') rejectRequest(409, 'generation_not_ready');
  if (asset.availability === 'unavailable') rejectRequest(503, 'generation_artifacts_unavailable');
  if (asset.availability !== 'available') rejectRequest(404, 'generation_asset_not_found');
}

function contentMetadata(response: Response, asset: HistoryAsset, range: string | null) {
  const mime = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  const length = response.headers.get('content-length');
  if (
    ![200, 206].includes(response.status) ||
    !historyMimeAllowed(asset, mime) ||
    mime !== asset.mime_type
  )
    historyUnavailable();
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxMediaBytes))
    historyUnavailable();
  const contentRange = response.headers.get('content-range');
  const partialSize = response.status === 206 ? validatePartial(range, contentRange) : null;
  if (response.status === 200 && contentRange !== null) historyUnavailable();
  if (partialSize !== null && length !== null && Number(length) !== partialSize)
    historyUnavailable();
  return {
    mime,
    length,
    contentRange,
    partialSize,
    acceptsRanges: response.headers.get('accept-ranges') === 'bytes',
  };
}

function setContentHeaders(
  headers: Headers,
  metadata: ReturnType<typeof contentMetadata>,
  key: string,
) {
  headers.set('Content-Type', metadata.mime);
  headers.set('Content-Security-Policy', "sandbox; default-src 'none'");
  headers.set('Content-Disposition', `inline; filename="${key}"`);
  if (metadata.contentRange) headers.set('Content-Range', metadata.contentRange);
  if (metadata.length !== null) headers.set('Content-Length', metadata.length);
  if (metadata.acceptsRanges) headers.set('Accept-Ranges', 'bytes');
}

async function contentBody(
  response: Response,
  metadata: ReturnType<typeof contentMetadata>,
  signal: AbortSignal,
) {
  let bytes: Uint8Array;
  try {
    bytes = await readBytes(response, maxMediaBytes, signal);
  } catch {
    signal.throwIfAborted();
    return historyUnavailable();
  }
  if (bytes.length === 0 || (metadata.length !== null && bytes.length !== Number(metadata.length)))
    historyUnavailable();
  if (metadata.partialSize !== null && bytes.length !== metadata.partialSize) historyUnavailable();
  return bytes;
}

function validRange(range: string) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (!match[1] && !match[2])) return false;
  const [, start, end] = match;
  if (
    (start && !Number.isSafeInteger(Number(start))) ||
    (end && !Number.isSafeInteger(Number(end)))
  )
    return false;
  return start ? !end || Number(start) <= Number(end) : Number(end) > 0;
}

function validatePartial(range: string | null, contentRange: string | null) {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange ?? '');
  if (!range || !match) return historyUnavailable();
  const [start, end, total] = match.slice(1).map(Number);
  if (
    ![start, end, total].every(Number.isSafeInteger) ||
    start > end ||
    end >= total ||
    total > maxMediaBytes
  )
    historyUnavailable();
  const [requestedStart, requestedEnd] = range.slice(6).split('-');
  if (
    requestedStart
      ? start !== Number(requestedStart) ||
        end !== Math.min(requestedEnd ? Number(requestedEnd) : total - 1, total - 1)
      : start !== Math.max(0, total - Number(requestedEnd)) || end !== total - 1
  )
    historyUnavailable();
  return end - start + 1;
}
