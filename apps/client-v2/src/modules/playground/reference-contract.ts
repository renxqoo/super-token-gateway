import { z } from 'zod';

export const referenceSchema = z
  .strictObject({
    url: z
      .url()
      .max(2048)
      .refine((value) => {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
      }),
    mime_type: z.enum(['image/png', 'video/mp4']),
    size_bytes: z
      .number()
      .int()
      .min(1)
      .max(32 * 1024 * 1024),
    width: z.number().int().min(1).max(8192),
    height: z.number().int().min(1).max(8192),
    duration_seconds: z.number().positive().max(120).optional(),
    receipt: z.string().min(1).max(8192),
    proof: z.string().min(1).max(4096),
    expires_at: z.number().int().positive(),
    role: z.enum(['reference', 'first_frame', 'last_frame', 'motion_reference']),
  })
  .refine(
    (value) =>
      value.width * value.height <= 16_777_216 &&
      (value.role === 'motion_reference'
        ? value.mime_type === 'video/mp4' && value.duration_seconds !== undefined
        : value.mime_type === 'image/png' &&
          value.size_bytes <= 8 * 1024 * 1024 &&
          value.duration_seconds === undefined),
  );
