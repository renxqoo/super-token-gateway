import { randomUUID } from 'node:crypto';
import type {
  SupportTicket,
  SupportMessage,
  SupportEvent,
  SupportAttachment,
  SupportMutation,
} from '../../src/modules/console/support';
import type { AuthTestAccount } from '../auth-e2e/auth-test-types';

export interface SupportTestTicket {
  owner: string;
  ticket: SupportTicket;
  messages: SupportMessage[];
  events: SupportEvent[];
}
export interface SupportTestScreenshot {
  owner: string;
  bytes: Buffer;
  ticketId?: string;
}
export const tickets = new Map<string, SupportTestTicket>();
export const screenshots = new Map<string, SupportTestScreenshot>();
export const replays = new Map<string, { body: string; result: SupportMutation }>();
export function screenshotMetadata(id: string, bytes: number): SupportAttachment {
  return {
    id,
    mime_type: 'image/png',
    size_bytes: bytes,
    content_url: `/oneaster/v1/support/attachments/${id}/content`,
  };
}
export function recordEvent(
  data: SupportTestTicket,
  actor: { account: AuthTestAccount; admin: boolean },
  previous: SupportTicket['status'] | null,
) {
  data.events.unshift({
    actor_id: actor.account.id,
    actor_role: actor.admin ? 'admin' : 'user',
    previous_status: previous,
    new_status: data.ticket.status,
    version: data.ticket.version,
    created_at: data.ticket.updated_at,
  });
}
export function createTestTicket(
  actor: { owner: string; account: AuthTestAccount },
  input: { type: SupportTicket['type']; title: string; reference?: SupportTicket['reference'] },
) {
  const now = new Date().toISOString();
  const data: SupportTestTicket = {
    owner: actor.owner,
    ticket: {
      id: randomUUID(),
      user_id: actor.account.id,
      type: input.type,
      title: input.title,
      reference: input.reference ?? null,
      status: 'open',
      version: 1,
      created_at: now,
      updated_at: now,
    },
    messages: [],
    events: [],
  };
  tickets.set(data.ticket.id, data);
  return data;
}
export function changeTestStatus(
  data: SupportTestTicket,
  actor: { account: AuthTestAccount; admin: boolean },
  status: SupportTicket['status'],
) {
  const previous = data.ticket.status;
  data.ticket = {
    ...data.ticket,
    status,
    version: data.ticket.version + 1,
    updated_at: new Date().toISOString(),
  };
  recordEvent(data, actor, previous);
}
export function addTestMessage(
  data: SupportTestTicket,
  actor: { owner: string; account: AuthTestAccount; admin: boolean },
  input: { content: string; attachment_ids: string[] },
) {
  const previous = data.events[0]?.new_status ?? null;
  if (data.messages.length > 0) {
    let { status } = data.ticket;
    if (actor.admin) status = 'in_progress';
    else if (status === 'resolved') status = 'open';
    data.ticket = {
      ...data.ticket,
      status,
      version: data.ticket.version + 1,
      updated_at: new Date().toISOString(),
    };
  }
  const attachments = input.attachment_ids.map((id) => {
    const file = screenshots.get(id);
    if (!file) throw new Error('Missing isolated screenshot');
    file.ticketId = data.ticket.id;
    return screenshotMetadata(id, file.bytes.length);
  });
  const message_id = randomUUID();
  data.messages.push({
    id: message_id,
    author_id: actor.account.id,
    author_role: actor.admin ? 'admin' : 'user',
    content: input.content,
    created_at: new Date().toISOString(),
    attachments,
  });
  recordEvent(data, actor, previous);
  return { ticket: data.ticket, message_id, reused: false };
}
