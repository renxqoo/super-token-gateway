import { vi } from 'vitest';
import type { AuthenticatedAccess } from '../../auth/server';
import type { GenerationDetail, HistoryScope } from '../history-contract';
import { readPlaygroundHistory } from '../service/history.server';

export const scope: HistoryScope = {
  locale: 'en',
  modelSlug: 'sample-model',
  expectedModelId: 'vendor/model',
  kind: 'image',
  identity: { id: '42', issuer: 'https://core.example/gateway' },
};
export const access: AuthenticatedAccess = {
  accessToken: 'private-token',
  origin: 'https://oneaster.example',
  upstreamUrl: 'https://core.example/gateway',
  timeoutMs: 1000,
  user: { ...scope.identity, username: 'fixture', displayName: 'Fixture' },
};
export function generation(changes: Partial<GenerationDetail> = {}): GenerationDetail {
  return {
    id: 'request_1',
    request_id: 'request_1',
    model: 'vendor/model',
    kind: 'image',
    source: 'playground',
    operation: 'image.generate',
    status: 'succeeded',
    created_at: 1_794_268_800,
    updated_at: 1_794_268_801,
    task_id: null,
    prompt_excerpt: 'Original prompt',
    input_available: true,
    artifacts: [
      {
        key: 'image-0',
        type: 'image',
        mime_type: 'image/png',
        content_url:
          '/pg/generations/request_1/assets/image-0/content?model=vendor%2Fmodel&kind=image&source=playground',
        availability: 'available',
        expires_at: null,
      },
    ],
    failure: null,
    input: { prompt: 'Original complete prompt', settings: { n: 2 }, reference_assets: [] },
    ...changes,
  };
}
export function summary(changes: Partial<GenerationDetail> = {}) {
  const { input: _input, ...item } = generation(changes);
  return item;
}
export function serviceRequest(query = '', init: RequestInit = {}) {
  return new Request(
    `https://oneaster.example/api/playground/generations?locale=en&modelSlug=sample-model&expectedModelId=vendor%2Fmodel&kind=image${query}`,
    init,
  );
}
export function runHistory(fetcher: typeof fetch, route = {}, request = serviceRequest()) {
  return readPlaygroundHistory(request, access, {
    headers: new Headers({ 'Cache-Control': 'private, no-store' }),
    route,
    fetcher,
    readModel: vi.fn().mockResolvedValue({
      modelId: 'vendor/model',
      modelKind: 'image',
      category: { key: 'image', name: 'image', id: '00000000-0000-4000-8000-000000000517' },
    }),
  });
}

export function fetchURL(input: Parameters<typeof fetch>[0]) {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}
