import { expect, test, vi } from 'vitest';
import { createKeysService } from '../server';
const page = (items: unknown[], total = items.length) => ({ items, total, page: 1, size: 100 });
test('key choices use native model_name including image, video, music and ASR', async () => {
  const request = vi.fn().mockResolvedValue({
    ok: true,
    data: page(
      ['org/chat', 'org/image', 'org/video', 'org/music', 'org/asr'].map((model_name) => ({
        model_name,
      })),
    ),
  });
  expect(await createKeysService(request).models()).toEqual({
    ok: true,
    data: ['org/chat', 'org/image', 'org/video', 'org/music', 'org/asr'].map((id) => ({
      id,
      available: true,
    })),
  });
  expect(request).toHaveBeenCalledExactlyOnceWith({
    path: '/oneaster/v1/model-catalog',
    query: { page: '1', size: '100' },
  });
});
test.each([
  null,
  {},
  page([null]),
  page([{ id: 'wrong-field' }]),
  page([{ model_name: ' bad ' }]),
  page([{ model_name: 'x'.repeat(201) }]),
  page([{ model_name: 'same' }, { model_name: 'same' }]),
  page([], 1),
])('malformed native model catalog fails closed: %j', async (data) => {
  expect(await createKeysService(vi.fn().mockResolvedValue({ ok: true, data })).models()).toEqual({
    ok: false,
    error: { kind: 'invalid-response' },
  });
});
test('an empty gateway catalog stays empty', async () => {
  expect(
    await createKeysService(vi.fn().mockResolvedValue({ ok: true, data: page([]) })).models(),
  ).toEqual({ ok: true, data: [] });
});
test('a later catalog page error cannot expose a partial allowlist', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      data: page(
        Array.from({ length: 100 }, (_, i) => ({ model_name: `model-${i}` })),
        101,
      ),
    })
    .mockResolvedValueOnce({ ok: false, error: { kind: 'network' } });
  expect(await createKeysService(request).models()).toEqual({
    ok: false,
    error: { kind: 'network' },
  });
  expect(request).toHaveBeenLastCalledWith({
    path: '/oneaster/v1/model-catalog',
    query: { page: '2', size: '100' },
  });
});

test('enriched model catalog extracts vendor names, display names, and modalities safely', async () => {
  const request = vi.fn().mockResolvedValue({
    ok: true,
    data: {
      page: 1,
      size: 100,
      total: 4,
      vendors: [
        { id: 1, name: 'Anthropic' },
        { id: 2, name: 'OpenAI' },
      ],
      items: [
        {
          model_name: 'anthropic/claude-sonnet-4',
          display_name: 'Claude Sonnet 4',
          vendor_id: 1,
          supported_endpoint_types: ['anthropic'],
        },
        {
          model_name: 'openai/gpt-image-1',
          vendor_id: 2,
          generation_capabilities: { visual: { kind: 'image' } },
        },
        {
          model_name: 'openai/tts-1',
          vendor_id: 2,
          generation_capabilities: { audio: { operations: ['speech'] } },
        },
        {
          model_name: 'openai/text-embedding-3-large',
          vendor_id: 2,
          supported_endpoint_types: ['embeddings'],
        },
      ],
    },
  });
  expect(await createKeysService(request).models()).toEqual({
    ok: true,
    data: [
      {
        id: 'anthropic/claude-sonnet-4',
        available: true,
        vendor: 'Anthropic',
        displayName: 'Claude Sonnet 4',
        modality: 'text',
      },
      { id: 'openai/gpt-image-1', available: true, vendor: 'OpenAI', modality: 'image' },
      { id: 'openai/tts-1', available: true, vendor: 'OpenAI', modality: 'audio' },
      {
        id: 'openai/text-embedding-3-large',
        available: true,
        vendor: 'OpenAI',
        modality: 'embedding',
      },
    ],
  });
});
