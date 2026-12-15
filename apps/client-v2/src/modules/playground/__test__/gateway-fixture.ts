import { coreGenerationFixture } from '../testing/core-generation-fixture';
import { expect, vi } from 'vitest';
import { executePlayground } from '../service/execute.server';
import type { PlaygroundOperation } from '../contract';
import type { PlaygroundPublication } from '../publication';

export const access: Parameters<typeof executePlayground>[1] = {
  accessToken: 'private-wallet-session',
  origin: 'https://oneaster.example',
  upstreamUrl: 'https://core.example/gateway-test',
  timeoutMs: 1000,
  user: {
    id: '42',
    issuer: 'https://core.example/gateway-test',
    username: 'fixture',
    displayName: 'Fixture',
  },
};
export const png = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jLioAAAAASUVORK5CYII=',
    'base64',
  ),
);
export const mp4 = Uint8Array.from(
  Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex'),
);
export const mp3 = Uint8Array.from(Buffer.from('49443304000000000000fffb9064', 'hex'));

export function request(
  body: object | FormData,
  extra?: Record<string, string>,
  signal?: AbortSignal,
) {
  return new Request('https://oneaster.example/api/playground', {
    method: 'POST',
    headers: {
      ...(body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      'Idempotency-Key': 'fixture-original-intent',
      ...extra,
    },
    body: body instanceof FormData ? body : JSON.stringify(body),
    signal,
  });
}

export function mockGateway(
  model: string,
  capability: string | { endpoint: string; speech?: boolean; durations?: number[] },
  handle: (path: string, init: RequestInit) => Response | Promise<Response>,
) {
  const { endpoint, speech, durations } =
    typeof capability === 'string' ? { endpoint: capability } : capability;
  const transport = vi.fn(async (input: URL, init: RequestInit) => {
    expect(input.origin).toBe('https://core.example');
    expect(init.redirect).toBe('manual');
    const path = input.pathname.replace('/gateway-test', '');
    if (path !== '/v1/audio/speech')
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer private-wallet-session');
    if (path === '/oneaster/v1/model-catalog/detail') {
      expect(input.searchParams.get('model')).toBe(model);
      return Response.json({
        success: true,
        data: {
          ...(speech
            ? { supported_endpoint: { [endpoint]: { path: '/v1/audio/speech', method: 'POST' } } }
            : {}),
          model: {
            model_name: model,
            generation_capabilities: speech
              ? {
                  version: 1,
                  audio: {
                    operations: ['speech'],
                    speechProtocol: 'standard',
                    maxPrompt: 65536,
                    fieldLimits: { voice: 128, instructions: 65536 },
                  },
                }
              : coreGenerationFixture(model, durations),
            supported_endpoint_types: [endpoint],
            enable_groups: ['default'],
            pricing: {
              billing_plugin_variants: [{ plugin_key: 'kie' }],
              ...(durations && {
                billing_usage_schema: { duration: { unit: 'second', enum: durations } },
              }),
            },
          },
        },
      });
    }
    return handle(path, init);
  });
  vi.stubGlobal('fetch', transport);
  return transport;
}

const entries: Record<string, string> = {
  'demo-chat': 'demo/chat',
  'nano-banana-pro': 'nano-banana-pro',
  runway: 'runway',
  'voice-model': 'voice/model',
};
export function readPublication(
  locale: string,
  slug: string,
): Promise<PlaygroundPublication | null> {
  expect(locale).toBe('en');
  const entry = entries[slug];
  if (!entry) return Promise.resolve(null);
  const modelId = entry;
  const kind =
    { 'demo-chat': 'text', 'nano-banana-pro': 'image', runway: 'video', 'voice-model': 'audio' }[
      slug
    ] ?? '';
  return Promise.resolve({
    modelId,
    kind,
    tasks: ['chat', 'video-generation', 'speech-generation', 'image-generation', 'image-editing'],
    inputModalities: ['text', 'image'],
    outputModalities: [kind],
    fields: [
      {
        name: 'temperature',
        label: 'Temperature',
        type: 'number',
        required: false,
        min: 0,
        max: 1,
      },
      {
        name: 'reasoning_effort',
        label: 'Reasoning',
        type: 'select',
        required: false,
        options: [{ label: 'Low', value: 'low' }],
      },
    ],
  });
}

export function payload(model: string, operation: PlaygroundOperation, input: object) {
  return {
    locale: 'en',
    modelSlug: model.replace('/', '-'),
    expectedModelId: model,
    operation,
    settings: {},
    ...input,
  };
}

export function run(body: object | FormData, extra?: Record<string, string>, signal?: AbortSignal) {
  return executePlayground(request(body, extra, signal), access, {
    headers: new Headers(),
    readPublication,
  });
}

export function jsonBody(init: RequestInit): unknown {
  if (typeof init.body !== 'string') throw new Error('Expected a JSON request');
  return JSON.parse(init.body);
}

export function stubReceiptConfig() {
  vi.stubEnv('ONEASTER_API_ORIGIN', 'https://core.example/gateway-test');
  vi.stubEnv('ONEASTER_APP_ORIGIN', 'https://oneaster.example');
  vi.stubEnv('ONEASTER_CLIENT_IP_HEADER', 'x-client-ip');
  vi.stubEnv('ONEASTER_SESSION_KEYS', `primary:${Buffer.alloc(32, 7).toString('base64url')}`);
}

export function audioCatalogFixture(model: string, endpoint?: string) {
  return {
    data: {
      model: {
        model_name: model,
        generation_capabilities: endpoint
          ? {
              version: 1,
              audio: {
                operations: [audioEndpointOperation(endpoint)],
                ...(endpoint.endsWith('speech') ? { speechProtocol: 'standard' } : {}),
                maxPrompt: 65536,
              },
            }
          : coreGenerationFixture(model),
        enable_groups: ['default'],
        supported_endpoint_types: endpoint ? ['audio'] : [],
        pricing: { billing_plugin_variants: [{ plugin_key: 'kie' }] },
      },
      supported_endpoint: endpoint ? { audio: { path: endpoint, method: 'POST' } } : {},
    },
  };
}

function audioEndpointOperation(endpoint: string) {
  if (endpoint.endsWith('transcriptions')) return 'transcribe';
  if (endpoint.endsWith('translations')) return 'translate';
  return 'speech';
}
