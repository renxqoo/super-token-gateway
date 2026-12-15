import type { IncomingMessage, ServerResponse } from 'node:http';
import { respondGatewayTest } from '../auth-e2e/respond-auth-test';
import { readAuthTestJson } from '../auth-e2e/read-auth-test-json';
import { saveGatewayResponse, startGatewayRequest } from '../studio-e2e/gateway-request-recovery';
import { dispatchAudioRecognition } from './gateway-audio-fixture';
import { mediaMp3 } from './minimax-media-fixtures';

let uploadSequence = 0;

export async function dispatchPlaygroundReferences(
  request: IncomingMessage,
  response: ServerResponse,
  owner: string,
) {
  const url = new URL(request.url ?? '/', 'https://localhost');
  if (await dispatchAudioRecognition(request, response, owner)) return true;
  if (url.pathname === '/pg/capabilities') {
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({
        model: url.searchParams.get('model'),
        supports_last_frame: true,
        audio_operations: [],
      }),
    );
    return true;
  }
  if (url.pathname === '/pg/audio/speech' && request.method === 'POST') {
    await speech(request, response, owner);
    return true;
  }
  if (url.pathname !== '/oneaster/v1/media/references' || request.method !== 'POST') return false;
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const bytes = Buffer.concat(chunks);
  if (request.headers['content-type'] !== 'image/png' || bytes.length < 33) {
    respondGatewayTest(response, null, 415);
    return true;
  }
  const expires = Math.floor(Date.now() / 1000) + 86400;
  const reference = {
    url: `https://tempfile.redpandaai.co/fixture/reference-${++uploadSequence}.png`,
    mime_type: 'image/png',
    size_bytes: bytes.length,
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
  const envelope = Buffer.from(
    JSON.stringify({ v: 1, ...reference, expires_at: expires }),
  ).toString('base64url');
  respondGatewayTest(
    response,
    { ...reference, receipt: `${envelope}.${'a'.repeat(64)}`, expires_in_seconds: 86400 },
    201,
  );
  return true;
}

async function speech(request: IncomingMessage, response: ServerResponse, owner: string) {
  const input = await readAuthTestJson(request);
  if (input?.model !== 'voice/model' || input?.response_format !== 'mp3')
    respondGatewayTest(response, null, 400);
  else {
    const record = startGatewayRequest(request, response, { owner, path: '/pg/audio/speech' });
    saveGatewayResponse(record, {
      body: mediaMp3.toString('base64'),
      type: 'audio/mpeg',
      complete: true,
      encoding: 'base64',
    });
    response.writeHead(200, { 'Content-Type': 'audio/mpeg' }).end(mediaMp3);
  }
}
