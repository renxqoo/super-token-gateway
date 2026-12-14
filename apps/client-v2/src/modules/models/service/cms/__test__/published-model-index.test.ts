import { beforeEach, expect, test, vi } from 'vitest';
import { readContentExport, ContentReadError } from '../../../../../lib/content/server';
import { getPublishedModelIndex } from '../read-published-model-index.server';
vi.mock('../../../../../lib/content/server', async (original) => ({
  ...(await original<object>()),
  readContentExport: vi.fn(),
}));
beforeEach(() => {
  vi.mocked(readContentExport).mockReset();
});
function entry(index = 1) {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    slug: `model-${index}`,
    modelId: `core/model-${index}`,
    title: `Model ${index}`,
    summary: 'Published guide',
    category: { key: 'text', name: 'text', id: '00000000-0000-4000-8000-000000000517' },
    modelKind: 'text' as const,
  };
}
test('the model-guide export includes entries beyond the first catalog page and accepts CMS-only languages', async () => {
  vi.mocked(readContentExport).mockResolvedValue(
    Array.from({ length: 205 }, (_, i) => entry(i + 1)),
  );
  const result = await getPublishedModelIndex('sv-SE');
  expect(result.status).toBe('available');
  expect(result.models).toHaveLength(205);
  expect(result.models[204]?.slug).toBe('model-205');
  expect(readContentExport).toHaveBeenCalledExactlyOnceWith('/v1/public/index', {
    kind: 'model-guides',
    locale: 'sv-SE',
  });
});
test('a committed empty index stays empty', async () => {
  vi.mocked(readContentExport).mockResolvedValue([]);
  expect(await getPublishedModelIndex('en')).toEqual({ status: 'available', models: [] });
});
test.each(['unavailable', 'invalid-response', 'configuration', 'rejected'] as const)(
  'an incomplete %s export cannot expose a partial successful directory',
  async (reason) => {
    vi.mocked(readContentExport).mockRejectedValue(new ContentReadError(reason));
    expect(await getPublishedModelIndex('en')).toEqual({ status: 'unavailable', models: [] });
    expect(readContentExport).toHaveBeenCalledTimes(1);
  },
);
test('invalid or duplicate model identities are unavailable', async () => {
  for (const entries of [
    [entry(), entry()],
    [entry(), { ...entry(2), slug: 'model-1' }],
    [{ ...entry(), id: 1 }],
    [{ ...entry(), primaryCategory: 'Invalid category' }],
  ]) {
    vi.mocked(readContentExport).mockResolvedValue(entries);
    expect(await getPublishedModelIndex('en')).toEqual({ status: 'unavailable', models: [] });
  }
});
test('unexpected defects remain visible to error handling', async () => {
  vi.mocked(readContentExport).mockRejectedValue(new Error('defect'));
  await expect(getPublishedModelIndex('en')).rejects.toThrow('defect');
});
