import { z } from 'zod';
import { videoReferenceCount } from './capability-schema';
import { publicShowcaseSchema } from '../models/showcase-schema';
const mediaSchema = z.strictObject({
  bindingId: z.uuid(),
  mediaDocumentId: z.uuid(),
  url: z.url().refine(isPublicMediaUrl),
  urlExpiresAt: z.string().optional(),
  mimeType: z.string(),
  bytes: z.number().int().min(0),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  alt: z.string(),
});
function isPublicMediaUrl(value: string) {
  try {
    const url = new URL(value);
    return (
      ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.hash
    );
  } catch {
    return false;
  }
}
const common = {
  modelId: z.string(),
  minPrompt: z.number().int().nonnegative(),
  maxPrompt: z.number().int().positive(),
  text: z.boolean(),
  references: z.number().int().min(0).max(16),
  referenceMaxBytes: z.number().positive().optional(),
  referenceMaxDimension: z.number().positive().optional(),
};
const capabilitiesSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...common,
    kind: z.literal('image'),
    specifications: z.array(
      z.strictObject({ resolution: z.string(), aspectRatios: z.array(z.string()) }),
    ),
  }),
  z.strictObject({
    ...common,
    kind: z.literal('video'),
    references: videoReferenceCount,
    aspectRatios: z.array(z.string()),
    specifications: z.array(
      z.strictObject({ resolution: z.string(), durations: z.array(z.number().int().positive()) }),
    ),
    supportsLastFrame: z.boolean().nullable().optional(),
    motionReference: z
      .object({
        maxBytes: z.number().positive(),
        maxDimension: z.number().positive(),
        minDuration: z.number().positive(),
        maxDuration: z.number().positive(),
      })
      .optional(),
    cameraFixed: z.boolean(),
    generateAudio: z.boolean(),
  }),
]);
export const manifestSchema = z.strictObject({
  modelDocumentId: z.uuid(),
  modelVersionId: z.uuid(),
  modelId: z.string(),
  showcase: publicShowcaseSchema,
  media: z.record(z.string(), mediaSchema),
  capabilities: capabilitiesSchema.nullable(),
  rates: z.array(
    z.object({
      unit: z.enum(['million_tokens', 'image', 'second']),
      priceMicro: z.string().regex(/^\d+$/),
      resolution: z.string().nullable(),
      durations: z.array(z.number().int().positive()),
      generateAudio: z.boolean().nullable(),
    }),
  ),
  availability: z.strictObject({
    state: z.enum(['preview-only', 'ready', 'unavailable']),
    reason: z.enum(['previewOnly', 'capabilityUnavailable', 'unsupportedRecipe']).nullable(),
  }),
});
