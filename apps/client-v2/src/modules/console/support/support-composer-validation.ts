import type { AuthResult } from '../../auth';
import { isStringLengthInRange } from '../../../lib/validation';
import type { SupportCapabilities, SupportIntent } from './support-contract';
import { createSupportSchema, hasSupportCredentials, replySupportSchema } from './support-input';

export type SupportFieldErrors = Partial<Record<'title' | 'content' | 'reference', string>>;

export function validateSupportDraft(
  input: unknown,
  reply: boolean,
  limits: Extract<SupportCapabilities, { enabled: true }>,
): AuthResult<SupportIntent['input']> & { fieldErrors?: SupportFieldErrors } {
  const parsed = reply ? replySupportSchema.safeParse(input) : createSupportSchema.safeParse(input);
  if (!parsed.success) {
    return invalidDraft(inputFieldErrors(parsed.error.issues, reply));
  }
  const content = 'content' in parsed.data ? parsed.data.content : parsed.data.description;
  const title = 'title' in parsed.data ? parsed.data.title : '';
  if (
    parsed.data.attachment_ids.length > limits.max_attachments ||
    ('type' in parsed.data && !limits.types.includes(parsed.data.type))
  )
    return invalidDraft();

  const fieldErrors = capabilityFieldErrors({ title, content }, reply, limits);
  if (Object.keys(fieldErrors).length > 0) return invalidDraft(fieldErrors);
  if (hasSupportCredentials({ title })) fieldErrors.title = 'errors.credentials';
  if (hasSupportCredentials({ content })) fieldErrors.content = 'errors.credentials';
  return Object.keys(fieldErrors).length > 0
    ? {
        ok: false,
        error: { kind: 'validation', upstreamCode: 'support_sensitive_content' },
        fieldErrors,
      }
    : { ok: true, data: parsed.data };
}

function invalidDraft(fieldErrors?: SupportFieldErrors) {
  return {
    ok: false as const,
    error: { kind: 'validation' as const, upstreamCode: 'support_invalid_input' },
    fieldErrors,
  };
}

function inputFieldErrors(issues: readonly { path: PropertyKey[] }[], reply: boolean) {
  const fieldErrors: SupportFieldErrors = {};
  for (const {
    path: [field],
  } of issues) {
    if (field === 'title') fieldErrors.title = 'titleHint';
    if (field === 'description' || field === 'content')
      fieldErrors.content = reply ? 'replyHint' : 'descriptionHint';
    if (field === 'reference') fieldErrors.reference = 'errors.reference';
  }
  return fieldErrors;
}

function capabilityFieldErrors(
  { title, content }: { title: string; content: string },
  reply: boolean,
  limits: Extract<SupportCapabilities, { enabled: true }>,
) {
  const fieldErrors: SupportFieldErrors = {};
  if (!reply && !isStringLengthInRange(title, { minimum: 1, maximum: limits.max_title_characters }))
    fieldErrors.title = 'errors.validation';
  if (
    !isStringLengthInRange(content, {
      minimum: reply ? 1 : limits.min_description_characters,
      maximum: limits.max_content_characters,
    })
  )
    fieldErrors.content = 'errors.validation';
  return fieldErrors;
}
