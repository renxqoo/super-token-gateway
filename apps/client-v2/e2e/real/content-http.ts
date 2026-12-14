import { isPublicContract } from '../../src/lib/content/content-envelope';
import { createHash } from 'node:crypto';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function realRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('The real service returned an invalid object');
  return value;
}
export function realString(value: unknown, field: string) {
  if (typeof value !== 'string' || !value.trim())
    throw new Error(`The real service requires ${field}`);
  return value;
}
export async function realJson(origin: string, path: string, query: Record<string, string> = {}) {
  const response = await realRequest(origin, path, { query });
  const value = await realJsonBody(response);
  return { value, headers: response.headers };
}
export async function realJsonBody(response: Response) {
  try {
    if (
      !response.ok ||
      !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '')
    )
      throw new Error('Invalid response');
    return realRecord(
      JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(await readBytes(response, 2_097_152)),
      ),
    );
  } catch {
    throw new Error(`The real service returned an invalid JSON response (HTTP ${response.status})`);
  } finally {
    if (response.body && !response.body.locked) await response.body.cancel().catch(() => {});
  }
}
export async function realRequest(
  origin: string,
  path: string,
  input: {
    query?: Record<string, string>;
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
) {
  const url = new URL(path, origin);
  if (url.origin !== new URL(origin).origin)
    throw new Error('A real service request cannot change origin');
  for (const [key, value] of Object.entries(input.query ?? {})) url.searchParams.set(key, value);
  try {
    return await fetch(url, {
      method: input.method ?? 'GET',
      redirect: 'manual',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(20_000),
      headers: {
        Accept: 'application/json',
        ...(input.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...input.headers,
      },
      ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
    });
  } catch {
    throw new Error('A real service HTTP request failed');
  }
}
export async function realEnvelope(origin: string, path: string, query: Record<string, string>) {
  const { locale } = query;
  const { value, headers } = await realJson(origin, path, query);
  if (
    !isPublicContract(value.contractVersion) ||
    value.locale !== locale ||
    typeof value.revision !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.revision)
  )
    throw new Error('The real CMS returned an invalid public aggregate envelope');
  return {
    data: realRecord(value.data),
    contractVersion: value.contractVersion,
    revision: value.revision,
    headers,
  };
}
export async function readBytes(response: Response, maximum: number) {
  if (!response.body) throw new Error('The real service response is empty');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maximum) throw new Error('The real response exceeded its byte budget');
      chunks.push(part.value);
    }
    return Buffer.concat(chunks, size);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
export async function realModelIndex(origin: string, locale: string) {
  const response = await realRequest(origin, '/v1/public/index', {
    query: { locale, kind: 'model-guides' },
    headers: { Accept: 'application/x-ndjson' },
  });
  if (
    response.status !== 200 ||
    !/^application\/x-ndjson(?:;|$)/i.test(response.headers.get('content-type') ?? '')
  )
    throw new Error('The real CMS index is unavailable');
  const bytes = await readBytes(response, 33_554_432);
  if (bytes.at(-1) !== 10) throw new Error('The real CMS index is truncated');
  const lines = new TextDecoder('utf-8', { fatal: true }).decode(bytes).split('\n');
  lines.pop();
  const start = realRecord(JSON.parse(lines.shift() ?? ''));
  validateIndexStart(start, locale);
  const end = realRecord(JSON.parse(lines.pop() ?? ''));
  const digest = createHash('sha256');
  const models = lines.map((line, index) => {
    if (Buffer.byteLength(line) > 262144 || index >= 100000)
      throw new Error('The real CMS index exceeded its item budget');
    const frame = realRecord(JSON.parse(line));
    validateRealStreamVersion(frame, start.contractVersion);
    if (frame.type !== 'item' || frame.sequence !== index)
      throw new Error('The real CMS index lost its item sequence');
    digest.update(`${line}\n`);
    return realRecord(frame.data);
  });
  validateRealStreamVersion(end, start.contractVersion);
  if (end.type !== 'end' || end.count !== models.length || end.digest !== digest.digest('hex'))
    throw new Error('The real CMS index failed its completion digest');
  return models;
}

function validateIndexStart(start: Record<string, unknown>, locale: string) {
  if (
    start.type !== 'start' ||
    start.kind !== 'model-guides' ||
    start.locale !== locale ||
    !isPublicContract(start.contractVersion) ||
    typeof start.id !== 'string' ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(start.id)
  )
    throw new Error('Invalid real CMS index start');
}

function validateRealStreamVersion(frame: Record<string, unknown>, contractVersion: unknown) {
  if (frame.contractVersion !== undefined && frame.contractVersion !== contractVersion)
    throw new Error('The real CMS index mixed contract metadata');
}
