import 'server-only';
import { z } from 'zod';
import { hasControlCharacters } from '../../../lib/validation';
import { creationSourceSchema } from '../creation-source';
import { rejectRequest } from './errors.server';

const integer = z.number().int().nonnegative().nullable().optional();
const schema = z.object({
  request_id: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
  request_path: z
    .string()
    .regex(
      /^\/pg\/(?:chat\/completions|images\/(?:generations|edits)|videos|audio\/(?:speech|transcriptions|translations)|tasks\/[a-zA-Z0-9_-]{1,30})$/,
    ),
  status: z.string().regex(/^[a-z_]{1,32}$/),
  result_available: z.boolean(),
  created_at: integer,
  updated_at: integer,
  http_status: integer,
  charge_quota: integer,
  reserved_quota: integer,
  result_expires_at: integer,
  billing_state: z.enum(['unknown', 'settled', 'reserved', 'released']).optional(),
  task_status_url: z
    .string()
    .regex(/^\/pg\/(videos|tasks)\/[A-Za-z0-9_-]{1,256}$/)
    .nullable()
    .optional(),
  task_id: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,256}$/)
    .nullable()
    .optional(),
  task_status: z
    .enum(['NOT_START', 'SUBMITTED', 'QUEUED', 'IN_PROGRESS', 'FAILURE', 'SUCCESS', 'UNKNOWN'])
    .nullable()
    .optional(),
  response: z
    .object({
      status: z.number().int().min(200).max(599),
      content_type: z
        .string()
        .max(255)
        .refine((value) => !hasControlCharacters(value)),
      complete: z.boolean(),
      body: z.string(),
      encoding: z.literal('base64').optional(),
    })
    .nullable()
    .optional(),
});
export function recoveryMetadata(snapshot: Record<string, unknown>) {
  const parsed = schema.safeParse(snapshot);
  if (!parsed.success) rejectRequest(502);
  const { response, ...metadata } = parsed.data;
  if (metadata.result_available !== Boolean(response?.body.length)) rejectRequest(502);
  if (metadata.task_status_url) validateTask(metadata);
  const source = creationSourceSchema.safeParse(snapshot.creation_source);
  return {
    ...metadata,
    ...(source.success ? { creation_source: source.data } : {}),
    retry_allowed: false,
    ...(response
      ? {
          response: {
            status: response.status,
            content_type: response.content_type,
            complete: response.complete,
          },
        }
      : {}),
  };
}
function validateTask(snapshot: z.infer<typeof schema>) {
  const match = snapshot.task_status_url?.match(/^\/pg\/(videos|tasks)\/([A-Za-z0-9_-]{1,256})$/);
  if (
    !match ||
    (match[1] === 'videos'
      ? snapshot.request_path !== '/pg/videos'
      : !/^\/pg\/(?:tasks\/[a-zA-Z0-9_-]{1,30}|images\/(?:generations|edits))$/.test(
          snapshot.request_path,
        )) ||
    (snapshot.task_id != null && snapshot.task_id !== match[2])
  )
    rejectRequest(502);
}
