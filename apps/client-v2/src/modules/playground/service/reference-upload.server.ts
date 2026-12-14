import 'server-only';
import { z } from 'zod';
import { isRecord } from '../../../lib/validation';
import type { AuthenticatedAccess } from '../../auth/server';
import { operations, type UploadedReference } from '../contract';
import { allowsOperation, type PlaygroundPublication } from '../publication';
import { projectVisualCapabilities } from './catalog.server';
import { createCore, type Core } from './core.server';
import { rejectRequest } from './errors.server';
import { playgroundTarget, referenceSchema } from './input-schema.server';
import { readBytes, readJson } from './read-body.server';
import { multipartFileMime } from './multipart-file.server';
import { referenceProof } from './reference-proof.server';
import { validateReferenceLimits } from './reference-limits.server';
import { validateReferencePng } from './reference-png.server';

const schema = z.strictObject({
  ...playgroundTarget,
  operation: z.enum([operations.edit, operations.animate]),
  role: z.enum(['reference', 'first_frame', 'last_frame', 'motion_reference']),
});
const uploadSchema = z.object({
  data: z.object({
    url: z.string(),
    mime_type: z.enum(['image/png', 'video/mp4']),
    size_bytes: z.number(),
    width: z.number(),
    height: z.number(),
    duration_seconds: z.number().positive().optional(),
    receipt: z.string(),
    expires_in_seconds: z.number().int().min(1).max(86400),
  }),
});
const envelopeSchema = z.object({
  v: z.literal(1),
  url: z.string(),
  mime_type: z.enum(['image/png', 'video/mp4']),
  size_bytes: z.number(),
  width: z.number(),
  height: z.number(),
  duration_seconds: z.number().positive().optional(),
  expires_at: z.number().int(),
});
const limitsSchema = z.object({
  data: z.object({
    enabled: z.literal(true),
    types: z.array(z.string()),
    max_bytes: z.record(z.string(), z.number().int().positive()),
  }),
});
type ReadPublication = (
  locale: string,
  slug: string,
  signal: AbortSignal,
) => Promise<PlaygroundPublication | null>;

