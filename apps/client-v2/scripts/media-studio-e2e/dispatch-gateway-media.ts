import type { IncomingMessage, ServerResponse } from 'node:http';
import { readAuthTestJson } from '../auth-e2e/read-auth-test-json';
import { respondGatewayTest } from '../auth-e2e/respond-auth-test';
import { startGatewayRequest, saveGatewayResponse } from '../studio-e2e/gateway-request-recovery';
import { dispatchPlaygroundReferences } from './gateway-reference-fixture';
import { mediaPng } from './media-studio-fixtures';

const videos = new Map<string, { owner: string; model: string; reads: number; created: number }>();
function native(response: ServerResponse, data: unknown) {
  response
    .writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    .end(JSON.stringify(data));
}
export async function dispatchGatewayMedia(
  request: IncomingMessage,
  response: ServerResponse,
  account: { id: string },
) {
  if (await dispatchPlaygroundReferences(request, response, account.id)) return true;
  const path = new URL(request.url ?? '/', 'https://localhost').pathname;
  if (path === '/oneaster/v1/media/capabilities') {
    capabilities(response);
  } else if (
    ['/pg/images/generations', '/pg/images/edits'].includes(path) &&
    request.method === 'POST'
  ) {
    const body = await readGatewayMediaInput(request);
    if (!body || typeof body.prompt !== 'string') respondGatewayTest(response, null, 400);
    else {
      const output = {
        created: Math.floor(Date.now() / 1000),
        data: [{ b64_json: mediaPng.toString('base64') }],
      };
      generatedMedia(response, output, { request, owner: account.id, path });
    }
  } else if (path === '/pg/videos' && request.method === 'POST') {
    const body = await readGatewayMediaInput(request);
    if (!body || typeof body.model !== 'string') respondGatewayTest(response, null, 400);
    else {
      const id = `video_fixture-${videos.size + 1}`;
      videos.set(id, {
        owner: account.id,
        model: body.model,
        reads: 0,
        created: Math.floor(Date.now() / 1000),
      });
      const output = { id, status: 'queued' };
      generatedMedia(response, output, { request, owner: account.id, path, taskId: id });
    }
  } else if (path.startsWith('/pg/videos/')) readVideo(response, path, account.id);
  else return false;
  return true;
}
function readVideo(response: ServerResponse, path: string, owner: string) {
  const [, , , id] = path.split('/');
  const video = videos.get(id);
  if (!video || video.owner !== owner) {
    respondGatewayTest(response, null, 404);
    return;
  }
  if (path.endsWith('/content')) {
    response
      .writeHead(200, { 'Content-Type': 'video/mp4' })
      .end(Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex'));
    return;
  }
  video.reads += 1;
  native(response, {
    id,
    model: video.model,
    created_at: video.created,
    status: video.reads > 1 ? 'completed' : 'in_progress',
    ...(video.reads > 1 ? { completed_at: video.created + 1 } : {}),
  });
}

function capabilities(response: ServerResponse) {
  respondGatewayTest(response, {
    enabled: true,
    types: ['image/png', 'video/mp4'],
    max_bytes: { 'image/png': 8388608, 'video/mp4': 33554432 },
    expires_in_seconds: 86400,
  });
}

async function readGatewayMediaInput(request: IncomingMessage) {
  const contentType = request.headers['content-type'] ?? '';
  if (!contentType.startsWith('multipart/form-data;')) return readAuthTestJson(request);
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const form = await new Response(Buffer.concat(chunks), {
    headers: { 'Content-Type': contentType },
  }).formData();
  return Object.fromEntries([...form.entries()].filter((entry) => typeof entry[1] === 'string'));
}

function generatedMedia(
  response: ServerResponse,
  output: object,
  {
    request,
    owner,
    path,
    taskId,
  }: { request: IncomingMessage; owner: string; path: string; taskId?: string },
) {
  const record = startGatewayRequest(request, response, { owner, path });
  saveGatewayResponse(record, {
    body: JSON.stringify(output),
    type: 'application/json',
    complete: true,
    taskId,
  });
  native(response, output);
}
