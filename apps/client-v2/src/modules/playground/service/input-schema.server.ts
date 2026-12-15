import 'server-only';
import { z } from 'zod';
import { referenceSchema } from '../reference-contract';
import { taskPathSchema } from '../capability-schema';
import { maxChatOutputTokens, maxText, operations } from '../contract';

const modelId = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:+/-]*$/);
const prompt = z
  .string()
  .min(1)
  .refine((value) => Array.from(value).length <= maxText)
  .refine((value) => value.trim().length > 0);
const aspectRatio = z.string().min(1).max(maxText).optional();
const resolution = z.string().min(1).max(12);
export const playgroundTarget = {
  locale: z
    .string()
    .min(2)
    .max(100)
    .regex(/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/),
  modelSlug: z
    .string()
    .max(120)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  expectedModelId: modelId,
};
export { referenceSchema } from '../reference-contract';
const references = z.array(referenceSchema).max(16).optional();
export const playgroundSchema = z.discriminatedUnion('operation', [
  z.strictObject({
    ...playgroundTarget,
    operation: z.literal(operations.chat),
    systemPrompt: z.string().max(maxText).optional(),
    settings: z.strictObject({
      maxOutputTokens: z.number().int().min(1).max(maxChatOutputTokens).optional(),
      temperature: z.number().min(0).max(2).optional(),
      reasoningEffort: z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh']).optional(),
    }),
    messages: z
      .array(z.strictObject({ role: z.enum(['user', 'assistant']), content: prompt }))
      .min(1)
      .max(40),
  }),
  z.strictObject({
    ...playgroundTarget,
    operation: z.enum([operations.image, operations.edit]),
    prompt,
    settings: z.strictObject({ resolution, aspectRatio }),
    references,
  }),
  z.strictObject({
    ...playgroundTarget,
    operation: z.enum([operations.video, operations.animate]),
    prompt: z.string().refine((value) => Array.from(value).length <= maxText),
    settings: z.strictObject({
      resolution,
      aspectRatio,
      durationSeconds: z.number().int().min(1).max(120),
      cameraFixed: z.boolean().optional(),
      generateAudio: z.boolean().optional(),
    }),
    references,
  }),
  z.strictObject({
    ...playgroundTarget,
    operation: z.literal(operations.speech),
    prompt,
    settings: z.strictObject({
      voice: z.string().trim().min(1).max(maxText).optional(),
      instructions: z.string().trim().min(1).max(maxText).optional(),
      protocol: z.enum(['standard', 'task']).optional(),
      taskPath: taskPathSchema.optional(),
    }),
  }),
  z.strictObject({
    ...playgroundTarget,
    operation: z.literal(operations.music),
    prompt: z.string().max(maxText),
    settings: z.strictObject({
      musicVersion: z.string().min(1).max(128),
      taskPath: taskPathSchema,
      customMode: z.boolean(),
      instrumental: z.boolean(),
      style: z.string().max(maxText).optional(),
      lyrics: z.string().max(maxText).optional(),
      title: z.string().max(maxText).optional(),
    }),
  }),
  z.strictObject({
    ...playgroundTarget,
    operation: z.enum([operations.transcribe, operations.translate]),
    settings: z.strictObject({
      language: z
        .string()
        .regex(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/)
        .optional(),
    }),
  }),
]);
export type ParsedInput = z.infer<typeof playgroundSchema>;
