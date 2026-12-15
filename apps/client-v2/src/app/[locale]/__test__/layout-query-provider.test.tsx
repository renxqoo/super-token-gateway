import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useQueryClient } from '@tanstack/react-query';
import { expect, test, vi } from 'vitest';
import { usePublicQueryClient } from '../../../lib/query';
import LocalizedLayout from '../layout';

vi.mock('../../../i18n/app-locale-provider', () => ({
  AppLocaleProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../../../i18n/server', () => ({
  getPageInterface: () =>
    Promise.resolve({
      languages: { locales: [{ code: 'en', htmlLang: 'en', direction: 'ltr' }] },
      messages: {},
      navigationMenus: [],
    }),
}));
vi.mock('../../../i18n/client-message-scope', () => ({ selectClientMessages: () => ({}) }));
vi.mock('../../../components/ui/toast', () => ({
  Toaster: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../../../modules/playground/creation-continuation', () => ({
  CreationContinuationProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../../../modules/auth/account-session-storage-cleanup', () => ({
  AccountSessionStorageCleanup: () => null,
}));
vi.mock('../../_actions/auth', () => ({
  loginAuthAction: vi.fn(),
  logoutAuthAction: vi.fn(),
}));
vi.mock('../../_actions/content', () => ({ resolveContentLanguageAction: vi.fn() }));
vi.mock('../../../lib/content/server', () => ({ readAvailableContent: () => null }));
vi.mock('../../../modules/site/server', () => ({ getPublishedSite: () => null }));
vi.mock('../../../modules/site', () => ({
  SitePublicationProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../../fonts', () => ({
  interLatin: { className: 'latin' },
  interExtended: { className: 'extended' },
  jetbrainsMono: { className: 'mono' },
}));

function PublicMetadataConsumer() {
  const client = usePublicQueryClient();
  const accountClient = useQueryClient();
  return (
    <output>{client === accountClient ? 'Mixed private cache' : 'Public metadata ready'}</output>
  );
}

test('the real localized layout provides public metadata independently of the private account cache', async () => {
  const layout = await LocalizedLayout({
    params: Promise.resolve({ locale: 'en' }),
    children: <PublicMetadataConsumer />,
  });
  expect(renderToStaticMarkup(layout)).toContain('Public metadata ready');
});
