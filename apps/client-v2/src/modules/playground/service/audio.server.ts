import 'server-only';
import { setTimeout as delay } from 'node:timers/promises';
import { isRecord } from '../../../lib/validation';
import type { AuthenticatedAccess } from '../../auth/server';
import { operations, maxMediaBytes, videoTaskId, type AudioCapabilities } from '../contract';
import { nativeRequest } from '../native-request';
import type { Core } from './core.server';
import { rejectRequest } from './errors.server';
import type { PlaygroundInput } from './input.server';
import { readMedia, renderSpeech } from './media.server';
import { binaryItem, binaryMediaResponse, type MediaItem } from './media-result.server';
import { readBytes, readJson } from './read-body.server';
import { videoReceiptSigner } from './video-receipt.server';

type AudioInput = Extract<PlaygroundInput, { kind: 'audio' }>;
export function validateAudio(input: AudioInput, capability: AudioCapabilities | undefined) {
  const operation = input.operation.slice('audio.'.length);
  if (!capability?.operations.some((value) => value === operation))
    rejectRequest(422, 'unavailable');
  if (
    'prompt' in input &&
    capability.maxPrompt !== undefined &&
    Array.from(input.prompt).length > capability.maxPrompt
  )
    rejectRequest(400, 'invalid');
  if (input.operation === operations.music || input.operation === operations.speech) {
    if (input.settings.taskPath !== capability.taskPath) rejectRequest(422, 'unavailable');
    validateAudioFields(input.settings, capability);
  }
  if (
    input.operation === operations.music &&
    !capability.musicVersions?.includes(input.settings.musicVersion)
  )
    rejectRequest(400, 'invalid', 'musicVersion');
  if (input.operation === operations.speech) validateSpeech(input, capability);
  if (input.operation === operations.music) validateMusic(input);
}
function validateAudioFields(settings: Record<string, unknown>, capability: AudioCapabilities) {
  for (const [field, limit] of Object.entries(capability.fieldLimits ?? {})) {
    const value = settings[field];
    if (typeof value === 'string' && value.length > limit) rejectRequest(400, 'invalid');
  }
}
function validateMusic(input: Extract<AudioInput, { operation: 'audio.music' }>) {
  if (!(input.settings.style?.trim() || input.settings.lyrics?.trim()))
    rejectRequest(400, 'invalid', 'style');
  if (input.settings.customMode && !input.settings.title?.trim())
    rejectRequest(400, 'invalid', 'title');
}

function validateSpeech(
  input: Extract<AudioInput, { operation: 'audio.speech' }>,
  capability: AudioCapabilities,
) {
  if ((input.settings.protocol ?? 'standard') !== capability.speechProtocol)
    rejectRequest(422, 'unavailable');
  const voices = capability.voices ?? [];
  if (input.settings.voice && voices.length > 0 && !voices.includes(input.settings.voice))
    rejectRequest(422, 'invalid', 'voice');
  if (capability.maxPrompt !== undefined && Array.from(input.prompt).length > capability.maxPrompt)
    rejectRequest(400, 'invalid');
}
export async function executeAudio(
  core: Core,
  input: AudioInput,
  { access, headers }: { access: AuthenticatedAccess; headers: Headers },
) {
  const native = nativeRequest(input);
  if (native.path.startsWith('/pg/tasks/')) {
    const result = await core.json(native.path, { body: JSON.parse(native.body) });
    if (typeof result.task_id !== 'string' || !videoTaskId.test(result.task_id)) rejectRequest(502);
    return Response.json(
      {
        taskId: result.task_id,
        proof: videoReceiptSigner(access, input.model, 'audio')(result.task_id),
        kind: 'audio',
      },
      { status: 202, headers },
    );
  }
  if (input.operation === operations.speech) {
    const result = await renderSpeech(core, input);
    return binaryMediaResponse(result, headers);
  }
  const response = await core.request(native.path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: native.body,
  });
  return audioTextResponse(response, core.signal, headers);
}
export async function audioTextResponse(response: Response, signal: AbortSignal, headers: Headers) {
  const type = response.headers.get('content-type')?.split(';')[0]?.trim();
  const bytes = await readBytes(response, 1024 * 1024, signal);
  let text: unknown;
  if (type === 'application/json') {
    const result = readJson(bytes);
    text = isRecord(result) && !result.error ? result.text : undefined;
  } else if (type === 'text/plain') text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (typeof text !== 'string' || text.length > 256_000) rejectRequest(502);
  return Response.json({ items: [{ type: 'text', mime_type: 'text/plain', text }] }, { headers });
}
export async function observeAudio(core: Core, operation: string, headers: Headers) {
  const path = `/pg/tasks/${operation}`;
  for (;;) {
    const task = await core.json(path);
    if (task.task_id !== operation || typeof task.status !== 'string') rejectRequest(502);
    if (task.status === 'SUCCESS') break;
    if (task.status === 'UNKNOWN') rejectRequest(409);
    if (!['NOT_START', 'SUBMITTED', 'QUEUED', 'IN_PROGRESS'].includes(task.status))
      rejectRequest(502);
    await waitForTask(core.signal);
  }
  return audioArtifacts(core, { path, operation }, headers);
}
async function audioArtifacts(
  core: Core,
  { path, operation }: { path: string; operation: string },
  headers: Headers,
) {
  const result = await core.json(`${path}/artifacts`);
  if (
    result.task_id !== operation ||
    !Array.isArray(result.artifacts) ||
    result.artifacts.length === 0 ||
    result.artifacts.length > 32
  )
    rejectRequest(502);
  const items: MediaItem[] = [],
    seen = new Set<string>();
  let total = 0;
  for (const artifact of result.artifacts) {
    if (
      !isRecord(artifact) ||
      typeof artifact.key !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(artifact.key) ||
      seen.has(artifact.key)
    )
      rejectRequest(502);
    seen.add(artifact.key);
    if (artifact.type !== 'audio') continue;
    const media = await readMedia(
      core,
      `${path}/artifacts/${encodeURIComponent(artifact.key)}/content`,
      { kind: 'audio', maximum: maxMediaBytes - total },
    );
    if (
      typeof artifact.mime_type === 'string' &&
      artifact.mime_type &&
      artifact.mime_type !== media.type
    )
      rejectRequest(502);
    total += media.bytes.length;
    items.push(binaryItem('audio', media.bytes, media.type));
  }
  if (items.length === 0) rejectRequest(502);
  return Response.json({ items }, { headers });
}
function waitForTask(signal: AbortSignal) {
  return delay(3000, undefined, { signal }).catch((error: unknown) => {
    signal.throwIfAborted();
    throw error;
  });
}
