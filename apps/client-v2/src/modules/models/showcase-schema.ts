import { z } from 'zod';
import type {
  PublicModelShowcase,
  PublicShowcaseRecipe,
} from '../../lib/content/model-contracts.generated';

const prompt = z.string().refine((value) => Array.from(value).length <= 20_000);
const requiredPrompt = prompt.refine((value) => value.trim().length > 0);
const resolution = z.string().min(1).max(12);
const aspectRatio = z
  .string()
  .regex(/^(?:auto|adaptive|[1-9]\d?:[1-9]\d?)$/)
  .optional();
const durationSeconds = z.number().int().min(1).max(120);
const reference = z.strictObject({
  id: z.uuid(),
  role: z.enum(['reference', 'first_frame', 'last_frame']),
  media: z.uuid(),
});
const references = z.array(reference).max(16);
const imageSettings = z.strictObject({ resolution, aspectRatio });
export const showcaseRecipeSchema: z.ZodType<PublicShowcaseRecipe> = z
  .discriminatedUnion('operation', [
    z.strictObject({
      operation: z.literal('image.generate'),
      prompt: requiredPrompt,
      settings: imageSettings,
      references: references.length(0),
    }),
    z.strictObject({
      operation: z.literal('image.edit'),
      prompt: requiredPrompt,
      settings: imageSettings,
      references: references
        .min(1)
        .refine((items) => items.every((item) => item.role === 'reference')),
    }),
    z.strictObject({
      operation: z.literal('video.text-to-video'),
      prompt: requiredPrompt,
      settings: z.strictObject({
        resolution,
        durationSeconds,
        aspectRatio,
        cameraFixed: z.boolean().optional(),
        generateAudio: z.boolean().optional(),
      }),
      references: references.length(0),
    }),
    z.strictObject({
      operation: z.literal('video.image-to-video'),
      prompt,
      settings: z.strictObject({
        resolution,
        durationSeconds,
        generateAudio: z.boolean().optional(),
      }),
      references: references
        .min(1)
        .max(2)
        .refine(
          (items) =>
            items.filter((item) => item.role === 'first_frame').length === 1 &&
            items.filter((item) => item.role === 'last_frame').length <= 1 &&
            !items.some((item) => item.role === 'reference'),
        ),
    }),
  ])
  .refine(
    (recipe) => new Set(recipe.references.map((item) => item.id)).size === recipe.references.length,
  );
export const publicShowcaseSchema: z.ZodType<PublicModelShowcase> = z
  .strictObject({
    id: z.uuid(),
    key: z
      .string()
      .min(1)
      .max(80)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    title: z.string().min(1).max(256),
    description: z.string().max(2000),
    mediaType: z.enum(['image', 'video', 'audio', 'text', 'none']),
    media: z.uuid().nullable(),
    poster: z.uuid().nullable(),
    alt: z.string().max(512),
    outputText: z.string().max(100000).nullable(),
    provenance: z.strictObject({
      kind: z.enum(['illustration', 'model-output']).optional(),
      sourceLabel: z.string().optional(),
      sourceUrl: z.string().nullable().optional(),
      createdAt: z.string().nullable().optional(),
    }),
    usage: z.enum(['preview', 'remix']),
    previewContext: z
      .strictObject({
        prompt: z.string().nullable(),
        settings: z.record(z.string(), z.unknown()).nullable(),
      })
      .nullable(),
    recipe: showcaseRecipeSchema.nullable(),
    recipeHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
    reuseNotice: z.string().max(2000).nullable(),
  })
  .refine((item) =>
    item.usage === 'preview'
      ? item.recipe === null && item.recipeHash === null && item.reuseNotice === null
      : item.previewContext === null &&
        item.recipe !== null &&
        item.recipeHash !== null &&
        Boolean(item.reuseNotice?.trim()) &&
        item.mediaType === (item.recipe.operation.startsWith('image.') ? 'image' : 'video'),
  );
