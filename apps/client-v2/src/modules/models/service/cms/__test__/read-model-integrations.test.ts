import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ContentReadError, readPublicEnvelope } from '../../../../../lib/content/server';
import { publishedEnvelopeFixture } from '../../../testing';
import { readModelPreviewResponse } from '../read-model-preview-response.server';
import { readModelIntegrations } from '../read-model-integrations.server';
vi.mock('../../../../../lib/content/server', async (original) => ({
  ...(await original<object>()),
  readPublicEnvelope: vi.fn(),
}));
vi.mock('../read-model-preview-response.server', () => ({ readModelPreviewResponse: vi.fn() }));
const slug = 'demo-model';
const grant = 'opaque-integration-grant-'.padEnd(64, 'g');
function examples(changes: Record<string, unknown> = {}) {
  return {
    modelId: 'Exact Model/Key',
    profileKey: 'core.chat',
    recipeKey: 'core.http',
    flowKey: 'chat.json',
    exampleId: '10000000-0000-4000-8000-000000000001',
    examples: [
      {
        key: 'curl',
        language: 'cURL',
        code: 'literal code',
        requirements: ['One retained intent'],
      },
    ],
    agentInstructions: 'Retain one intent',
    documentationUrl: 'https://docs.example.test',
    ...changes,
  };
}
beforeEach(() => {
  vi.mocked(readPublicEnvelope).mockReset().mockResolvedValue(publishedEnvelopeFixture(examples()));
  vi.mocked(readModelPreviewResponse)
    .mockReset()
    .mockResolvedValue({
      value: publishedEnvelopeFixture(examples()),
      expiresAt: new Date(Date.now() + 600000).toISOString(),
      maxAge: 600,
    });
});
afterEach(() => vi.unstubAllEnvs());
test('default public integration generation has one fixed request and returns the validated native result', async () => {
  expect(await readModelIntegrations(slug, 'en', {})).toEqual(examples());
  expect(readPublicEnvelope).toHaveBeenCalledTimes(1);
  expect(vi.mocked(readPublicEnvelope).mock.calls[0].slice(0, 2)).toEqual([
    '/v1/public/models/demo-model/integrations',
    { locale: 'en' },
  ]);
  expect(readModelPreviewResponse).not.toHaveBeenCalled();
});
test('all explicit selection keys and request cancellation reach only the fixed public endpoint', async () => {
  const selection = { exampleId: '10000000-0000-4000-8000-000000000001', recipeKey: 'core.http' };
  const controller = new AbortController();
  await readModelIntegrations(slug, 'en', { selection, signal: controller.signal });
  expect(readPublicEnvelope).toHaveBeenCalledWith(
    '/v1/public/models/demo-model/integrations',
    { locale: 'en', ...selection },
    controller.signal,
  );
});
test('private examples use only the grant-bound revision with no public request', async () => {
  const selection = { exampleId: '10000000-0000-4000-8000-000000000001' };
  const controller = new AbortController();
  await expect(
    readModelIntegrations(slug, 'en', { selection, grant, signal: controller.signal }),
  ).resolves.toEqual(examples());
  expect(readModelPreviewResponse).toHaveBeenCalledExactlyOnceWith(
    { slug, locale: 'en', selection },
    grant,
    controller.signal,
  );
  expect(readPublicEnvelope).not.toHaveBeenCalled();
});
test.each(['rejected', 'unavailable', 'invalid-response'] as const)(
  'private %s does not fall back to same-slug public code',
  async (reason) => {
    vi.mocked(readModelPreviewResponse).mockRejectedValue(new ContentReadError(reason));
    await expect(readModelIntegrations(slug, 'en', { grant })).rejects.toMatchObject({ reason });
    expect(readPublicEnvelope).not.toHaveBeenCalled();
  },
);
test.each([{ exampleId: '10000000-0000-4000-8000-000000000002' }, { recipeKey: 'other' }])(
  'a mismatched returned selection %j is a protocol failure',
  async (selection) => {
    await expect(readModelIntegrations(slug, 'en', { selection })).rejects.toMatchObject({
      reason: 'invalid-response',
    });
  },
);
test.each([
  { examples: [] },
  { examples: [{ key: 'sdk', language: 'SDK', code: 'fake', requirements: [] }] },
  { examples: [{ key: 'curl', language: 'cURL', code: '', requirements: [] }] },
  { documentationUrl: 'javascript:alert(1)' },
  { agentInstructions: null },
])('malformed generated example %j is rejected', async (change) => {
  vi.mocked(readPublicEnvelope).mockResolvedValue(publishedEnvelopeFixture(examples(change)));
  await expect(readModelIntegrations(slug, 'en', {})).rejects.toMatchObject({
    reason: 'invalid-response',
  });
});
test.each([
  { exampleId: '' },
  { recipeKey: 'x'.repeat(121) },
  { exampleId: '\nprivate' },
  { grant: 'secret' },
])('invalid selection %j is rejected before public or private transport', async (selection) => {
  await expect(readModelIntegrations(slug, 'en', { selection })).rejects.toMatchObject({
    reason: 'rejected',
  });
  expect(readPublicEnvelope).not.toHaveBeenCalled();
  expect(readModelPreviewResponse).not.toHaveBeenCalled();
});
test('an invalid slug or locale cannot form an integration path', async () => {
  await expect(readModelIntegrations('../private', 'en', {})).rejects.toThrow();
  await expect(readModelIntegrations(slug, 'en_US', {})).rejects.toThrow();
  expect(readPublicEnvelope).not.toHaveBeenCalled();
});