export async function uploadPlaygroundReference(
  request: Request,
  access: AuthenticatedAccess,
  { headers, readPublication }: { headers: Headers; readPublication: ReadPublication },
) {
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]);
  const { input, bytes, dimensions, mime } = await readUpload(request, signal);
  const core = createCore(access, signal);
  const capability = await preflight(core, input, readPublication);
  const maximum =
    mime === 'video/mp4' && capability.kind === 'video'
      ? capability.motionReference?.maxBytes
      : capability.referenceMaxBytes;
  if (maximum === undefined || bytes.length > maximum) rejectRequest(413);
  const rawCaps = await core.json('/oneaster/v1/media/capabilities');
  const limits = limitsSchema.safeParse(
    isRecord(rawCaps) && 'data' in rawCaps ? rawCaps : { data: rawCaps },
  );
  if (
    !limits.success ||
    !limits.data.data.types.includes(mime) ||
    (limits.data.data.max_bytes[mime] ?? 0) < bytes.length
  )
    rejectRequest(422, 'unavailable');
  const ext = mime === 'video/mp4' ? 'mp4' : 'png';
  const refForm = new FormData();
  refForm.append('file', new File([new Uint8Array(bytes)], `reference.${ext}`, { type: mime }));
  const response = await core.request('/oneaster/v1/media/references', {
    method: 'POST',
    body: refForm,
  });
  const safe = uploadResult(readJson(await readBytes(response, 16 * 1024, signal)), input.role, {
    dimensions,
    mime,
  });
  validateReferenceLimits(safe, capability);
  const proof = referenceProof(
    access,
    { model: input.expectedModelId, operation: input.operation },
    safe,
  );
  return Response.json(
    { reference: { ...safe, proof } satisfies UploadedReference },
    { status: 201, headers },
  );
}
async function readUpload(request: Request, signal: AbortSignal) {
  const type = request.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data;/i.test(type)) rejectRequest(415);
  const bytes = await readBytes(request, 32 * 1024 * 1024 + 64 * 1024, signal);
  let form: FormData;
  try {
    form = await new Response(bytes, { headers: { 'Content-Type': type } }).formData();
  } catch {
    rejectRequest();
  }
  if ([...form.keys()].some((key) => !['payload', 'reference'].includes(key))) rejectRequest();
  const payload = form.getAll('payload'),
    files = form.getAll('reference');
  if (
    payload.length !== 1 ||
    typeof payload[0] !== 'string' ||
    files.length !== 1 ||
    typeof files[0] === 'string'
  )
    rejectRequest();
  const parsed = schema.safeParse(readJson(new TextEncoder().encode(payload[0])));
  if (!parsed.success) rejectRequest();
  return {
    input: parsed.data,
    ...(await readReferenceFile(files[0], { bytes, contentType: type, role: parsed.data.role })),
  };
}
async function readReferenceFile(
  file: File,
  { bytes, contentType, role }: { bytes: Uint8Array; contentType: string; role: string },
) {
  const mime = role === 'motion_reference' ? 'video/mp4' : 'image/png';
  if (file.type !== mime || multipartFileMime(bytes, contentType) !== mime) rejectRequest(415);
  const content = new Uint8Array(await file.arrayBuffer());
  if (
    mime === 'video/mp4' &&
    (content.length < 12 || new TextDecoder().decode(content.slice(4, 8)) !== 'ftyp')
  )
    rejectRequest(415);
  return {
    bytes: content,
    mime,
    dimensions: mime === 'image/png' ? validateReferencePng(content) : undefined,
  };
}
async function preflight(
  core: Core,
  input: z.infer<typeof schema>,
  readPublication: ReadPublication,
) {
  const publication = await readPublication(input.locale, input.modelSlug, core.signal).catch(() =>
    rejectRequest(503, 'preflight'),
  );
  if (!publication || !allowsOperation(publication, input.operation))
    rejectRequest(422, 'unavailable');
  if (publication.modelId !== input.expectedModelId) rejectRequest(409, 'modelChanged');
  const { entry } = await core.catalog(input.expectedModelId);
  const kind = input.operation === operations.edit ? 'image' : 'video';
  const capability = projectVisualCapabilities(entry, input.expectedModelId, kind);
  if (
    !capability?.references ||
    (kind === 'image' ? input.role !== 'reference' : input.role === 'reference') ||
    (input.role === 'motion_reference' &&
      (capability?.kind !== 'video' || !capability.motionReference))
  )
    rejectRequest(422, 'unavailable');
  if (input.role === 'last_frame') await requireLastFrame(core, input.expectedModelId);
  return capability;
}
function uploadResult(
  value: unknown,
  role: UploadedReference['role'],
  { dimensions, mime }: { dimensions?: { width: number; height: number }; mime: string },
) {
  const parsed = uploadSchema.safeParse(value);
  if (!parsed.success) rejectRequest(502);
  const { expires_in_seconds, ...fields } = parsed.data.data;
  const envelope = receiptEnvelope(fields.receipt);
  const now = Math.floor(Date.now() / 1000);
  if (envelope.expires_at <= now) rejectRequest(502);
  for (const key of [
    'url',
    'mime_type',
    'size_bytes',
    'width',
    'height',
    'duration_seconds',
  ] as const)
    if (envelope[key] !== fields[key]) rejectRequest(502);
  if (
    fields.mime_type !== mime ||
    (dimensions && (fields.width !== dimensions.width || fields.height !== dimensions.height))
  )
    rejectRequest(502);
  const validated = referenceSchema.safeParse({
    ...fields,
    expires_at: Math.min(envelope.expires_at, now + expires_in_seconds),
    role,
    proof: 'pending',
  });
  if (!validated.success) rejectRequest(502);
  const { proof: _, ...safe } = validated.data;
  return safe;
}
function receiptEnvelope(receipt: string) {
  if (receipt.length > 8192 || !/^[\w-]+\.[a-f0-9]{64}$/.test(receipt)) rejectRequest(502);
  const result = envelopeSchema.safeParse(
    readJson(Buffer.from(receipt.split('.')[0], 'base64url')),
  );
  if (!result.success) rejectRequest(502);
  return result.data;
}
export async function requireLastFrame(core: Core, model: string) {
  const { entry } = await core.catalog(model).catch(() => rejectRequest(422, 'unavailable'));
  const capability = projectVisualCapabilities(entry, model, 'video');
  if (capability?.kind !== 'video' || capability.supportsLastFrame !== true)
    rejectRequest(422, 'unavailable');
}
