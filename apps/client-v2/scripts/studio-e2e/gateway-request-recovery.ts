import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

interface GatewayRequestRecord {
  request_id: string;
  request_path: string;
  status: string;
  billing_state: string;
  charge_quota: null;
  retry_allowed: false;
  result_available: boolean;
  response: {
    status: number;
    content_type: string;
    body: string;
    complete: boolean;
    encoding?: 'base64';
  } | null;
  task_status_url?: string;
}
const records = new Map<string, GatewayRequestRecord>();

export function startGatewayRequest(
  request: IncomingMessage,
  response: ServerResponse,
  { owner, path }: { owner: string; path: string },
) {
  const header = request.headers['idempotency-key'];
  const intent = typeof header === 'string' ? header : randomUUID();
  const key = `${owner}:${intent}`;
  const record: GatewayRequestRecord = records.get(key) ?? {
    request_id: `request_${randomUUID()}`,
    request_path: path,
    status: 'running',
    billing_state: 'unknown',
    charge_quota: null,
    retry_allowed: false,
    result_available: false,
    response: null,
  };
  records.set(key, record);
  response.setHeader('X-OneAster-Intent-ID', intent);
  response.setHeader('X-OneAster-Request-ID', record.request_id);
  response.setHeader('Location', `/pg/requests/${record.request_id}`);
  return record;
}

export function saveGatewayResponse(
  record: GatewayRequestRecord,
  {
    type,
    body,
    complete,
    taskId,
    encoding,
  }: { type: string; body: string; complete: boolean; taskId?: string; encoding?: 'base64' },
) {
  record.status = complete ? 'completed' : 'interrupted';
  record.result_available = body.length > 0;
  record.response = {
    status: 200,
    content_type: type,
    body,
    complete,
    ...(encoding ? { encoding } : {}),
  };
  if (taskId) record.task_status_url = `/pg/videos/${taskId}`;
}

export function dispatchGatewayRecovery(
  request: IncomingMessage,
  response: ServerResponse,
  owner: string,
) {
  const url = new URL(request.url ?? '/', 'https://localhost');
  if (!url.pathname.startsWith('/pg/requests/') || request.method !== 'GET') return false;
  const record =
    url.pathname === '/pg/requests/by-intent'
      ? records.get(`${owner}:${url.searchParams.get('intent_id')}`)
      : [...records.entries()].find(
          ([key, value]) =>
            key.startsWith(`${owner}:`) &&
            value.request_id === url.pathname.slice('/pg/requests/'.length),
        )?.[1];
  response
    .writeHead(record ? 200 : 404, {
      'Content-Type': 'application/json',
      'Cache-Control': 'private, no-store',
    })
    .end(JSON.stringify(record ?? { error: { code: 'not_found' } }));
  return true;
}
