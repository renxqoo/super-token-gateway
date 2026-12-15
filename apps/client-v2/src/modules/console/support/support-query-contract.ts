import { z } from 'zod';
import {
  supportId,
  supportQuerySchema,
  supportReferenceOptionSchema,
  supportReferenceQuerySchema,
} from './support-input';
import {
  supportCapabilitiesSchema,
  supportMessagesSchema,
  supportPageSchema,
  supportTicketSchema,
  supportTicketsSchema,
} from './support-parser';
import type { SupportMode, SupportQuery, SupportReferenceQuery } from './support-contract';

function parameters(search: URLSearchParams, allowed: string[]) {
  const entries = [...search.entries()];
  if (
    entries.some(([key]) => !allowed.includes(key)) ||
    new Set(search.keys()).size !== entries.length
  )
    return null;
  return Object.fromEntries(entries);
}
function integer(value: string | undefined, fallback: number) {
  if (value === undefined) return fallback;
  return /^[1-9][0-9]*$/.test(value) ? Number(value) : NaN;
}
export function parseSupportBootstrapParameters(search: URLSearchParams) {
  return search.size === 0;
}
export function parseSupportListParameters(search: URLSearchParams) {
  const raw = parameters(search, ['mode', 'page', 'size', 'status', 'type', 'user_id']);
  if (!raw || !isMode(raw.mode)) return null;
  const { mode, ...input } = raw;
  const parsed = supportQuerySchema.safeParse({
    ...input,
    page: integer(raw.page, 1),
    size: integer(raw.size, 20),
  });
  return parsed.success && (mode === 'admin' || parsed.data.user_id === undefined)
    ? { mode, query: parsed.data }
    : null;
}
export function parseSupportDetailParameters(search: URLSearchParams, id: string) {
  const raw = parameters(search, ['mode', 'page']);
  if (!raw || !isMode(raw.mode) || !supportId.safeParse(id).success) return null;
  const page = integer(raw.page, 1);
  return page >= 1 && page <= 10000 && Number.isSafeInteger(page)
    ? { mode: raw.mode, id, page }
    : null;
}
export function parseSupportReferenceParameters(search: URLSearchParams) {
  const raw = parameters(search, ['type', 'page', 'search']);
  if (!raw) return null;
  const parsed = supportReferenceQuerySchema.safeParse({
    ...raw,
    page: integer(raw.page, 1),
    search: raw.search ?? '',
  });
  return parsed.success ? parsed.data : null;
}
function isMode(mode: string | undefined): mode is SupportMode {
  return mode === 'user' || mode === 'admin';
}
export function supportListParameters(input: SupportQuery) {
  return {
    page: input.page,
    size: input.size,
    ...(input.status ? { status: input.status } : {}),
    ...(input.type ? { type: input.type } : {}),
    ...(input.user_id ? { user_id: input.user_id } : {}),
  };
}
export function parseSupportBootstrap(value: unknown) {
  const parsed = z
    .object({ capabilities: supportCapabilitiesSchema, canManage: z.boolean() })
    .safeParse(value);
  return parsed.success ? parsed.data : null;
}
export function parseSupportTickets(value: unknown, input: SupportQuery) {
  const parsed = supportTicketsSchema.safeParse(value);
  return parsed.success && parsed.data.page === input.page && parsed.data.size === input.size
    ? parsed.data
    : null;
}
export function parseSupportConversation(value: unknown, id: string, page: number) {
  const parsed = z
    .object({ ticket: supportTicketSchema, messages: supportMessagesSchema })
    .safeParse(value);
  return parsed.success &&
    parsed.data.ticket.id === id &&
    parsed.data.messages.page === page &&
    parsed.data.messages.size === 20
    ? parsed.data
    : null;
}
export function parseSupportReferences(value: unknown, input: SupportReferenceQuery) {
  const parsed = supportPageSchema(supportReferenceOptionSchema).safeParse(value);
  return parsed.success &&
    parsed.data.page === input.page &&
    parsed.data.size === 20 &&
    parsed.data.items.every(
      (item) => item.type === input.type && (!input.search || item.id === input.search),
    )
    ? parsed.data
    : null;
}

function firstParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export function parseSupportPageSearchParams(
  raw: Record<string, string | string[] | undefined> | undefined,
  mode: SupportMode,
): SupportQuery {
  const { shape } = supportQuerySchema;
  return {
    page: shape.page.safeParse(integer(firstParam(raw?.page), 1)).data ?? 1,
    size: 20,
    status: shape.status.safeParse(firstParam(raw?.status)).data,
    type: shape.type.safeParse(firstParam(raw?.type)).data,
    user_id:
      mode === 'admin' ? shape.user_id.safeParse(firstParam(raw?.user_id)?.trim()).data : undefined,
  };
}
