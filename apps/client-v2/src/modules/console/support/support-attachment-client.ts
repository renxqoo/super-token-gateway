import { fetchPageApi } from '../../../lib/page-language';
import { z } from 'zod';
import type { AuthResult, AuthUser } from '../../auth';
import type { SupportUpload } from './support-contract';
import { isRecord } from '../../../lib/validation';
import { supportUploadSchema } from './support-input';

const failureSchema = z.object({
  ok: z.literal(false),
  error: z.object({
    kind: z.enum([
      'validation',
      'business',
      'unauthenticated',
      'forbidden',
      'rate-limited',
      'timeout',
      'network',
      'invalid-response',
      'configuration',
      'verification-required',
      'session-changed',
      'unsupported',
      'aborted',
    ]),
    upstreamCode: z.string().optional(),
    httpStatus: z.number().int().optional(),
    retryAfterSeconds: z.number().optional(),
  }),
});

export function supportAccountHeaders(owner: Pick<AuthUser, 'id' | 'issuer'>) {
  return {
    'X-OneAster-Owner': owner.id,
    ...(owner.issuer ? { 'X-OneAster-Issuer': owner.issuer } : {}),
  };
}
export async function uploadScreenshot(
  owner: Pick<AuthUser, 'id' | 'issuer'>,
  file: File,
  signal: AbortSignal,
): Promise<AuthResult<SupportUpload>> {
  try {
    const response = await fetchPageApi('/api/console/support/attachments', {
      method: 'POST',
      headers: { ...supportAccountHeaders(owner), 'Content-Type': file.type },
      body: file,
      signal,
      cache: 'no-store',
    });
    const result: unknown = await response.json();
    if (response.ok && isRecord(result) && result.ok === true) {
      const parsed = supportUploadSchema.safeParse(result.data);
      if (parsed.success) return { ok: true, data: parsed.data };
    }
    const failure = failureSchema.safeParse(result);
    return !response.ok && failure.success
      ? failure.data
      : { ok: false, error: { kind: 'invalid-response' } };
  } catch {
    return { ok: false, error: { kind: signal.aborted ? 'aborted' : 'network' } };
  }
}

export async function readScreenshot(
  owner: Pick<AuthUser, 'id' | 'issuer'>,
  id: string,
  signal: AbortSignal,
): Promise<AuthResult<Blob>> {
  try {
    const response = await fetchPageApi(`/api/console/support/attachments/${id}/content`, {
      method: 'POST',
      headers: supportAccountHeaders(owner),
      signal,
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
    });
    if (!response.ok) {
      const failure = failureSchema.safeParse(await response.json());
      return failure.success ? failure.data : { ok: false, error: { kind: 'invalid-response' } };
    }
    const blob = await readScreenshotBlob(response, signal);
    return blob
      ? { ok: true, data: blob }
      : { ok: false, error: { kind: signal.aborted ? 'aborted' : 'invalid-response' } };
  } catch {
    return { ok: false, error: { kind: signal.aborted ? 'aborted' : 'network' } };
  }
}
async function readScreenshotBlob(response: Response, signal: AbortSignal) {
  if (
    !response.body ||
    response.headers.get('Content-Type') !== 'image/png' ||
    Number(response.headers.get('Content-Length')) > 5242880 ||
    signal.aborted
  ) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (signal.aborted) return null;
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 5242880) return null;
      chunks.push(new Uint8Array(chunk.value));
    }
    return size > 0 ? new Blob(chunks, { type: 'image/png' }) : null;
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}
