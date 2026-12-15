import { z } from 'zod';

const choices = z.array(z.string().min(1).max(128)).max(128);
export const videoReferenceCount = z.number().int().min(0).max(50);
const limits = {
  minPrompt: z.number().int().min(0).max(65_536),
  maxPrompt: z.number().int().min(1).max(65_536),
  text: z.boolean(),
  references: z.number().int().min(0).max(16),
  referenceMaxBytes: z
    .number()
    .int()
    .min(1)
    .max(8 * 1024 * 1024),
  referenceMaxDimension: z.number().int().min(1).max(8192),
};
export const visualCapabilitySchema = z
  .discriminatedUnion('kind', [
    z.object({
      ...limits,
      kind: z.literal('image'),
      specifications: z
        .array(
          z.object({
            resolution: z.string().min(1).max(12),
            aspectRatios: choices.min(1),
          }),
        )
        .min(1)
        .max(16),
    }),
    z.object({
      ...limits,
      kind: z.literal('video'),
      references: videoReferenceCount,
      specifications: z
        .array(
          z.object({
            resolution: z.string().min(1).max(12),
            durations: z.array(z.number().int().min(1).max(120)).min(1).max(120),
          }),
        )
        .min(1)
        .max(16),
      aspectRatios: choices,
      supportsLastFrame: z.boolean(),
      cameraFixed: z.boolean(),
      generateAudio: z.boolean(),
      motionReference: z
        .object({
          maxBytes: z
            .number()
            .int()
            .positive()
            .max(32 * 1024 * 1024),
          maxDimension: z.number().int().positive().max(8192),
          minDuration: z.number().positive(),
          maxDuration: z.number().positive().max(120),
        })
        .optional(),
    }),
  ])
  .refine((value) => value.maxPrompt >= value.minPrompt);
export const taskPathSchema = z.string().regex(/^\/pg\/tasks\/[a-zA-Z0-9_-]{1,30}$/);
export const audioCapabilitySchema = z
  .object({
    operations: z
      .array(z.enum(['speech', 'music', 'transcribe', 'translate']))
      .min(1)
      .max(4),
    speechProtocol: z.enum(['standard', 'task']).optional(),
    taskPath: taskPathSchema.optional(),
    voices: choices.optional(),
    musicVersions: choices.optional(),
    maxPrompt: z.number().int().min(1).max(65_536),
    fieldLimits: z
      .partialRecord(
        z.enum(['voice', 'instructions', 'language', 'style', 'lyrics', 'title']),
        z.number().int().min(1).max(65_536),
      )
      .optional(),
  })
  .refine((value) => value.speechProtocol !== 'task' || value.taskPath !== undefined);
export const generationCapabilitySchema = z.object({
  version: z.literal(1),
  visual: visualCapabilitySchema.optional(),
  audio: audioCapabilitySchema.optional(),
});
