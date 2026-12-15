import { z } from 'zod';
import { supportStatuses, supportTypes } from './support-contract';
import { isStringLengthInRange } from '../../../lib/validation';

export const supportId = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
export const supportReferenceSchema = z.strictObject({
  type: z.enum(['task', 'request']),
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._~-]{0,190}$/),
});
export const supportReferenceOptionSchema = supportReferenceSchema.safeExtend({
  model: z.string().min(1).max(128).optional(),
  status: z.string().min(1).max(32).optional(),
  created_at: z.iso.datetime().optional(),
});
export const supportAttachmentSchema = z.object({
  id: supportId,
  mime_type: z.literal('image/png'),
  size_bytes: z.number().int().min(1).max(5242880),
  content_url: z.string(),
});
export const supportUploadSchema = supportAttachmentSchema.safeExtend({
  expires_at: z.iso.datetime(),
});

function text(min: number, max: number) {
  return z
    .string()
    .trim()
    .refine((value) => isStringLengthInRange(value, { minimum: min, maximum: max }))
    .refine((value) => Array.from(value).every(validTextCharacter));
}
function validTextCharacter(character: string) {
  const code = character.codePointAt(0) ?? 0;
  return (
    [9, 10, 13].includes(code) || (code >= 32 && code !== 127 && (code < 55296 || code > 57343))
  );
}
const attachments = z
  .array(supportId)
  .max(3)
  .refine((ids) => new Set(ids).size === ids.length);
export const createSupportSchema = z
  .strictObject({
    type: z.enum(supportTypes),
    title: text(1, 80),
    description: text(20, 2000),
    reference: supportReferenceSchema.optional(),
    attachment_ids: attachments,
  })
  .refine((value) => value.type !== 'generation' || value.reference !== undefined, {
    path: ['reference'],
  });
export const replySupportSchema = z.strictObject({
  content: text(1, 2000),
  attachment_ids: attachments,
});
export const supportIntentSchema = z.strictObject({
  key: z.uuid(),
  input: z.union([createSupportSchema, replySupportSchema]),
});
export const supportQuerySchema = z.strictObject({
  page: z.number().int().min(1).max(10000),
  size: z.number().int().min(1).max(100),
  status: z.enum(supportStatuses).optional(),
  type: z.enum(supportTypes).optional(),
  user_id: z.string().min(1).max(64).optional(),
});
export const supportStateSchema = z.strictObject({
  status: z.enum(supportStatuses),
  version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});
export const supportReferenceQuerySchema = z.strictObject({
  type: z.enum(['task', 'request']),
  page: z.number().int().min(1).max(10000),
  search: z
    .string()
    .max(191)
    .refine((value) => !value || /^[A-Za-z0-9][A-Za-z0-9._~-]*$/.test(value)),
});

export function hasSupportCredentials(input: {
  title?: string;
  description?: string;
  content?: string;
}) {
  return [input.title, input.description, input.content].some(
    (value) =>
      value &&
      (/(?:sk-|oak_)[A-Za-z0-9_-]{20,}/.test(value) ||
        /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(value)),
  );
}
