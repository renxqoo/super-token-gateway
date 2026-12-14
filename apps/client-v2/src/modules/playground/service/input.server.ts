import { createDeadline } from '../../../lib/async';
import 'server-only';
import { isSettingField, maxChatRequestBytes, operations } from '../contract';
import { isRecord } from '../../../lib/validation';
import { nativeRequest } from '../native-request';
import { rejectRequest } from './errors.server';
import { readBytes, readJson } from './read-body.server';
import { playgroundSchema, type ParsedInput } from './input-schema.server';
import { audioFileLimit, validateAudioFile } from './audio-file.server';
import { multipartFileMime } from './multipart-file.server';

function flattenInput(value: ParsedInput) {
  const model = value.expectedModelId;
  switch (value.operation) {
    case operations.chat:
      return { ...value, kind: 'text' as const, model };
    case operations.image:
    case operations.edit:
      return { ...value, ...value.settings, kind: 'image' as const, model };
    case operations.video:
    case operations.animate: {
      const duration = value.references?.find(
        (reference) => reference.role === 'motion_reference',
      )?.duration_seconds;
      return {
        ...value,
        ...value.settings,
        duration:
          duration === undefined ? value.settings.durationSeconds : Math.ceil(duration - 0.000001),
        kind: 'video' as const,
        model,
      };
    }
    case operations.speech:
    case operations.music:
    case operations.transcribe:
    case operations.translate:
      return { ...value, kind: 'audio' as const, model };
    default:
      return rejectRequest();
  }
}

export type PlaygroundInput = ReturnType<typeof flattenInput>;

export async function readPlaygroundInput(request: Request) {
  const contentType = request.headers.get('content-type') ?? '';
  const multipart = /^multipart\/form-data;/i.test(contentType);
  if (!multipart && !/^application\/json(?:\s*;|$)/i.test(contentType)) rejectRequest(415);
  const bytes = await readRequestBytes(
    request,
    multipart ? audioFileLimit + 1024 * 1024 : 1024 * 1024,
  );
  const { raw, references } = multipart
    ? await readForm(bytes, contentType)
    : { raw: readJson(bytes), references: [] };
  if (isRecord(raw) && !('operation' in raw) && 'kind' in raw) rejectRequest(409, 'refresh');
  const { nativeBody, creationSource, ...source } = isRecord(raw) ? raw : {};
  const parsed = playgroundSchema.safeParse(source);
  if (!parsed.success) {
    const path = parsed.error.issues[0]?.path;
    const field = invalidInputField(path);
    rejectRequest(400, 'invalid', isSettingField(field) ? field : undefined);
  }
  const input = flattenInput(parsed.data);
  if (input.kind === 'text' && bytes.byteLength > maxChatRequestBytes) rejectRequest(413);
  validateInput(input, references);
  const native = validateNative(input, nativeBody);
  return { input, references, native, creationSource };
}

function validateNative(input: PlaygroundInput, body: unknown) {
  const native = nativeRequest(input);
  if (body === undefined) return native;
  if (typeof body !== 'string') rejectRequest();
  try {
    if (body === native.body) return native;
    const parsed: unknown = JSON.parse(body);
    if (
      !hasUnambiguousNativeJson(body, parsed) ||
      JSON.stringify(orderedNative(parsed)) !==
        JSON.stringify(orderedNative(JSON.parse(native.body)))
    )
      rejectRequest();
  } catch {
    rejectRequest();
  }
  return { ...native, body };
}

function hasUnambiguousNativeJson(body: string, parsed: unknown) {
  let keys = 0;
  const tokens = /"(?:[^"\\]|\\[\s\S])*"[\x20\t\n\r]*(:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
  for (const [, colon, number] of body.matchAll(tokens)) {
    if (colon) keys++;
    if (number && JSON.stringify(Number(number)) !== number) return false;
  }
  return keys === countKeys(parsed);
}

function countKeys(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((count, item) => count + countKeys(item), 0);
  if (!isRecord(value)) return 0;
  const values = Object.values(value);
  return values.reduce<number>((count, child) => count + countKeys(child), values.length);
}

function validateInput(input: PlaygroundInput, references: File[]) {
  if (input.model.split('/').some((part) => !part || part === '.' || part === '..'))
    rejectRequest();
  if (input.kind === 'text') {
    if (
      references.length > 0 ||
      input.messages.length % 2 === 0 ||
      input.messages.some(({ role }, index) => role !== (index % 2 === 0 ? 'user' : 'assistant'))
    )
      rejectRequest();
  } else if (
    input.operation === operations.transcribe ||
    input.operation === operations.translate
  ) {
    if (references.length !== 1) rejectRequest();
  } else if (references.length > 0) rejectRequest();
  if (input.operation === operations.translate && input.settings.language !== undefined)
    rejectRequest();
}

async function readRequestBytes(request: Request, limit: number) {
  const deadline = createDeadline(5000, { signal: request.signal });
  try {
    return await readBytes(request, limit, deadline.signal);
  } catch (error) {
    if (!request.signal.aborted && deadline.signal.aborted) rejectRequest(504);
    throw error;
  } finally {
    deadline.dispose();
  }
}

async function readForm(bytes: Uint8Array<ArrayBuffer>, contentType: string) {
  let form: FormData;
  try {
    form = await new Response(bytes, { headers: { 'Content-Type': contentType } }).formData();
  } catch {
    rejectRequest();
  }
  const payload = form.getAll('payload');
  if (payload.length !== 1 || typeof payload[0] !== 'string') rejectRequest();
  const references: File[] = [];
  for (const [key, value] of form.entries()) {
    if (key === 'payload') continue;
    if (key !== 'reference' || typeof value === 'string' || references.length > 0) rejectRequest();
    await validateAudioFile(value, multipartFileMime(bytes, contentType));
    references.push(value);
  }
  return { raw: readJson(new TextEncoder().encode(payload[0])), references };
}

function orderedNative(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(orderedNative);
  if (isRecord(value))
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .map((key) => [key, orderedNative(value[key])]),
    );
  return value;
}

function invalidInputField(path: PropertyKey[] | undefined) {
  if (path?.[0] === 'settings') return path[1];
  if (path?.[0] === 'systemPrompt') return 'systemPrompt';
  return null;
}
