import 'server-only';
import { asText } from '../../../lib/console-api/atoms';
import type { AuthResult } from '../../auth';
import { readConsoleAccountContext, type ConsoleRequest } from '../service/server';
import { isRecord } from '../../../lib/validation';
import type {
  SupportAttachment,
  SupportBootstrap,
  SupportConversation,
  SupportMessage,
  SupportMode,
  SupportPage,
  SupportStatus,
  SupportTicket,
  SupportType,
} from './support-contract';
import {
  createSupportSchema,
  replySupportSchema,
  supportIntentSchema,
  supportQuerySchema,
  supportId,
  supportStateSchema,
  hasSupportCredentials,
} from './support-input';

function failure(code = 'support_invalid_input'): AuthResult<never> {
  return { ok: false, error: { kind: 'validation', upstreamCode: code } };
}

function mapCategoryToType(raw: unknown): SupportType {
  if (raw === 'billing') return 'billing';
  if (raw === 'account') return 'account';
  if (raw === 'technical') return 'generation';
  return 'other';
}

function mapTypeToCategory(type: SupportType): 'billing' | 'technical' | 'account' | 'other' {
  if (type === 'generation') return 'technical';
  return type;
}

function mapApiStatus(raw: unknown): SupportStatus {
  if (raw === 'pending_customer') return 'in_progress';
  if (raw === 'resolved') return 'resolved';
  if (raw === 'closed') return 'closed';
  return 'open';
}

function mapUiStatus(
  nextStatus: SupportStatus,
): 'open' | 'pending_customer' | 'resolved' | 'closed' {
  return nextStatus === 'in_progress' ? 'pending_customer' : nextStatus;
}

function readTicketReference(
  raw: Record<string, unknown>,
): { type: 'task' | 'request'; id: string } | null {
  const refType =
    raw.reference_type === 'task' || raw.reference_type === 'request' ? raw.reference_type : null;
  const refId = typeof raw.reference_id === 'string' && raw.reference_id ? raw.reference_id : null;
  return refType && refId ? { type: refType, id: refId } : null;
}

function mapTicket(raw: unknown): SupportTicket | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.user_id !== 'string') return null;
  const title = asText(raw.subject).slice(0, 80);
  return {
    id: raw.id,
    user_id: raw.user_id,
    type: mapCategoryToType(raw.category),
    title: title || 'Support Ticket',
    reference: readTicketReference(raw),
    status: mapApiStatus(raw.status),
    version: typeof raw.version === 'number' && raw.version >= 1 ? raw.version : 1,
    created_at: typeof raw.created_at === 'string' ? raw.created_at : new Date().toISOString(),
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : new Date().toISOString(),
  };
}

function mapAttachment(raw: unknown): SupportAttachment | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null;
  return {
    id: raw.id,
    mime_type: 'image/png',
    size_bytes: typeof raw.byte_size === 'number' && raw.byte_size > 0 ? raw.byte_size : 1,
    content_url: `/api/console/support/attachments/${raw.id}/content`,
  };
}

function mapMessage(raw: unknown): SupportMessage | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null;
  const attachments = Array.isArray(raw.attachments)
    ? raw.attachments.map(mapAttachment).filter((a): a is SupportAttachment => a !== null)
    : [];
  return {
    id: raw.id,
    author_id: asText(raw.author_user_id),
    author_role: raw.author_role === 'staff' ? 'admin' : 'user',
    content: asText(raw.body),
    created_at: typeof raw.created_at === 'string' ? raw.created_at : new Date().toISOString(),
    attachments,
  };
}

export function createSupportService(request: ConsoleRequest, mode: SupportMode = 'user') {
  return {
    bootstrap: () => bootstrap(request),
    list: (input: unknown) => list(request, input),
    read: (id: unknown, page = 1) => read(request, { id, page }),
    create: (value: unknown) => create(request, mode, value),
    reply: (id: unknown, value: unknown) => reply(request, id, value),
    status: (id: unknown, value: unknown) => updateStatus(request, { mode, target: id, value }),
    removeUpload: (id: unknown) => removeUpload(request, id),
  };
}

