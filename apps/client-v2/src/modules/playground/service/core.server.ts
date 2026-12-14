import 'server-only';
import type { AuthenticatedAccess } from '../../auth/server';
import { gatewayURL } from '../../../lib/gateway-url';
import { isRecord } from '../../../lib/validation';
import { chatPath, coreErrorSourceHeader } from '../contract';
import { nativeBody } from '../native-request';
import { rejectRequest } from './errors.server';
import { readBytes, readJson } from './read-body.server';
import { classifyUpstreamFailure } from './upstream-error.server';
import { DEFAULT_LOCALE } from '../../../i18n/locale-registry';

interface CoreSubmission {
  creationSource?: string;
  intentId: string;
  responseHeaders: Headers;
  native: { path: string; body: string };
  files: File[];
}

const billingAccountCache = new Map<string, { expiresAt: number; id: string }>();

function mapNativePathToProtocol(path: string): string | null {
  if (path === '/v1/chat/completions') return 'chat';
  if (path === '/v1/responses') return 'responses';
  if (path === '/v1/messages') return 'messages';
  if (path.startsWith('/v1/images/'))
    return path.includes('edits') ? 'images.edits' : 'images.generations';
  if (path.startsWith('/v1/videos')) return 'videos.create';
  if (path.startsWith('/v1/audio/speech')) return 'audio.speech';
  if (path.startsWith('/v1/audio/transcriptions')) return 'audio.transcriptions';
  return null;
}

