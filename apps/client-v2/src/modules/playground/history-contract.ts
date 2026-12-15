import { z } from 'zod';
import { maxText, type PlaygroundIdentity } from './contract';

export const historyPath = '/api/playground/generations';
export const generationIdPattern = /^[A-Za-z0-9_-]{1,64}$/;
export const historyAssetKeyPattern = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/;
export const historyTargetSchema = z.strictObject({
  locale: z
    .string()
    .min(2)
    .max(100)
    .regex(/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/),
  modelSlug: z
    .string()
    .max(120)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  expectedModelId: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[A-Za-z0-9][A-Za-z0-9_.:+/-]*$/)
    .refine((value) => value.split('/').every((part) => part && part !== '.' && part !== '..')),
  kind: z.enum(['image', 'video', 'audio']),
});
export type HistoryTarget = z.infer<typeof historyTargetSchema>;
export interface HistoryScope extends HistoryTarget {
  identity: PlaygroundIdentity;
}
export const historyCursorSchema = z
  .string()
  .min(1)
  .max(2048)
  .refine((value) =>
    Array.from(value).every(
      (character) => character.charCodeAt(0) > 32 && character.charCodeAt(0) !== 127,
    ),
  );
const unixTime = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const assetFields = {
  key: z.string().regex(historyAssetKeyPattern),
  mime_type: z.string().max(128),
  content_url: z.string().max(4096).nullable(),
  availability: z.enum(['pending', 'available', 'expired', 'unavailable', 'failed']),
  expires_at: unixTime.nullable(),
  delivery: z
    .strictObject({
      url: z.string().min(1).max(2048),
      hosts: z.array(z.string().min(1).max(255)).min(1).max(128),
    })
    .optional(),
};
const artifactSchema = z.strictObject({
  ...assetFields,
  type: z.enum(['image', 'video', 'audio', 'text']),
});
const referenceSchema = z.strictObject({
  ...assetFields,
  role: z.enum(['reference', 'first_frame', 'last_frame', 'motion_reference', 'audio_input']),
  index: z.number().int().min(0).max(31),
  name: z.string().max(1024),
});
const summaryFields = {
  id: z.string().regex(generationIdPattern),
  request_id: z.string().regex(generationIdPattern),
  model: z.string().min(1).max(255),
  kind: z.enum(['image', 'video', 'audio']),
  source: z.literal('playground'),
  operation: z.enum([
    'image.generate',
    'image.edit',
    'video.text-to-video',
    'video.image-to-video',
    'audio.speech',
    'audio.music',
    'audio.transcribe',
    'audio.translate',
  ]),
  status: z.enum(['queued', 'running', 'succeeded', 'failed', 'unknown']),
  created_at: unixTime,
  updated_at: unixTime,
  task_id: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,256}$/)
    .nullable(),
  prompt_excerpt: z
    .string()
    .refine((value) => Array.from(value).length <= 200)
    .nullable(),
  input_available: z.boolean(),
  artifacts: z.array(artifactSchema).max(32),
  failure: z
    .strictObject({ code: z.literal('generation_failed'), message: z.string().max(1024) })
    .nullable(),
};
const settingKeys = z.enum([
  'n',
  'size',
  'response_format',
  'aspect_ratio',
  'resolution',
  'seconds',
  'duration',
  'generate_audio',
  'camera_fixed',
  'character_orientation',
  'voice',
  'speed',
  'temperature',
  'instructions',
  'language',
  'stream_format',
  'mode',
  'music_version',
  'custom_mode',
  'instrumental',
  'style',
  'lyrics',
  'title',
]);
const inputSchema = z.strictObject({
  prompt: z.string().max(maxText),
  settings: z.partialRecord(
    settingKeys,
    z.union([z.string().max(maxText), z.number().finite(), z.boolean(), z.null()]),
  ),
  reference_assets: z.array(referenceSchema).max(32),
});
export const generationSummarySchema = z.strictObject(summaryFields);
export const generationDetailSchema = z.strictObject({
  ...summaryFields,
  input: inputSchema.nullable(),
});
export const generationPageSchema = z.strictObject({
  items: z.array(generationSummarySchema).max(50),
  next_cursor: historyCursorSchema.nullable(),
});
export type HistoryArtifact = z.infer<typeof artifactSchema>;
export type HistoryReference = z.infer<typeof referenceSchema>;
export type HistoryAsset = HistoryArtifact | HistoryReference;
export type GenerationSummary = z.infer<typeof generationSummarySchema>;
export type GenerationDetail = z.infer<typeof generationDetailSchema>;
export type GenerationPage = z.infer<typeof generationPageSchema>;

export function historyQuery(target: HistoryTarget) {
  return new URLSearchParams({
    locale: target.locale,
    modelSlug: target.modelSlug,
    expectedModelId: target.expectedModelId,
    kind: target.kind,
  });
}

export function historyAssetPath(target: HistoryTarget, generationId: string, key: string) {
  if (!generationIdPattern.test(generationId) || !historyAssetKeyPattern.test(key))
    throw new TypeError('Invalid history resource');
  return `${historyPath}/${generationId}/assets/${key}/content?${historyQuery(target)}`;
}

export function historyMimeAllowed(asset: HistoryAsset, mime: string) {
  let type: HistoryArtifact['type'] = 'image';
  if ('type' in asset) ({ type } = asset);
  else if (asset.role === 'audio_input') type = 'audio';
  else if (asset.role === 'motion_reference') type = 'video';
  const types = {
    image: ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'],
    video: ['video/mp4', 'video/webm'],
    audio: [
      'audio/mpeg',
      'audio/wav',
      'audio/flac',
      'audio/ogg',
      'audio/mp4',
      'audio/aac',
      'audio/webm',
    ],
    text: ['text/plain', 'application/json'],
  };
  return types[type].includes(mime);
}

export type HistoryErrorCode =
  | 'invalid_generation_query'
  | 'generation_not_found'
  | 'generation_asset_not_found'
  | 'generation_not_ready'
  | 'generation_asset_expired'
  | 'generation_storage_unavailable'
  | 'generation_artifacts_unavailable'
  | 'playground_history_unavailable';

export function historyRetryAfterSeconds(
  value: string | null,
  now = Date.now(),
): number | undefined {
  if (value === null) return undefined;
  if (/^\d+$/.test(value)) {
    const seconds = Number(value);
    return Number.isSafeInteger(seconds) ? seconds : undefined;
  }
  if (
    !/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(
      value,
    )
  )
    return undefined;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toUTCString() !== value) return undefined;
  return Math.max(0, Math.ceil((timestamp - now) / 1000));
}

export function historyReferenceRoleAllowed(
  operation: GenerationSummary['operation'],
  role: HistoryReference['role'],
) {
  if (operation === 'image.edit') return role === 'reference';
  if (operation === 'video.image-to-video')
    return role === 'first_frame' || role === 'last_frame' || role === 'motion_reference';
  if (operation === 'audio.transcribe' || operation === 'audio.translate')
    return role === 'audio_input';
  return false;
}