async function bootstrap(request: ConsoleRequest): Promise<AuthResult<SupportBootstrap>> {
  const res = await request({ path: '/api/v1/support/capabilities' });
  if (!res.ok) return res;
  const data = isRecord(res.data) ? res.data : {};
  if (data.enabled === false) {
    return { ok: true, data: { capabilities: { enabled: false }, canManage: false } };
  }
  return {
    ok: true,
    data: {
      capabilities: {
        enabled: true,
        types: ['generation', 'billing', 'account', 'other'],
        statuses: ['open', 'in_progress', 'resolved', 'closed'],
        max_title_characters: 80,
        min_description_characters: 20,
        max_content_characters: 2000,
        max_attachments: 3,
        max_attachment_bytes: Number(data.max_attachment_bytes ?? 5_242_880),
        attachment_mime_types: ['image/png', 'image/jpeg', 'image/webp'],
        upload_ttl_seconds: 3600,
      },
      canManage: false,
    },
  };
}

async function list(
  request: ConsoleRequest,
  input: unknown,
): Promise<AuthResult<SupportPage<SupportTicket>>> {
  const query = supportQuerySchema.safeParse(input);
  if (!query.success) return failure();
  const offset = (query.data.page - 1) * query.data.size;
  const params: Record<string, string> = {
    limit: String(query.data.size),
    offset: String(offset),
    ...(query.data.status ? { status: mapUiStatus(query.data.status) } : {}),
    ...(query.data.type ? { category: mapTypeToCategory(query.data.type) } : {}),
  };
  const res = await request({ path: '/api/v1/support/tickets', query: params });
  if (!res.ok) return res;
  const rawItems = isRecord(res.data) && Array.isArray(res.data.items) ? res.data.items : [];
  const items = rawItems.map(mapTicket).filter((t): t is SupportTicket => t !== null);
  const total =
    isRecord(res.data) && typeof res.data.total === 'number' ? res.data.total : items.length;
  return {
    ok: true,
    data: { items, total, page: query.data.page, size: query.data.size },
  };
}

async function read(
  request: ConsoleRequest,
  input: { id: unknown; page: number },
): Promise<AuthResult<SupportConversation>> {
  const id = supportId.safeParse(input.id);
  const { page } = input;
  if (!id.success || !Number.isSafeInteger(page) || page < 1 || page > 10000) return failure();
  const [ticketRes, messagesRes] = await Promise.all([
    request({ path: `/api/v1/support/tickets/${id.data}` }),
    request({
      path: `/api/v1/support/tickets/${id.data}/messages`,
      query: { limit: '20', offset: String((page - 1) * 20) },
    }),
  ]);
  if (!ticketRes.ok) return ticketRes;
  if (!messagesRes.ok) return messagesRes;
  const ticket = mapTicket(ticketRes.data);
  if (!ticket) return { ok: false, error: { kind: 'invalid-response' } };
  const rawMsgs =
    isRecord(messagesRes.data) && Array.isArray(messagesRes.data.items)
      ? messagesRes.data.items
      : [];
  const items = rawMsgs.map(mapMessage).filter((m): m is SupportMessage => m !== null);
  const total =
    isRecord(messagesRes.data) && typeof messagesRes.data.total === 'number'
      ? messagesRes.data.total
      : items.length;
  return {
    ok: true,
    data: {
      ticket,
      messages: { items, total, page, size: 20, events: [] },
    },
  };
}

