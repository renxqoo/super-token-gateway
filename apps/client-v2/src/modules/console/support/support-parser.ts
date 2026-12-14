import { z } from 'zod';
import { supportStatuses, supportTypes } from './support-contract';
import { supportId, supportReferenceSchema, supportAttachmentSchema } from './support-input';
export { supportUploadSchema } from './support-input';
import { isStringLengthInRange } from '../../../lib/validation';

const userId = z.string().min(1).max(64);
const date = z.iso.datetime();
const integer = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const supportTicketSchema = z.object({
  id: supportId,
  user_id: userId,
  type: z.enum(supportTypes),
  title: z.string().refine((value) => isStringLengthInRange(value, { minimum: 1, maximum: 80 })),
  reference: supportReferenceSchema.nullable(),
  status: z.enum(supportStatuses),
  version: integer.min(1),
  created_at: date,
  updated_at: date,
});
const message = z.object({
  id: supportId,
  author_id: userId,
  author_role: z.enum(['user', 'admin']),
  content: z
    .string()
    .refine((value) => isStringLengthInRange(value, { minimum: 1, maximum: 2000 })),
  created_at: date,
  attachments: z.array(supportAttachmentSchema).max(3),
});
const event = z.object({
  actor_id: userId,
  actor_role: z.enum(['user', 'admin']),
  previous_status: z.enum(supportStatuses).nullable(),
  new_status: z.enum(supportStatuses),
  version: integer.min(1),
  created_at: date,
});
export function supportPageSchema<T extends z.ZodType>(item: T) {
  return z
    .object({
      items: z.array(item).max(100),
      total: integer,
      page: integer.min(1).max(10000),
      size: integer.min(1).max(100),
    })
    .refine((value) => value.items.length <= value.size && value.total >= value.items.length);
}
export const supportTicketsSchema = supportPageSchema(supportTicketSchema);
export const supportMessagesSchema = supportPageSchema(message).safeExtend({
  events: z.array(event).max(100),
});
export const supportMutationSchema = z.object({
  ticket: supportTicketSchema,
  message_id: supportId,
  reused: z.boolean(),
});
export const supportCapabilitiesSchema = z.union([
  z.object({ enabled: z.literal(false) }),
  z
    .object({
      enabled: z.literal(true),
      types: z.array(z.enum(supportTypes)).min(1).max(4),
      statuses: z.array(z.enum(supportStatuses)).min(1).max(4),
      max_title_characters: integer.min(1).max(80),
      min_description_characters: integer.min(1).max(2000),
      max_content_characters: integer.min(1).max(2000),
      max_attachments: integer.min(1).max(3),
      max_attachment_bytes: integer.min(1).max(5242880),
      attachment_mime_types: z
        .array(z.enum(['image/png', 'image/jpeg', 'image/webp']))
        .min(1)
        .max(3),
      upload_ttl_seconds: integer.min(1),
    })
    .refine((value) => value.min_description_characters <= value.max_content_characters),
]);
export const supportAccountSchema = z.object({ id: userId, role: integer, status: integer });
