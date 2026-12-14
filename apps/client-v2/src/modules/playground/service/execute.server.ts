import 'server-only';
import { verifiedCreationSource } from './creation-source.server';
import {
  defaultMaxOutputTokens,
  operations,
  type ImageCapabilities,
  type VideoCapabilities,
} from '../contract';
import { allowsOperation, chatSettings, type PlaygroundPublication } from '../publication';
import { generationTimeoutMs } from '../../../lib/generation-deadlines';
import type { AuthenticatedAccess } from '../../auth/server';
import {
  projectVisualCapabilities,
  supportsEndpoint,
  projectAudioCapabilities,
} from './catalog.server';
import { createCore, type Core } from './core.server';
import { errorStatus, rejectRequest } from './errors.server';
import { readPlaygroundInput, type PlaygroundInput } from './input.server';
import { renderImage } from './media.server';
import { streamChat } from './text.server';
import { validateUploadedReference } from './reference-proof.server';
import { requireLastFrame } from './reference-upload.server';
import { validateAudio, executeAudio } from './audio.server';
import { mediaItemsResponse } from './media-result.server';
import { startVideo } from './video.server';
import { validateMotionReferences } from './reference-limits.server';

type ReadPublication = (
  locale: string,
  slug: string,
  signal: AbortSignal,
) => Promise<PlaygroundPublication | null>;

export async function executePlayground(
  request: Request,
  access: AuthenticatedAccess,
  { headers, readPublication }: { headers: Headers; readPublication: ReadPublication },
) {
  const { input, references, native, creationSource } = await readPlaygroundInput(request);
  const deadline = AbortSignal.timeout(generationTimeoutMs);
  const chatUpstream = new AbortController();
  const preflightSignal = AbortSignal.any([request.signal, deadline]);
  const submission = submissionCore({
    access,
    signal: input.kind === 'text' ? chatUpstream.signal : deadline,
    request,
    headers,
    native,
    references,
    creationSource: await verifiedCreationSource(creationSource, input, preflightSignal),
  });
  const preflight = createCore(access, preflightSignal);
  await validateSubmission(preflight, input, { access, readPublication });
  preflightSignal.throwIfAborted();
  if (input.kind === 'text')
    return streamChat(input, submission, {
      headers,
      observer: request.signal,
      upstream: chatUpstream,
    });
  if (input.kind === 'audio') return executeAudio(submission, input, { access, headers });
  if (input.kind === 'image')
    return mediaItemsResponse(await renderImage(submission, input), headers);
  const receipt = await startVideo(submission, input, access);
  return Response.json(receipt, { headers, status: 202 });
}

async function validateSubmission(
  core: Core,
  input: PlaygroundInput,
  { access, readPublication }: { access: AuthenticatedAccess; readPublication: ReadPublication },
) {
  const publication = await readPublication(input.locale, input.modelSlug, core.signal).catch(() =>
    rejectRequest(503, 'preflight'),
  );
  if (!publication || !allowsOperation(publication, input.operation))
    rejectRequest(422, 'unavailable');
  if (publication.modelId !== input.model) rejectRequest(409, 'modelChanged');
  const { entry: catalog } = await readCoreCatalog(core, publication.modelId);

  if (input.kind === 'text') {
    if (!supportsEndpoint(catalog, 'openai')) rejectRequest(422, 'unavailable');
    validateChat(input.settings, publication);
  } else if (input.kind === 'audio') {
    validateAudio(input, projectAudioCapabilities(catalog));
  } else {
    await validateVisualSubmission(core, input, { access, catalog });
  }
}

async function validateVisualSubmission(
  core: Core,
  input: Extract<PlaygroundInput, { kind: 'image' | 'video' }>,
  { access, catalog }: { access: AuthenticatedAccess; catalog: Record<string, unknown> },
) {
  const uploaded = input.references ?? [];
  validateVisual(
    input,
    catalog,
    uploaded.filter(
      (reference) => reference.role !== 'last_frame' && reference.role !== 'motion_reference',
    ).length,
  );
  const spec = projectVisualCapabilities(catalog, input.model, input.kind);
  if (spec) validateMotionReferences(uploaded, spec);
  const roles = uploaded.map((reference) => reference.role);
  if (new Set(uploaded.map(({ url }) => url)).size !== uploaded.length) rejectRequest();
  if (input.kind === 'image' && roles.some((role) => role !== 'reference')) rejectRequest();
  if (
    input.kind === 'video' &&
    (roles.filter((role) => role === 'first_frame').length > 1 ||
      roles.filter((role) => role === 'last_frame').length > 1 ||
      roles.includes('reference'))
  )
    rejectRequest();
  for (const reference of uploaded)
    validateUploadedReference(
      access,
      { model: input.model, operation: input.operation },
      reference,
    );
  if (roles.includes('last_frame')) await requireLastFrame(core, input.model);
}

