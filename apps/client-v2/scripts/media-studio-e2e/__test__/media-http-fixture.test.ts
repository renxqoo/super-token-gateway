import { createServer } from 'node:http';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createAuthTestAccount, createAuthTestState } from '../../auth-e2e/create-auth-test-state';
import { dispatchGatewayUpstream } from '../../auth-e2e/dispatch-gateway-upstream';
import { mediaHttpRequest } from './media-http-request';
import { mediaPng } from '../media-studio-fixtures';

const owner = createAuthTestAccount('owner', '100');
const other = createAuthTestAccount('other', '101');
const state = createAuthTestState();
state.accounts.set(owner.username, owner);
state.accounts.set(other.username, other);
let origin = '';
const server = createServer((incoming, response) => {
  void dispatchGatewayUpstream(incoming, response, state);
});
beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing TCP fixture port');
  origin = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
});
function request(path: string, body?: unknown, token = owner.token) {
  return mediaHttpRequest(`${origin}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(body ? { 'Idempotency-Key': crypto.randomUUID() } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
it('native images return PNG data without a facade or durable task envelope', async () => {
  const response = await request('/pg/images/generations', {
    model: 'nano-banana-pro',
    prompt: 'A local fixture',
    n: 1,
    response_format: 'b64_json',
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('X-OneAster-Intent-ID')).toMatch(/^[\da-f-]{36}$/);
  const requestId = response.headers.get('X-OneAster-Request-ID');
  expect(requestId).toMatch(/^request_/);
  const recovered = await request(`/pg/requests/${requestId}`);
  expect(await recovered.json()).toMatchObject({
    request_id: requestId,
    status: 'completed',
    billing_state: 'unknown',
    charge_quota: null,
    response: { complete: true, body: expect.stringContaining('b64_json') },
  });
  expect((await request(`/pg/requests/${requestId}`, undefined, other.token)).status).toBe(404);
  expect(await response.json()).toMatchObject({
    created: expect.any(Number),
    data: [{ b64_json: mediaPng.toString('base64') }],
  });
  expect((await request('/core/v1/tasks?kind=image')).status).toBe(404);
});
it('public video IDs allow polling and binary content only for their owner', async () => {
  const response = await request('/pg/videos', {
    model: 'runway',
    prompt: 'Local video',
    seconds: '5',
  });
  const payload: unknown = await response.json();
  if (
    !payload ||
    typeof payload !== 'object' ||
    !('id' in payload) ||
    typeof payload.id !== 'string'
  )
    throw new Error('Missing public video ID');
  const path = `/pg/videos/${payload.id}`;
  expect(await (await request(path)).json()).toMatchObject({
    status: 'in_progress',
    model: 'runway',
  });
  expect(await (await request(path)).json()).toMatchObject({ status: 'completed' });
  const content = await request(`${path}/content`);
  expect(content.headers.get('content-type')).toBe('video/mp4');
  expect((await content.arrayBuffer()).byteLength).toBeGreaterThan(0);
  expect((await request(path, undefined, other.token)).status).toBe(404);
  expect((await request(`${path}/content`, undefined, other.token)).status).toBe(404);
});
it('audio has no wallet endpoint and anonymous execution is rejected', async () => {
  expect((await request('/pg/audio/transcriptions', { model: 'asr' })).status).toBe(404);
  expect((await request('/pg/images/generations', { prompt: 'anonymous' }, 'invalid')).status).toBe(
    401,
  );
});
