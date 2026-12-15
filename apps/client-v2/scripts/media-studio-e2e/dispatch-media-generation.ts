import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AuthTestAccount } from '../auth-e2e/auth-test-types';
import { readAuthTestJson } from '../auth-e2e/read-auth-test-json';
import { respondAuthTest } from '../auth-e2e/respond-auth-test';
import { readConsoleTestKeys } from '../console-e2e/dispatch-console-upstream';
import { readTestTranscription } from './read-test-transcription';
import { holdMediaResponse } from './hold-media-response';
import { readTestReference } from './read-test-reference';
import {
  mediaGenerationModels,
  mediaGenerationState,
  recordMediaTask,
  mediaTaskValue,
  type MediaCoreIntent,
  type MediaTestState,
} from './media-generation-state';

export async function dispatchMediaGeneration(
  request: IncomingMessage,
  response: ServerResponse,
  account: AuthTestAccount,
) {
  const url = new URL(request.url ?? '/', 'https://localhost');
  if (await dispatchPlayground(request, response, { account, url })) return true;
  const match = /^\/core\/v1\/keys\/(\d+)\/(task-models|transcriptions|tasks(?:\/lookup)?)$/.exec(
    url.pathname,
  );
  if (!match) return false;
  const [, keyId, operation] = match;
  if (operation === 'task-models' && request.method === 'GET') {
    catalog(response, { account, keyId, kind: url.searchParams.get('kind') ?? '' });
    return true;
  }
  if (request.method !== 'POST') return false;
  const body =
    operation === 'transcriptions'
      ? await readTestTranscription(request)
      : await readAuthTestJson(request);
  const intentId = request.headers['idempotency-key'];
  if (
    !body ||
    typeof intentId !== 'string' ||
    !/^[a-f\d-]{36}$/i.test(intentId) ||
    !isIntent(body)
  ) {
    fail(response, 400, 'unsupported_task');
    return true;
  }
  perform(response, { account, operation, entry: { intentId, keyId, body } });
  return true;
}
async function dispatchPlayground(
  request: IncomingMessage,
  response: ServerResponse,
  { account, url }: { account: AuthTestAccount; url: URL },
) {
  if (url.pathname === '/core/v1/model-catalog/detail' && request.method === 'GET') {
    playgroundCatalog(response, account, url);
    return true;
  }
  if (url.pathname === '/core/v1/playground/requests/by-intent' && request.method === 'GET') {
    return playgroundLookup(response, account, url);
  }
  if (
    ['/core/v1/playground/tasks', '/core/v1/playground/media-tasks'].includes(url.pathname) &&
    request.method === 'POST'
  ) {
    const body = url.pathname.endsWith('/media-tasks')
      ? await readTestReference(request)
      : await readAuthTestJson(request);
    const intentId = request.headers['idempotency-key'];
    if (
      !body ||
      !isIntent(body) ||
      !['image', 'video'].includes(body.kind) ||
      typeof intentId !== 'string'
    ) {
      fail(response, 400, 'unsupported_task');
      return true;
    }
    perform(response, {
      account,
      operation: 'playground',
      entry: { intentId, keyId: 'playground', body },
    });
    return true;
  }
  return false;
}
function playgroundLookup(response: ServerResponse, account: AuthTestAccount, url: URL) {
  const state = mediaGenerationState(account.username);
  const intentId = url.searchParams.get('intent_id');
  const task = state.tasks.find(
    (item) => item.intentId === intentId && item.keyId === 'playground',
  );
  if (!task) return false;
  state.lookups.push({ intentId: task.intentId, keyId: task.keyId, body: task.intent });
  const detail = mediaTaskValue(account.id, task, state);
  respondAuthTest(response, {
    id: task.id,
    model: task.intent.model,
    state: detail.state,
    billing_state: detail.billing_state,
  });
  return true;
}
function playgroundCatalog(response: ServerResponse, account: AuthTestAccount, url: URL) {
  const state = mediaGenerationState(account.username);
  const model = [
    ...mediaGenerationModels('image'),
    ...mediaGenerationModels('video', state.cameraFixed),
  ].find((item) => item.model === url.searchParams.get('model'));
  if (!model) {
    respondAuthTest(response, null, 404);
    return;
  }
  state.catalogs.push({ keyId: 'playground', kind: model.kind });
  const detail = mediaCatalogModel(model, state.capabilityAvailable);
  respondAuthTest(
    response,
    state.imageEditing && model.kind === 'image' ? imageEditingCatalog(detail) : detail,
  );
}
function imageEditingCatalog(detail: ReturnType<typeof mediaCatalogModel>) {
  const specifications = [
    { resolution: '1K', aspect_ratios: ['1:1', '16:9'], unit_price_micro: '15000' },
    { resolution: '4K', aspect_ratios: ['1:1', '1:8'], unit_price_micro: '40000' },
  ];
  return {
    ...detail,
    pricing: {
      ...detail.pricing,
      rows: specifications.map((spec) => ({
        unit: 'image',
        resolution: spec.resolution,
        price_micro: spec.unit_price_micro,
      })),
    },
    capabilities: {
      ...detail.capabilities,
      prompt_min_length: 4,
      prompt_max_length: 20000,
      aspect_ratios: ['1:1', '16:9', '1:8'],
      resolutions: ['1K', '4K'],
      default_resolution: '1K',
      default_aspect_ratio: '1:1',
      input_modes: ['text_to_image', 'image_to_image'],
      specifications,
      reference_image: {
        sources: ['settled_core_image_task', 'node_media'],
        same_key: true,
        media_types: ['image/png'],
        max_bytes: 10485760,
        max_images: 1,
      },
    },
  };
}
export function mediaCatalogModel(value: Record<string, unknown>, available = true) {
  const rows =
    value.kind === 'image'
      ? [{ code: 'image', unit: 'image', price_micro: value.unit_price_micro }]
      : Object.entries(
          value.video_prices && typeof value.video_prices === 'object' ? value.video_prices : {},
        ).map(([resolution, price_micro]) => ({
          code: `video-${resolution}`,
          unit: 'second',
          resolution,
          price_micro,
        }));
  return {
    model: value.model,
    kind: value.kind,
    available,
    pricing: {
      source: 'administrator',
      quote_locked: false,
      currency: 'CREDITS',
      micro_per_credit: 10000,
      price_version: value.version,
      rows,
    },
    capabilities: {
      quantity: value.quantity,
      prompt_max_length: value.prompt_max_length,
      aspect_ratios: value.aspect_ratios,
      input_modes: value.input_modes,
      camera_fixed: value.camera_fixed,
      reference_image: value.reference_image,
      resolutions: value.resolutions,
      specifications: value.specifications,
    },
  };
}
function catalog(
  response: ServerResponse,
  { account, keyId, kind }: { account: AuthTestAccount; keyId: string; kind: string },
) {
  const state = mediaGenerationState(account.username);
  state.catalogs.push({ keyId, kind });
  const key = readConsoleTestKeys(account).find((value) => value.id === keyId);
  if (!key || !key.enabled || key.revoked_at) return fail(response, 403, 'invalid_key');
  const models = mediaGenerationModels(kind, state.cameraFixed).filter(
    (model) => key.models.length === 0 || key.models.includes(model.model),
  );
  return respondAuthTest(response, state.capabilityAvailable ? models : []);
}
function perform(
  response: ServerResponse,
  {
    account,
    operation,
    entry,
  }: { account: AuthTestAccount; operation: string; entry: MediaTestState['posts'][number] },
) {
  const { keyId, intentId, body } = entry;
  const state = mediaGenerationState(account.username);
  const existing = state.tasks.find((task) => task.intentId === intentId && task.keyId === keyId);
  if (operation === 'tasks/lookup') state.lookups.push(entry);
  else state.posts.push(entry);
  if (existing && JSON.stringify(existing.intent) !== JSON.stringify(body))
    return fail(response, 409, 'idempotency_conflict');
  if (operation === 'tasks/lookup')
    return respondAuthTest(response, {
      recorded: !!existing,
      task: existing ? accepted(existing.id, true) : null,
    });
  const key = readConsoleTestKeys(account).find((value) => value.id === keyId);
  if (operation !== 'playground' && !allowedKey(key, body.model))
    return fail(response, 403, 'model_denied');
  if (state.errorStatus) return fail(response, state.errorStatus, state.errorCode);
  if (state.mode === 'unrecorded') return fail(response, 503, 'test_failure');
  if (!referenceAvailable(state, entry)) return fail(response, 422, 'reference_image_unavailable');
  const task = existing ?? recordMediaTask(state, entry);
  if (state.mode === 'disconnect') response.destroy();
  else if (state.mode === 'hold') holdMediaResponse(response, state, accepted(task.id, !!existing));
  else respondAuthTest(response, accepted(task.id, !!existing), 202);
}
function referenceAvailable(state: MediaTestState, entry: MediaTestState['posts'][number]) {
  const reference = entry.body.input.image_task_id;
  return (
    reference === undefined ||
    state.tasks.some(
      (task) =>
        task.id === reference &&
        task.keyId === entry.keyId &&
        task.intent.kind === 'image' &&
        task.reads >= 3,
    )
  );
}
function accepted(id: string, reused: boolean) {
  return { id, reused, status_url: `/core/v1/tasks/${id}` };
}
function fail(response: ServerResponse, status: number, code: string) {
  response
    .writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    .end(
      JSON.stringify({
        success: false,
        data: null,
        error: {
          code,
          message: 'Private supplier detail must never reach the browser',
          type: 'test',
        },
      }),
    );
}
function isIntent(body: Record<string, unknown>): body is MediaCoreIntent {
  if (
    !['image', 'video', 'music', 'asr'].includes(String(body.kind)) ||
    typeof body.model !== 'string' ||
    typeof body.input !== 'object' ||
    body.input === null ||
    Array.isArray(body.input)
  )
    return false;
  const input = Object.fromEntries(Object.entries(body.input));
  return body.kind === 'asr'
    ? typeof input.audio_sha256 === 'string' && typeof input.duration_ms === 'number'
    : typeof input.prompt === 'string';
}

function allowedKey(
  key: ReturnType<typeof readConsoleTestKeys>[number] | undefined,
  model: string,
): boolean {
  return (
    key !== undefined && key.enabled && (key.models.length === 0 || key.models.includes(model))
  );
}
