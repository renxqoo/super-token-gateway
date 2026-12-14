import type { IncomingMessage, ServerResponse } from 'node:http';
import { saveGatewayResponse, startGatewayRequest } from '../studio-e2e/gateway-request-recovery';
import { mediaMp3 } from './minimax-media-fixtures';

const model = 'playground-audio-fixture';
export function audioRecognitionCatalog(name: string | null) {
  if (name !== model) return null;
  return {
    model: {
      model_name: model,
      supported_endpoint_types: ['audio-transcriptions', 'audio-translations'],
      enable_groups: ['default'],
      generation_capabilities: {
        version: 1,
        audio: {
          operations: ['transcribe', 'translate'],
          maxPrompt: 65536,
          fieldLimits: { language: 8 },
        },
      },
      pricing: { mode: 'per_request' },
    },
    supported_endpoint: {
      'audio-transcriptions': { path: '/v1/audio/transcriptions', method: 'POST' },
      'audio-translations': { path: '/v1/audio/translations', method: 'POST' },
    },
  };
}
export async function dispatchAudioRecognition(
  request: IncomingMessage,
  response: ServerResponse,
  owner: string,
) {
  const path = new URL(request.url ?? '/', 'https://localhost').pathname;
  const transcribe = path === '/pg/audio/transcriptions';
  const contentType = request.headers['content-type'] ?? '';
  if (
    (!transcribe && path !== '/pg/audio/translations') ||
    request.method !== 'POST' ||
    !contentType.startsWith('multipart/form-data;')
  )
    return false;
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const form = await new Response(Buffer.concat(chunks), {
    headers: { 'Content-Type': contentType },
  }).formData();
  const valid = await validRecognitionForm(form, transcribe);
  if (!valid || typeof request.headers['idempotency-key'] !== 'string') {
    response.writeHead(400).end();
    return true;
  }
  const output = {
    text: transcribe
      ? 'Recognized audio from the real multipart file.'
      : 'Translated audio from the real multipart file.',
  };
  const record = startGatewayRequest(request, response, { owner, path });
  saveGatewayResponse(record, {
    body: JSON.stringify(output),
    type: 'application/json',
    complete: true,
  });
  response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(output));
  return true;
}

async function validRecognitionForm(form: FormData, transcribe: boolean) {
  const file = form.get('file');
  const allowed = ['model', 'file', 'response_format', ...(transcribe ? ['language'] : [])];
  return (
    form.get('model') === model &&
    form.get('response_format') === 'json' &&
    [...form.keys()].every((key) => allowed.includes(key)) &&
    file instanceof File &&
    file.name === 'recording.mp3' &&
    file.type === 'audio/mpeg' &&
    Buffer.from(await file.arrayBuffer()).equals(mediaMp3) &&
    (!transcribe || form.get('language') === 'en')
  );
}
