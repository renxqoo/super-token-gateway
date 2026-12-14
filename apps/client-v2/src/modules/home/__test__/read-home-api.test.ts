import { beforeEach, expect, test, vi } from 'vitest';
import { ContentReadError } from '../../../lib/content/server';
import { readHomeApi } from '../read-home-api.server';
import { publishedHomeFixture, publishedHomeModelsFixture } from '../testing';

const upstream = vi.hoisted(() => ({ integration: vi.fn() }));
vi.mock('../../models/server', () => ({ readModelIntegrations: upstream.integration }));
const models = publishedHomeModelsFixture();
const home = publishedHomeFixture();
home.apiExamples.items = [{ kind: 'text', model: models[0].id }];

beforeEach(() => {
  upstream.integration.mockReset().mockResolvedValue({
    modelId: models[0].modelId,
    examples: [
      { key: 'curl', language: 'cURL', code: 'exact published request', requirements: [] },
    ],
  });
});

test('API examples use the explicitly selected model and keep unselected categories empty', async () => {
  const data = await readHomeApi('en', home, models);
  expect(data.examples[0]).toMatchObject({
    state: 'ready',
    examples: [{ code: 'exact published request' }],
  });
  expect(data.examples.slice(1).every((entry) => entry.state === 'empty')).toBe(true);
  expect(upstream.integration).toHaveBeenCalledExactlyOnceWith(models[0].slug, 'en', {
    selection: {},
  });
});

test('a mismatched model integration never appears as the selected request', async () => {
  upstream.integration.mockResolvedValue({
    modelId: 'different-model',
    examples: [{ code: 'wrong model' }],
  });
  expect((await readHomeApi('en', home, models)).examples[0]).toMatchObject({
    state: 'unavailable',
    examples: [],
  });
});

test('withdrawn selected models do not trigger another model or a fabricated example', async () => {
  expect((await readHomeApi('en', home, [])).examples[0]).toMatchObject({
    state: 'empty',
    examples: [],
  });
  expect(upstream.integration).not.toHaveBeenCalled();
});

test('an upstream outage stays unavailable and programming errors still surface', async () => {
  upstream.integration.mockRejectedValue(new ContentReadError('unavailable'));
  expect((await readHomeApi('en', home, models)).examples[0]).toMatchObject({
    state: 'unavailable',
    examples: [],
  });
  const failure = new TypeError('Broken internal contract');
  upstream.integration.mockRejectedValue(failure);
  await expect(readHomeApi('en', home, models)).rejects.toBe(failure);
});

test('Chinese API examples keep the requested locale', async () => {
  await readHomeApi('zh', home, models);
  expect(upstream.integration).toHaveBeenCalledWith(models[0].slug, 'zh', { selection: {} });
});

test('deleting the last request example leaves no unpublished code', async () => {
  upstream.integration.mockRejectedValue(new ContentReadError('not-found', 404));
  expect((await readHomeApi('en', home, models)).examples[0]).toMatchObject({
    state: 'empty',
    examples: [],
  });
});