function readCoreCatalog(core: Core, model: string) {
  return core.catalog(model).catch((error) => {
    const status = errorStatus(error);
    if (status === 404) rejectRequest(422, 'unavailable');
    if (status < 500) throw error;
    rejectRequest(503, 'preflight');
  });
}

function validateChat(
  input: Extract<PlaygroundInput, { kind: 'text' }>['settings'],
  publication: PlaygroundPublication,
) {
  const settings = chatSettings(publication);
  const { maxOutputTokens = defaultMaxOutputTokens, temperature, reasoningEffort } = input;
  if (maxOutputTokens > settings.maxOutputTokens) rejectRequest(422, 'invalid', 'maxOutputTokens');
  if (
    temperature !== undefined &&
    (!settings.temperature ||
      temperature < settings.temperature.min ||
      temperature > settings.temperature.max)
  )
    rejectRequest(422, 'invalid', 'temperature');
  if (
    reasoningEffort !== undefined &&
    !settings.reasoningEfforts.some(({ value }) => value === reasoningEffort)
  )
    rejectRequest(422, 'invalid', 'reasoningEffort');
  if (temperature !== undefined && reasoningEffort !== undefined)
    rejectRequest(422, 'invalid', 'temperature');
}

function validateVisual(
  input: Extract<PlaygroundInput, { kind: 'image' | 'video' }>,
  catalog: Record<string, unknown>,
  count: number,
) {
  const spec = projectVisualCapabilities(catalog, input.model, input.kind);
  if (!spec) rejectRequest(422, 'unavailable');
  const requiresReference =
    input.operation === operations.edit || input.operation === operations.animate;
  if (requiresReference !== count > 0) rejectRequest(422, 'invalid');
  const { length } = Array.from(input.prompt);
  if (
    length < spec.minPrompt ||
    length > spec.maxPrompt ||
    count > spec.references ||
    (!count && !spec.text)
  )
    rejectRequest();
  if (input.kind === 'image' && spec.kind === 'image') validateImage(input, spec);
  if (input.kind === 'video' && spec.kind === 'video') validateVideo(input, spec, count > 0);
}

function validateImage(
  input: Extract<PlaygroundInput, { kind: 'image' }>,
  spec: ImageCapabilities,
) {
  const { aspectRatio } = input;
  const resolution = spec.specifications.find((item) => item.resolution === input.resolution);
  if (!resolution) rejectRequest(400, 'invalid', 'resolution');
  if (!aspectRatio || !resolution.aspectRatios.includes(aspectRatio))
    rejectRequest(400, 'invalid', 'aspectRatio');
}

function validateVideo(
  input: Extract<PlaygroundInput, { kind: 'video' }>,
  spec: VideoCapabilities,
  reference: boolean,
) {
  const { aspectRatio, cameraFixed, generateAudio } = input;
  const resolution = spec.specifications.find((item) => item.resolution === input.resolution);
  if (!resolution) rejectRequest(400, 'invalid', 'resolution');
  if (!resolution.durations.includes(input.duration))
    rejectRequest(400, 'invalid', 'durationSeconds');
  if (generateAudio !== undefined && !spec.generateAudio)
    rejectRequest(400, 'invalid', 'generateAudio');
  if (cameraFixed !== undefined && (!spec.cameraFixed || reference))
    rejectRequest(400, 'invalid', 'cameraFixed');
  if (
    reference ? aspectRatio !== undefined : !aspectRatio || !spec.aspectRatios.includes(aspectRatio)
  )
    rejectRequest(400, 'invalid', 'aspectRatio');
  if (!reference && !input.prompt) rejectRequest(400, 'invalid');
}

function submissionCore({
  access,
  signal,
  request,
  headers,
  native,
  references,
  creationSource,
}: {
  access: AuthenticatedAccess;
  signal: AbortSignal;
  request: Request;
  headers: Headers;
  native?: { path: string; body: string } | null;
  references: File[];
  creationSource?: string;
}) {
  const intentId = request.headers.get('Idempotency-Key');
  if (!native) return createCore(access, signal);
  if (!intentId || !/^[\x21-\x7e]{1,100}$/.test(intentId)) rejectRequest();
  return createCore(access, signal, {
    submission: { intentId, responseHeaders: headers, native, files: references, creationSource },
  });
}