function parseBodyRecord(body: RequestInit['body']): Record<string, unknown> {
  if (typeof body !== 'string') return {};
  try {
    const parsed: unknown = JSON.parse(body);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function resolveBillingAccountId(
  access: AuthenticatedAccess,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<string> {
  const now = Date.now();
  const cached = billingAccountCache.get(access.accessToken);
  if (cached && cached.expiresAt > now) return cached.id;
  const res = await fetcher(gatewayURL(access.upstreamUrl, '/api/v1/auth/me'), {
    headers: { Accept: 'application/json', Authorization: `Bearer ${access.accessToken}` },
    cache: 'no-store',
    redirect: 'manual',
    signal,
  });
  if (!res.ok) rejectRequest(res.status === 401 ? 401 : 502);
  const data = readJson(await readBytes(res, 128 * 1024, signal));
  if (!isRecord(data) || !Array.isArray(data.organizations)) rejectRequest(502);
  const orgs = data.organizations.filter(isRecord);
  const personal = orgs.find((o) => o.kind === 'PERSONAL') ?? orgs[0];
  const id =
    personal && typeof personal.default_billing_account_id === 'string'
      ? personal.default_billing_account_id
      : null;
  if (!id) rejectRequest(403);
  if (billingAccountCache.size > 128) billingAccountCache.clear();
  billingAccountCache.set(access.accessToken, { expiresAt: now + 5_000, id });
  return id;
}

function rewritePathOnly(path: string, baId: string): string | null {
  if (path.startsWith('/pg/generations')) {
    return path.replace(
      '/pg/generations',
      `/api/v1/billing-accounts/${baId}/playground/generations`,
    );
  }
  if (path === '/oneaster/v1/media/capabilities') {
    return `/api/v1/billing-accounts/${baId}/playground/media-capabilities`;
  }
  if (path === '/oneaster/v1/media/references') {
    return `/api/v1/billing-accounts/${baId}/playground/references`;
  }
  if (path.startsWith('/v1/videos/')) {
    return `/api/v1/billing-accounts/${baId}/playground/tasks/${path.slice('/v1/videos/'.length)}`;
  }
  return null;
}

async function rewriteCoreTarget(
  path: string,
  native: RequestInit,
  resolveBaId: () => Promise<string>,
): Promise<{ targetPath: string; body: RequestInit['body']; headers: Headers }> {
  const { body: rawBody } = native;
  const headers = new Headers(native.headers);
  const protocol = mapNativePathToProtocol(path);
  if (protocol && (native.method ?? 'GET') === 'POST') {
    const baId = await resolveBaId();
    if (rawBody instanceof FormData) {
      headers.delete('Content-Type');
      return {
        targetPath: `/api/v1/billing-accounts/${baId}/playground/invoke-multipart`,
        body: rawBody,
        headers,
      };
    }
    headers.set('Content-Type', 'application/json');
    return {
      targetPath: `/api/v1/billing-accounts/${baId}/playground/invoke`,
      body: JSON.stringify({ protocol, body: parseBodyRecord(rawBody) }),
      headers,
    };
  }
  if (
    path.startsWith('/pg/generations') ||
    path === '/oneaster/v1/media/capabilities' ||
    path === '/oneaster/v1/media/references' ||
    path.startsWith('/v1/videos/')
  ) {
    const baId = await resolveBaId();
    return { targetPath: rewritePathOnly(path, baId) ?? path, body: rawBody, headers };
  }
  return { targetPath: path, body: rawBody, headers };
}

function buildCatalogResult(model: string, result: unknown) {
  if (!isRecord(result) || result.name !== model) rejectRequest(404);
  const meta = isRecord(result.catalog_metadata) ? result.catalog_metadata : {};
  const entry = {
    model_name: result.name,
    display_name: result.display_name ?? result.name,
    supported_endpoint_types: Array.isArray(result.operations) ? result.operations : [],
    ...meta,
  };
  return { entry, metadata: meta };
}

export function createCore(
  access: AuthenticatedAccess,
  signal: AbortSignal,
  options: {
    fetcher?: typeof fetch;
    submission?: CoreSubmission;
    acceptStatuses?: readonly number[];
  } = {},
) {
  const fetcher = options.fetcher ?? fetch;
  const { submission } = options;
  const resolveBaId = () => resolveBillingAccountId(access, fetcher, signal);

  async function request(path: string, init: RequestInit = {}) {
    const native = prepareNativeRequest(path, init, submission);
    const { targetPath, body, headers } = await rewriteCoreTarget(path, native, resolveBaId);
    headers.set('Authorization', `Bearer ${access.accessToken}`);
    headers.set('Accept-Language', access.locale ?? DEFAULT_LOCALE);
    if (access.origin) headers.set('Origin', access.origin);
    const response = await fetcher(gatewayURL(access.upstreamUrl, targetPath), {
      ...native,
      headers,
      body,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'manual',
      signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal,
    });
    preserveRecoveryHeaders(response, submission?.responseHeaders);
    if (!response.ok && !options.acceptStatuses?.includes(response.status)) {
      const chatHeaders = path === chatPath ? submission?.responseHeaders : undefined;
      await rejectUpstreamResponse(response, signal, chatHeaders);
    }
    return response;
  }

  const json = async (path: string, input: CoreJsonOptions = {}) =>
    readCoreJson(await request(path, jsonInit(input)), input, signal);

  const catalog = async (model: string) =>
    buildCatalogResult(model, await json(`/api/v1/models/${encodeURIComponent(model)}`));

  return { request, json, catalog, signal };
}

function prepareNativeRequest(path: string, init: RequestInit, submission?: CoreSubmission) {
  if (path !== submission?.native.path || init.method !== 'POST') return init;
  const body = nativeBody(path, submission.native.body, submission.files);
  const headers = new Headers(init.headers);
  headers.set('Idempotency-Key', submission.intentId);
  if (submission.creationSource)
    headers.set('X-OneAster-Creation-Source', submission.creationSource);
  if (typeof body === 'string') headers.set('Content-Type', 'application/json');
  else headers.delete('Content-Type');
  return { ...init, headers, body };
}

function preserveRecoveryHeaders(response: Response, headers?: Headers) {
  if (!headers) return;
  for (const name of [
    'X-OneAster-Intent-ID',
    'X-OneAster-Request-ID',
    'X-OneAster-Reused',
    'X-Request-Id',
    'Location',
    'Retry-After',
  ]) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }
}

export type Core = ReturnType<typeof createCore>;

interface CoreJsonOptions {
  body?: object;
  maximum?: number;
  signal?: AbortSignal;
}

function jsonInit({ body, signal }: CoreJsonOptions): RequestInit {
  if (body === undefined) return { signal };
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  };
}

async function readCoreJson(response: Response, options: CoreJsonOptions, signal: AbortSignal) {
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    void response.body?.cancel().catch(() => {});
    rejectRequest(502);
  }
  const value = readJson(
    await readBytes(response, options.maximum ?? 512 * 1024, options.signal ?? signal),
  );
  if (!isRecord(value) || value.success === false || value.error) rejectRequest(502);
  return value;
}

async function rejectUpstreamResponse(
  response: Response,
  signal: AbortSignal,
  chatHeaders?: Headers,
): Promise<never> {
  const body = await readBytes(
    response,
    16 * 1024,
    AbortSignal.any([signal, AbortSignal.timeout(1000)]),
  ).catch(() => null);
  const failure = classifyUpstreamFailure(
    response.status,
    body ? new TextDecoder().decode(body) : null,
  );
  if (chatHeaders) chatHeaders.set(coreErrorSourceHeader, 'upstream');
  rejectRequest(failure.status, failure.code);
}