async function create(
  request: ConsoleRequest,
  mode: SupportMode,
  value: unknown,
): Promise<AuthResult<{ ticket: SupportTicket; message_id: string; reused: boolean }>> {
  const intent = supportIntentSchema.safeParse(value);
  if (mode !== 'user' || !intent.success) return failure();
  const input = createSupportSchema.safeParse(intent.data.input);
  if (!input.success) return failure();
  if (hasSupportCredentials(input.data)) return failure('support_sensitive_content');
  const ctx = await readConsoleAccountContext(request).catch(() => null);
  const res = await request({
    path: '/api/v1/support/tickets',
    method: 'POST',
    idempotencyKey: intent.data.key,
    body: {
      category: mapTypeToCategory(input.data.type),
      subject: input.data.title,
      body: input.data.description,
      ...(ctx?.ok
        ? {
            org_id: ctx.data.personalOrg.org_id,
            billing_account_id: ctx.data.personalBillingAccountId,
          }
        : {}),
      ...(input.data.reference
        ? {
            reference_type: input.data.reference.type,
            reference_id: input.data.reference.id,
          }
        : {}),
      attachment_ids: input.data.attachment_ids,
    },
  });
  if (!res.ok) return res;
  const ticket = mapTicket(isRecord(res.data) ? res.data.ticket : null);
  if (!ticket) return { ok: false, error: { kind: 'invalid-response' } };
  return {
    ok: true as const,
    data: {
      ticket,
      message_id:
        isRecord(res.data) && typeof res.data.message_id === 'string'
          ? res.data.message_id
          : ticket.id,
      reused: isRecord(res.data) && res.data.reused === true,
    },
  };
}

async function reply(
  request: ConsoleRequest,
  target: unknown,
  value: unknown,
): Promise<AuthResult<{ ticket: SupportTicket; message_id: string; reused: boolean }>> {
  const intent = supportIntentSchema.safeParse(value);
  const id = supportId.safeParse(target);
  if (!id.success || !intent.success) return failure();
  const input = replySupportSchema.safeParse(intent.data.input);
  if (!input.success) return failure();
  if (hasSupportCredentials(input.data)) return failure('support_sensitive_content');
  const res = await request({
    path: `/api/v1/support/tickets/${id.data}/messages`,
    method: 'POST',
    idempotencyKey: intent.data.key,
    body: {
      body: input.data.content,
      attachment_ids: input.data.attachment_ids,
    },
  });
  if (!res.ok) return res;
  const ticket = mapTicket(isRecord(res.data) ? res.data.ticket : null);
  if (!ticket) return { ok: false, error: { kind: 'invalid-response' } };
  return {
    ok: true as const,
    data: {
      ticket,
      message_id:
        isRecord(res.data) && typeof res.data.message_id === 'string'
          ? res.data.message_id
          : ticket.id,
      reused: isRecord(res.data) && res.data.reused === true,
    },
  };
}

async function updateStatus(
  request: ConsoleRequest,
  { mode, target, value }: { mode: SupportMode; target: unknown; value: unknown },
): Promise<AuthResult<SupportTicket>> {
  const input = supportStateSchema.safeParse(value);
  const id = supportId.safeParse(target);
  if (
    !id.success ||
    !input.success ||
    (mode === 'user' && !['open', 'closed'].includes(input.data.status))
  ) {
    return failure();
  }
  const res = await request({
    path: `/api/v1/support/tickets/${id.data}/status`,
    method: 'PATCH',
    body: { status: mapUiStatus(input.data.status), version: input.data.version },
  });
  if (!res.ok) return res;
  const ticket = mapTicket(res.data);
  return ticket ? { ok: true, data: ticket } : { ok: false, error: { kind: 'invalid-response' } };
}

async function removeUpload(
  request: ConsoleRequest,
  target: unknown,
): Promise<AuthResult<{ deleted: true }>> {
  const id = supportId.safeParse(target);
  if (!id.success) return failure();
  const res = await request({
    path: `/api/v1/support/attachments/${id.data}`,
    method: 'DELETE',
  });
  return res.ok ? { ok: true, data: { deleted: true } } : res;
}
