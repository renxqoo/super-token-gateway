import { createDeadline } from '../../../lib/async';
import 'server-only';
import type { AuthResult } from '../../auth';
import { gatewayURL } from '../../../lib/gateway-url';
import { isRecord } from '../../../lib/validation';
import { parseConsoleResponse, readLimitedBody, type ConsoleAccess } from '../service/server';
import type { SupportUpload } from './support-contract';
import { supportId } from './support-input';
import { DEFAULT_LOCALE } from '../../../i18n/locale-registry';

interface BinaryOptions {
  path: string;
  input: RequestInit & { signal: AbortSignal };
  fetcher: typeof fetch;
}

function mimeToExt(mime: string): string {
  if (mime === 'image/jpeg') return 'jpg';
  return mime === 'image/webp' ? 'webp' : 'png';
}

export async function uploadSupportAttachment(
  access: ConsoleAccess,
  input: { bytes: Uint8Array; mime: string; signal: AbortSignal },
  fetcher: typeof fetch = fetch,
): Promise<AuthResult<SupportUpload>> {
  if (
    !['image/png', 'image/jpeg', 'image/webp'].includes(input.mime) ||
    input.bytes.length === 0 ||
    input.bytes.length > 5_242_880
  ) {
    return { ok: false, error: { kind: 'validation', upstreamCode: 'support_invalid_image' } };
  }
  const ext = mimeToExt(input.mime);
  const form = new FormData();
  form.append(
    'file',
    new File([new Uint8Array(input.bytes)], `screenshot.${ext}`, { type: input.mime }),
  );
  return binaryRequest(
    access,
    {
      path: '/api/v1/support/attachments',
      input: {
        method: 'POST',
        signal: input.signal,
        body: form,
      },
      fetcher,
    },
    readUpload,
  );
}

async function readUpload(
  response: Response,
  signal: AbortSignal,
): Promise<AuthResult<SupportUpload>> {
  const body = await parseConsoleResponse(response, signal);
  if (!body.ok) return body;
  if (!isRecord(body.data) || typeof body.data.id !== 'string') {
    return { ok: false, error: { kind: 'invalid-response' } };
  }
  const { id } = body.data;
  return {
    ok: true,
    data: {
      id,
      mime_type: 'image/png',
      size_bytes: typeof body.data.byte_size === 'number' ? body.data.byte_size : 1,
      content_url: `/api/console/support/attachments/${id}/content`,
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    },
  };
}

export async function readSupportAttachment(
  access: ConsoleAccess,
  input: { id: string; signal: AbortSignal },
  fetcher: typeof fetch = fetch,
): Promise<AuthResult<Uint8Array>> {
  if (!supportId.safeParse(input.id).success) return { ok: false, error: { kind: 'validation' } };
  return binaryRequest(
    access,
    {
      path: `/api/v1/support/attachments/${input.id}/content`,
      input: { method: 'GET', signal: input.signal },
      fetcher,
    },
    readScreenshot,
  );
}

async function readScreenshot(
  response: Response,
  signal: AbortSignal,
): Promise<AuthResult<Uint8Array>> {
  if (!response.ok) {
    const result = await parseConsoleResponse(response, signal);
    return result.ok ? { ok: false, error: { kind: 'invalid-response' } } : result;
  }
  const bytes = await readLimitedBody(response, 5_242_880, signal);
  return bytes?.length
    ? { ok: true, data: bytes }
    : { ok: false, error: { kind: 'invalid-response' } };
}

async function binaryRequest<T>(
  access: ConsoleAccess,
  { path, input, fetcher }: BinaryOptions,
  read: (response: Response, signal: AbortSignal) => Promise<AuthResult<T>>,
): Promise<AuthResult<T>> {
  const cancellation = access.signal
    ? AbortSignal.any([input.signal, access.signal])
    : input.signal;
  const lifetime = createDeadline(access.timeoutMs, { signal: cancellation });
  try {
    lifetime.signal.throwIfAborted();
    const headers = new Headers(input.headers);
    headers.set('Authorization', `Bearer ${access.accessToken}`);
    headers.set('Accept-Language', access.locale ?? DEFAULT_LOCALE);
    if (access.origin) headers.set('Origin', access.origin);
    const response = await fetcher(gatewayURL(access.upstreamUrl, path), {
      ...input,
      headers,
      cache: 'no-store',
      redirect: 'manual',
      signal: lifetime.signal,
    });
    const result = await read(response, lifetime.signal);
    lifetime.signal.throwIfAborted();
    return result;
  } catch {
    if (cancellation.aborted) return { ok: false, error: { kind: 'aborted' } };
    return { ok: false, error: { kind: lifetime.signal.aborted ? 'timeout' : 'network' } };
  } finally {
    lifetime.dispose();
  }
}
