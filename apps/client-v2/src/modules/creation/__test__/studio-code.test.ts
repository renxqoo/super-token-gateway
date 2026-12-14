import { test, expect, vi } from 'vitest';
import { readPublishedTestMessages } from '../../../i18n/testing/published-messages';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { creationMessages } from '../../../i18n/testing/creation-messages';
import { getLocaleMessages } from '../../../i18n/server';
import {
  getPublishedModel,
  getPublishedModels,
  readModelCatalog,
  readModelIntegrations,
} from '../../models/server';
import { publishedModelViewFixture, publishedViewPageFixture } from '../../models/testing';
import { readCreation } from '../server';

vi.mock('../../../i18n/server', () => ({ getLocaleMessages: vi.fn() }));
vi.mock('../../models/server', async (original) => ({
  ...(await original<object>()),
  getPublishedModel: vi.fn(),
  getPublishedModels: vi.fn(),
  readModelCatalog: vi.fn(),
  readModelIntegrations: vi.fn(),
}));

test.each([
  { modelId: 'other-image' },
  { profileKey: 'core.video-tasks' },
  { recipeKey: 'core.responses' },
  { flowKey: 'image.edit' },
  { exampleId: '10000000-0000-4000-8000-000000000002' },
])('Studio omits mismatched code when CMS returns %j', async (mismatch) => {
  const model = {
    ...publishedModelViewFixture(),
    modelId: 'core-image-id',
    modelKind: 'image' as const,
    outputModalities: ['image'],
    requestExamples: [
      {
        id: '10000000-0000-4000-8000-000000000001',
        flowKey: 'image.generate',
        recipeKeys: ['core.http'],
        title: 'Generate',
        description: '',
      },
    ],
  };
  vi.mocked(getLocaleMessages).mockResolvedValue({
    ...readPublishedTestMessages('en'),
    ...playgroundMessages('en'),
    creation: creationMessages,
  });
  vi.mocked(getPublishedModel).mockResolvedValue(model);
  vi.mocked(getPublishedModels).mockResolvedValue(publishedViewPageFixture([model]));
  vi.mocked(readModelCatalog).mockResolvedValue({ status: 'unavailable' });
  const example = {
    modelId: 'core-image-id',
    profileKey: 'core.image-tasks',
    recipeKey: 'core.http',
    flowKey: 'image.generate',
    exampleId: '10000000-0000-4000-8000-000000000001',
    examples: [{ key: 'curl', language: 'cURL', code: 'curl image-api', requirements: [] }],
    agentInstructions: 'Generate',
    documentationUrl: null,
  };
  vi.mocked(readModelIntegrations)
    .mockResolvedValueOnce(example)
    .mockResolvedValueOnce({ ...example, ...mismatch });
  const query = { page: 1, model: model.slug };
  expect((await readCreation('en', query)).studio?.model.curlExample).toBe('curl image-api');
  const result = await readCreation('en', query);
  expect(result.studio?.model.id).toBe('core-image-id');
  expect(result.studio?.model.curlExample).toBeUndefined();
});
