import {
  minimaxMediaModels,
  mediaH3ModelId,
  mediaSeedance25ModelId,
} from './minimax-media-fixtures';
import { randomUUID } from 'node:crypto';
import { mediaFixtureTasks, mediaImageModelId, mediaVideoModelId } from './media-studio-fixtures';

export interface MediaCoreIntent extends Record<string, unknown> {
  kind: 'image' | 'video' | 'music' | 'asr';
  model: string;
  input: Record<string, unknown>;
}
export interface RecordedMediaTask {
  id: string;
  keyId: string;
  intentId: string;
  intent: MediaCoreIntent;
  reads: number;
}
export interface MediaTestState {
  tasks: RecordedMediaTask[];
  posts: Array<{ intentId: string; keyId: string; body: MediaCoreIntent }>;
  lookups: Array<{ intentId: string; keyId: string; body: MediaCoreIntent }>;
  catalogs: Array<{ keyId: string; kind: string }>;
  detailReads: string[];
  mode: 'normal' | 'disconnect' | 'unrecorded' | 'queued' | 'unknown' | 'failed' | 'hold';
  cameraFixed: boolean;
  capabilityAvailable: boolean;
  imageEditing: boolean;
  errorStatus: number;
  errorCode: string;
}
const accounts = new Map<string, MediaTestState>();
export function mediaGenerationState(username: string): MediaTestState {
  let state = accounts.get(username);
  if (!state) {
    state = {
      tasks: [],
      posts: [],
      lookups: [],
      catalogs: [],
      detailReads: [],
      mode: 'normal',
      cameraFixed: false,
      capabilityAvailable: true,
      imageEditing: false,
      errorStatus: 0,
      errorCode: '',
    };
    accounts.set(username, state);
  }
  return state;
}
export function recordMediaTask(
  state: MediaTestState,
  { intentId, keyId, body: intent }: MediaTestState['posts'][number],
) {
  const task = { id: randomUUID(), keyId, intentId, intent, reads: 0 };
  state.tasks.unshift(task);
  return task;
}
export function mediaTaskValue(owner: string, task: RecordedMediaTask, state: MediaTestState) {
  const base = mediaFixtureTasks(owner).find((entry) => entry.kind === task.intent.kind);
  if (!base) throw new Error('Missing fixture task');
  const status = taskStatus(task, state);
  let billing = 'reserved';
  let charge: string | null = null;
  if (status === 'failed') {
    billing = 'released';
    charge = '0';
  }
  const quantity = taskQuantity(task);
  let unitPrice = task.intent.input.resolution === '1080p' ? '8002' : '4001';
  if (isEditingImage(task, state)) unitPrice = editingImagePrice(task);
  if (task.intent.kind === 'asr' || task.intent.model === mediaH3ModelId)
    unitPrice = task.intent.input.resolution === '2K' ? '13' : '7';
  if (task.intent.model === mediaSeedance25ModelId) {
    unitPrice = '7';
    if (task.intent.input.resolution === '720p') unitPrice = '13';
    if (task.intent.input.resolution === '1080p') unitPrice = '19';
  }
  const price = (BigInt(unitPrice) * BigInt(quantity)).toString();
  if (status === 'success') {
    billing = 'settled';
    charge = price;
  }
  return {
    ...base,
    id: task.id,
    key_id: task.keyId,
    model: task.intent.model,
    state: status,
    billing_state: billing,
    price_version: task.intent.kind === 'image' ? 4 : 7,
    unit_price_micro: unitPrice,
    reservation_micro: price,
    charge_micro: charge,
    quantity,
    input: task.intent.input,
    artifact_available: status === 'success',
    artifact: status === 'success' ? recordedArtifact(task, base.artifact) : null,
    created_at: '2026-10-24T12:00:00Z',
    updated_at: '2026-10-24T12:01:00Z',
  };
}
function isEditingImage(task: RecordedMediaTask, state: MediaTestState) {
  return task.intent.kind === 'image' && state.imageEditing;
}
function editingImagePrice(task: RecordedMediaTask) {
  return task.intent.input.resolution === '4K' ? '40000' : '15000';
}
export function mediaGenerationModels(kind: string, cameraFixed = false) {
  if (kind === 'music' || kind === 'asr') return minimaxMediaModels(kind);
  const common = {
    enabled: true,
    quantity: 1,
    aspect_ratios: ['1:1', '16:9'],
    prompt_max_length: 1000,
  };
  return kind === 'image'
    ? [
        {
          ...common,
          id: '1',
          model: mediaImageModelId,
          kind,
          unit: 'image',
          unit_price_micro: '4001',
          version: 4,
          media_type: 'image/png',
          max_artifact_bytes: 20971520,
        },
      ]
    : [
        ...minimaxMediaModels(kind),
        {
          ...common,
          id: '2',
          model: mediaVideoModelId,
          kind,
          unit: 'second',
          version: 7,
          video_prices: { '720p': '4001', '1080p': '8002' },
          specifications: [
            { resolution: '720p', durations: [5, 10] },
            { resolution: '1080p', durations: [5] },
          ],
          resolutions: ['720p', '1080p'],
          durations: [5, 10],
          input_modes: ['text_to_video', 'image_to_video'],
          camera_fixed: cameraFixed,
          reference_image: {
            source: 'settled_core_image_task',
            same_key: true,
            media_types: ['image/png'],
            max_bytes: 10485760,
            aspect_ratio_from_image: true,
          },
        },
      ];
}

function taskStatus(task: RecordedMediaTask, state: MediaTestState) {
  if (state.mode === 'queued' || state.mode === 'unknown' || state.mode === 'failed')
    return state.mode;
  return task.reads < 3 ? 'running' : 'success';
}

function recordedArtifact(task: RecordedMediaTask, artifact: unknown): unknown {
  if (task.intent.kind === 'asr') {
    const duration = Number(task.intent.input.duration_ms);
    return {
      media_type: 'text/plain',
      text: 'Transcribed audio from the isolated test.',
      duration: duration / 1000,
      duration_ms: duration,
    };
  }
  if (task.intent.model === mediaH3ModelId)
    return {
      media_type: 'video/mp4',
      url: 'https://cdn.hailuoai.com/oneaster-media-fixture.mp4',
      temporary: true,
      archived: false,
      preview_supported: true,
      delivery: 'provider_url',
    };
  return artifact;
}

function taskQuantity(task: RecordedMediaTask): number {
  if (task.intent.kind === 'video') return Number(task.intent.input.duration);
  return task.intent.kind === 'asr' ? Math.ceil(Number(task.intent.input.duration_ms) / 1000) : 1;
}
