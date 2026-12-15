import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { readAuthTestJson } from '../auth-e2e/read-auth-test-json';
import type { AuthTestAccount } from '../auth-e2e/auth-test-types';
import {
  tickets,
  screenshots,
  replays,
  screenshotMetadata,
  createTestTicket,
  changeTestStatus,
  addTestMessage,
  type SupportTestTicket,
} from './support-test-store';

interface Context {
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
  owner: string;
  account: AuthTestAccount;
  admin: boolean;
}
interface TicketRoute {
  data?: SupportTestTicket;
  id?: string;
  action?: string;
}
const stateSchema = z.object({
  status: z.enum(['open', 'in_progress', 'resolved', 'closed']),
  version: z.number().int(),
});
const createSchema = z.object({
  type: z.enum(['generation', 'billing', 'account', 'other']),
  title: z.string(),
  description: z.string(),
  reference: z.object({ type: z.enum(['task', 'request']), id: z.string() }).optional(),
  attachment_ids: z.array(z.string()),
});
const replySchema = z.object({ content: z.string(), attachment_ids: z.array(z.string()) });
function reply(response: ServerResponse, data: unknown, status = 200) {
  response
    .writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    .end(JSON.stringify({ data }));
  return true;
}
function fail(response: ServerResponse, status: number, code: string) {
  response
    .writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    .end(JSON.stringify({ error: { code, message: 'Isolated support test failure' } }));
  return true;
}
export async function dispatchGatewaySupport(
  request: IncomingMessage,
  response: ServerResponse,
  account: AuthTestAccount,
) {
  const url = new URL(request.url ?? '/', 'https://localhost');
  if (url.pathname === '/api/task/self' || url.pathname === '/api/log/self')
    return references(response, { url, account });
  if (!/^\/oneaster\/v1\/(?:admin\/)?support\//.test(url.pathname)) return false;
  const admin = url.pathname.startsWith('/oneaster/v1/admin/');
  if (admin && (account.role ?? 1) < 10) return fail(response, 403, 'permission_denied');
  if (request.method !== 'GET' && !request.headers.origin)
    return fail(response, 403, 'origin_denied');
  const context = {
    request,
    response,
    account,
    url,
    admin,
    owner: `${account.id}:${account.username}`,
  };
  if (url.pathname.endsWith('/capabilities')) return capabilities(response);
  if (url.pathname.includes('/attachments')) return attachments(context);
  return ticketResource(context);
}
function references(response: ServerResponse, { url, account }: Pick<Context, 'url' | 'account'>) {
  const type = url.pathname.includes('/task/') ? 'task' : 'request';
  const field = `${type}_id`,
    value = `${type}-${account.id}`;
  const page = Number(url.searchParams.get('p') ?? 1);
  const items =
    (!url.searchParams.get(field) || url.searchParams.get(field) === value) && page === 1
      ? [{ id: 987, [field]: value }]
      : [];
  response
    .writeHead(200, { 'Content-Type': 'application/json' })
    .end(
      JSON.stringify({ success: true, data: { items, total: items.length, page, page_size: 20 } }),
    );
  return true;
}
function capabilities(response: ServerResponse) {
  return reply(response, {
    enabled: true,
    types: ['generation', 'billing', 'account', 'other'],
    statuses: ['open', 'in_progress', 'resolved', 'closed'],
    max_title_characters: 80,
    min_description_characters: 20,
    max_content_characters: 2000,
    max_attachments: 3,
    max_attachment_bytes: 5242880,
    attachment_mime_types: ['image/png', 'image/jpeg', 'image/webp'],
    upload_ttl_seconds: 86400,
  });
}
async function ticketResource(context: Context) {
  const match =
    /^\/oneaster\/v1\/(?:admin\/)?support\/tickets(?:\/([0-9a-f-]+)(?:\/(messages|status))?)?$/.exec(
      context.url.pathname,
    );
  if (!match) return fail(context.response, 404, 'support_not_found');
  const [, id, action] = match;
  const data = id ? tickets.get(id) : undefined;
  if (id && (!data || (!context.admin && data.owner !== context.owner)))
    return fail(context.response, 404, 'support_not_found');
  const route = { id, action, data };
  if (context.request.method === 'GET') return readTickets(context, route);
  const body = await readAuthTestJson(context.request);
  if (context.request.method === 'PATCH' && action === 'status' && data)
    return updateStatus(context, data, body);
  if (context.request.method === 'POST') return writeTicket(context, route, body);
  return fail(context.response, 400, 'support_invalid_input');
}
function readTickets(context: Context, route: TicketRoute) {
  const page = Number(context.url.searchParams.get('page') ?? 1),
    size = Number(context.url.searchParams.get('size') ?? 20);
  if (!route.id) {
    const rows = [...tickets.values()].filter((data) => matchesTicket(context, data)).toReversed();
    return reply(context.response, {
      items: rows.slice((page - 1) * size, page * size).map((data) => data.ticket),
      total: rows.length,
      page,
      size,
    });
  }
  if (!route.data) return fail(context.response, 404, 'support_not_found');
  if (!route.action) return reply(context.response, route.data.ticket);
  return reply(context.response, {
    items: route.data.messages.slice((page - 1) * size, page * size),
    total: route.data.messages.length,
    page,
    size,
    events: route.data.events.slice(0, 100),
  });
}
function matchesTicket(
  { admin, owner, url }: Context,
  { owner: ticketOwner, ticket }: SupportTestTicket,
) {
  if (!admin && ticketOwner !== owner) return false;
  return (['status', 'type', 'user_id'] as const).every(
    (field) => !url.searchParams.get(field) || url.searchParams.get(field) === ticket[field],
  );
}
function updateStatus(context: Context, data: SupportTestTicket, body: unknown) {
  const parsed = stateSchema.safeParse(body);
  if (!parsed.success) return fail(context.response, 400, 'support_invalid_input');
  if (parsed.data.version !== data.ticket.version)
    return fail(context.response, 409, 'support_version_conflict');
  if (!context.admin && !['open', 'closed'].includes(parsed.data.status))
    return fail(context.response, 403, 'permission_denied');
  changeTestStatus(data, context, parsed.data.status);
  return reply(context.response, data.ticket);
}
function writeTicket(context: Context, route: TicketRoute, body: unknown) {
  const key = context.request.headers['idempotency-key'];
  if (typeof key !== 'string' || !key) return fail(context.response, 400, 'support_invalid_input');
  const replayKey = `${context.owner}:${context.admin}:${route.id ?? 'create'}:${key}`;
  const replay = replays.get(replayKey);
  if (replay)
    return replay.body === JSON.stringify(body)
      ? reply(context.response, { ...replay.result, reused: true })
      : fail(context.response, 409, 'support_idempotency_conflict');
  if (route.data?.ticket.status === 'closed')
    return fail(context.response, 409, 'support_ticket_closed');
  const parsed = route.id ? replySchema.safeParse(body) : createSchema.safeParse(body);
  if (!parsed.success) return fail(context.response, 400, 'support_invalid_input');
  if (!canBind(context.owner, parsed.data.attachment_ids))
    return fail(context.response, 400, 'support_attachment_unavailable');
  if ('description' in parsed.data) return createTicket(context, parsed.data, replayKey);
  if (!route.data) return fail(context.response, 404, 'support_not_found');
  const result = addTestMessage(route.data, context, parsed.data);
  replays.set(replayKey, { body: JSON.stringify(body), result: structuredClone(result) });
  return reply(context.response, result, 201);
}
function createTicket(context: Context, input: z.infer<typeof createSchema>, replayKey: string) {
  if (context.admin) return fail(context.response, 405, 'method_not_allowed');
  if (
    input.type === 'generation' &&
    (!input.reference || input.reference.id !== `${input.reference.type}-${context.account.id}`)
  )
    return fail(context.response, 404, 'support_reference_not_found');
  const data = createTestTicket(context, input);
  const result = addTestMessage(data, context, {
    content: input.description,
    attachment_ids: input.attachment_ids,
  });
  replays.set(replayKey, { body: JSON.stringify(input), result: structuredClone(result) });
  return reply(context.response, result, 201);
}
function canBind(owner: string, ids: string[]) {
  return ids.every((id) => {
    const file = screenshots.get(id);
    return file?.owner === owner && !file.ticketId;
  });
}
async function attachments(context: Context) {
  const [, , , , , id] = context.url.pathname.split('/');
  if (context.request.method === 'POST' && !id) return upload(context);
  const file = id ? screenshots.get(id) : undefined;
  if (!file || !canReadScreenshot(context, file))
    return fail(context.response, 404, 'support_not_found');
  if (context.request.method === 'DELETE') {
    if (file.ticketId || file.owner !== context.owner)
      return fail(context.response, 404, 'support_not_found');
    screenshots.delete(id);
    return reply(context.response, { deleted: true });
  }
  context.response
    .writeHead(200, {
      'Content-Type': 'image/png',
      'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="${id}.png"`,
    })
    .end(file.bytes);
  return true;
}
function canReadScreenshot(context: Context, file: { owner: string; ticketId?: string }) {
  if (!file.ticketId) return file.owner === context.owner;
  return tickets.get(file.ticketId)?.owner === context.owner || (context.account.role ?? 1) >= 10;
}
async function upload(context: Context) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const value of context.request) {
    const bytes = Buffer.from(value);
    size += bytes.length;
    if (size > 5242880) return fail(context.response, 413, 'support_invalid_image');
    chunks.push(bytes);
  }
  const id = randomUUID(),
    bytes = Buffer.concat(chunks);
  screenshots.set(id, { owner: context.owner, bytes });
  return reply(
    context.response,
    {
      ...screenshotMetadata(id, bytes.length),
      expires_at: new Date(Date.now() + 86400000).toISOString(),
    },
    201,
  );
}
