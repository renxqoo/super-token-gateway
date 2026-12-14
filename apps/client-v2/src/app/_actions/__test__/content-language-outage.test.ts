import { beforeEach, expect, test, vi } from 'vitest';
import { ContentReadError, readPublicEnvelope } from '../../../lib/content/server';
import { resolveContentLanguageAction } from '../content';

vi.mock('../../../lib/content/server', async (original) => ({
  ...(await original<object>()),
  readPublicEnvelope: vi.fn(),
}));
vi.mock('../../../modules/models/server', () => ({ getPublishedModel: vi.fn() }));

beforeEach(() => {
  vi.mocked(readPublicEnvelope).mockReset();
});

test.each(['configuration', 'unavailable', 'invalid-response'] as const)(
  'a %s CMS interface cannot authorize switching with a local built-in language list',
  async (reason) => {
    vi.mocked(readPublicEnvelope).mockRejectedValue(new ContentReadError(reason));
    for (const locale of [
      'en',
      'cn',
      'it',
      'zh-TW',
      'ja',
      'ko',
      'de',
      'fr',
      'es',
      'pt',
      'ru',
      'ar',
      'id',
    ]) {
      expect(
        await resolveContentLanguageAction(locale, '/models?task=chat#catalog'),
        locale,
      ).toEqual({ ok: false });
    }
    expect(await resolveContentLanguageAction('unknown', '/models')).toEqual({ ok: false });
  },
);
