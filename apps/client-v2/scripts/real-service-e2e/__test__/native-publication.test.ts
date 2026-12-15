import { afterEach, expect, it, vi } from 'vitest';
import { readPublishedTestMessages } from '../../../src/i18n/testing/published-messages';
import { readRealPublication, readRealModelUsage } from '../../../e2e/real/service-publication';

const revision = 'a'.repeat(64);
const model = {
  id: '10000000-0000-4000-8000-000000000001',
  slug: 'native-chat',
  title: 'Native chat',
  modelId: 'real/native-chat',
  requestExamples: [{ title: 'Hello' }],
  content: {
    playgroundIntro: 'Published instructions',
  },
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
function configuredPublication() {
  for (const [key, value] of Object.entries({
    ONEASTER_REAL_APP_ORIGIN: 'https://app.example',
    ONEASTER_REAL_CONTENT_ORIGIN: 'https://cms.example',
    ONEASTER_REAL_CORE_ORIGIN: 'https://core.example',
    ONEASTER_REAL_MODEL_SLUG: '',
  }))
    vi.stubEnv(key, value);
  const calls: URL[] = [];
  const messages = structuredClone(readPublishedTestMessages('en'));
  const paymentMessages = Reflect.get(messages, 'payments');
  Reflect.set(messages, 'payments', { ...paymentMessages, presets: 'CMS edited payment amounts' });
  vi.stubGlobal(
    'fetch',
    vi.fn((url: URL) => {
      calls.push(url);
      let data: unknown;
      if (url.pathname === '/v1/public/interface')
        data = {
          initialized: true,
          navigationMenus: { 'site-header': null },
          site: null,
          legalLinks: [],
          languages: {
            defaultLocale: 'en',
            locales: [{ code: 'en', htmlLang: 'en', direction: 'ltr' }],
          },
          messages,
        };
      else if (url.pathname === '/v1/public/models') data = { models: [model] };
      else if (url.pathname.endsWith('/integrations'))
        data = {
          modelId: model.modelId,
          examples: [{ key: 'curl', code: 'Published generated source' }],
        };
      else if (url.pathname === '/core/v1/status')
        return Promise.resolve(
          Response.json({ data: { version: '0.23.0', payment_enabled: false } }),
        );
      else data = { model, related: [] };
      return Promise.resolve(
        Response.json({ contractVersion: 'oneaster-public.v3', locale: 'en', revision, data }),
      );
    }),
  );
  return calls;
}
it('the real publication maps native title, aggregate languages and current messages without old endpoints', async () => {
  const calls = configuredPublication();
  const publication = await readRealPublication('en');
  expect(publication.model).toMatchObject({
    slug: 'native-chat',
    name: 'Native chat',
    modelId: 'real/native-chat',
    revision,
  });
  expect(publication.interfaceRevision).toBe(revision);
  expect(publication.paymentEnabled).toBe(false);
  expect(publication.paymentLabels.presets).toBe('CMS edited payment amounts');
  expect(calls.map((url) => url.pathname)).toEqual([
    '/v1/public/interface',
    '/v1/public/models',
    '/v1/public/models/native-chat',
    '/core/v1/status',
  ]);
  expect([...calls[0].searchParams.keys()]).toEqual(['locale']);
  expect(calls[1].searchParams.get('task')).toBe('chat');
  expect(calls[1].searchParams.get('pageSize')).toBe('20');
});
it('the real usage reader compares the published playground introduction and independent generated integrations', async () => {
  configuredPublication();
  const publication = await readRealPublication('en');
  const usage = await readRealModelUsage(publication);
  expect(usage.playgroundIntro).toBe('Published instructions');
  expect(usage.generated).toMatchObject({
    modelId: 'real/native-chat',
    examples: [{ key: 'curl', code: 'Published generated source' }],
  });
});
