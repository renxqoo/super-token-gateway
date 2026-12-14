import { beforeEach, expect, test, vi } from 'vitest';
import { ContentReadError } from '../../lib/content/server';
import { getLanguagePublication } from '../service/language-publication.server';
import { getLocaleMessages } from '../get-locale-messages';
import { getInterfaceLanguages, getInterfaceMessages } from '../server';
import { readPublishedTestMessages } from '../testing/published-messages';

vi.mock('../service/language-publication.server', () => ({ getLanguagePublication: vi.fn() }));
vi.mock('../get-locale-messages', () => ({ getLocaleMessages: vi.fn() }));

beforeEach(() => {
  vi.mocked(getLanguagePublication)
    .mockReset()
    .mockRejectedValue(new ContentReadError('unavailable'));
  vi.mocked(getLocaleMessages).mockReset().mockRejectedValue(new ContentReadError('unavailable'));
});

test.each(['unavailable', 'configuration', 'invalid-response'] as const)(
  'a %s CMS source does not invent local languages or messages',
  async (reason) => {
    vi.mocked(getLanguagePublication).mockRejectedValue(new ContentReadError(reason));
    await expect(getInterfaceLanguages()).rejects.toMatchObject({ reason });
    await expect(getInterfaceMessages('zh')).rejects.toMatchObject({ reason });
    expect(getLocaleMessages).not.toHaveBeenCalled();
  },
);

test('a healthy publication keeps disabled interface languages disabled', async () => {
  vi.mocked(getLanguagePublication).mockResolvedValue({
    defaultLocale: 'en',
    locales: [{ code: 'en', label: 'English', shortLabel: 'EN', htmlLang: 'en', direction: 'ltr' }],
  });
  await expect(getInterfaceMessages('zh')).rejects.toMatchObject({ reason: 'not-found' });
  expect(getLocaleMessages).not.toHaveBeenCalled();
});

test('a published language uses edited CMS messages without a local language loader', async () => {
  vi.mocked(getLanguagePublication).mockResolvedValue({
    defaultLocale: 'cn',
    locales: [
      { code: 'cn', label: '简体中文', shortLabel: '简中', htmlLang: 'zh', direction: 'ltr' },
    ],
  });
  const messages = structuredClone(readPublishedTestMessages('zh'));
  Reflect.set(messages, 'payments', { title: 'CMS 编辑后的标题' });
  vi.mocked(getLocaleMessages).mockResolvedValue(messages);
  expect(await getInterfaceMessages('cn')).toBe(messages);
  expect(getLocaleMessages).toHaveBeenCalledWith('cn');
});

test('a missing published message response is not replaced with a local same-language bundle', async () => {
  vi.mocked(getLanguagePublication).mockResolvedValue({
    defaultLocale: 'en',
    locales: [{ code: 'en', label: 'English', shortLabel: 'EN', htmlLang: 'en', direction: 'ltr' }],
  });
  await expect(getInterfaceMessages('en')).rejects.toMatchObject({ reason: 'unavailable' });
});

test('interface loading does not hide unexpected application defects', async () => {
  const error = new Error('Unexpected application defect');
  vi.mocked(getLanguagePublication).mockRejectedValue(error);
  await expect(getInterfaceLanguages()).rejects.toBe(error);
});
