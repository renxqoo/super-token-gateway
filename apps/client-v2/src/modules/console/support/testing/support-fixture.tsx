import { useState, type ReactNode } from 'react';
import type { AuthResult } from '../../../auth';
import { AccountQueryProvider, type AccountQueryIdentity } from '../../../../lib/query';
import type { SupportBootstrapInitial, SupportDetailInitial, SupportListInitial } from '../query';
import { vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import type {
  SupportActions,
  SupportBootstrap,
  SupportConversation,
  SupportTicket,
  SupportMode,
  SupportQuery,
  SupportPage,
} from '../support-contract';

export const ticketId = '00000000-0000-4000-8000-000000000001';
export const attachmentId = '00000000-0000-4000-8000-000000000002';
export const messageId = '00000000-0000-4000-8000-000000000003';
export const key = '00000000-0000-4000-8000-000000000004';
export const owner = { id: '6', issuer: '00000000-0000-4000-8000-000000000006' };
export const capabilities = {
  enabled: true as const,
  types: ['generation', 'billing', 'account', 'other'] as const,
  statuses: ['open', 'in_progress', 'resolved', 'closed'] as const,
  max_title_characters: 80,
  min_description_characters: 20,
  max_content_characters: 2000,
  max_attachments: 3,
  max_attachment_bytes: 5242880,
  attachment_mime_types: ['image/png', 'image/jpeg', 'image/webp'],
  upload_ttl_seconds: 86400,
};
export const bootstrap: SupportBootstrap = {
  capabilities: {
    ...capabilities,
    types: [...capabilities.types],
    statuses: [...capabilities.statuses],
  },
  canManage: false,
};
export const ticket: SupportTicket = {
  id: ticketId,
  user_id: '6',
  type: 'other',
  title: 'A support question',
  reference: null,
  status: 'open',
  version: 4,
  created_at: '2026-11-05T08:00:00.000Z',
  updated_at: '2026-11-05T08:00:00.000Z',
};
export const attachment = {
  id: attachmentId,
  mime_type: 'image/png' as const,
  size_bytes: 8,
  content_url: `/oneaster/v1/support/attachments/${attachmentId}/content`,
};
export const upload = { ...attachment, expires_at: '2026-11-06T08:00:00.000Z' };
export const mutation = { ticket, message_id: messageId, reused: false };
export const conversation: SupportConversation = {
  ticket,
  messages: {
    items: [
      {
        id: messageId,
        author_id: '6',
        author_role: 'user',
        content: 'Please check this support issue.',
        attachments: [],
        created_at: ticket.created_at,
      },
    ],
    total: 1,
    page: 1,
    size: 20,
    events: [],
  },
};
export function actions(): SupportActions {
  return {
    create: vi.fn().mockResolvedValue({ ok: true, data: mutation }),
    reply: vi.fn().mockResolvedValue({ ok: true, data: mutation }),
    status: vi.fn().mockResolvedValue({ ok: true, data: ticket }),
    removeUpload: vi.fn().mockResolvedValue({ ok: true, data: { deleted: true } }),
  };
}
export function reads() {
  const ports = {
    list: vi
      .fn()
      .mockResolvedValue({ ok: true, data: { items: [ticket], total: 1, page: 1, size: 20 } }),
    read: vi.fn().mockResolvedValue({ ok: true, data: conversation }),
    references: vi
      .fn()
      .mockResolvedValue({ ok: true, data: { items: [], total: 0, page: 1, size: 20 } }),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      const url = new URL(path, 'https://oneaster.test');
      let result;
      if (url.pathname.endsWith('/references'))
        result = await ports.references(Object.fromEntries(url.searchParams));
      else if (url.pathname.endsWith('/tickets'))
        result = await ports.list(Object.fromEntries(url.searchParams));
      else
        result = await ports.read(
          url.pathname.split('/').at(-1),
          Number(url.searchParams.get('page')),
        );
      return Response.json(result);
    }),
  );
  return ports;
}
export function bootstrapInitial(result: AuthResult<SupportBootstrap>): SupportBootstrapInitial {
  return { owner, result, dataUpdatedAt: Date.now() };
}
export function detailInitial(
  result: AuthResult<SupportConversation>,
  mode: SupportMode = 'user',
  input: { id?: string; page?: number } = {},
): SupportDetailInitial {
  return {
    owner,
    result,
    mode,
    id: input.id ?? ticketId,
    page: input.page ?? 1,
    dataUpdatedAt: Date.now(),
  };
}
export function listInitial(
  result: AuthResult<SupportPage<SupportTicket>>,
  mode: SupportMode = 'user',
  query: SupportQuery = { page: 1, size: 20 },
): SupportListInitial {
  return { owner, result, mode, query, dataUpdatedAt: Date.now() };
}
export function identitySource() {
  let identity: AccountQueryIdentity = { status: 'authenticated', owner, revision: 0 };
  const listeners = new Set<() => void>();
  return {
    getIdentity: () => identity,
    subscribe: (notify: () => void) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    change(next: AccountQueryIdentity) {
      identity = next;
      listeners.forEach((notify) => notify());
    },
  };
}
export function Scope({ children }: { children: ReactNode }) {
  const [source] = useState(identitySource);
  return (
    <ConsoleTestProvider>
      <AccountQueryProvider source={source}>{children}</AccountQueryProvider>
    </ConsoleTestProvider>
  );
}
