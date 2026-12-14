import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AuthProvider } from '../../../modules/auth';
import { TestLocaleProvider as LocaleProvider } from '../../../i18n/testing/locale-provider';
import { SiteFrame } from '../site-frame';
import { PublishedLink } from '../../../modules/site';
import type * as Navigation from '../../../lib/navigation';

const navigation = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock('../../../lib/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof Navigation>()),
  usePathname: () => '/models',
  useRouter: () => navigation,
}));

beforeEach(() => {
  navigation.push.mockClear();
  vi.stubGlobal('BroadcastChannel', void 0);
});

afterEach(() => vi.unstubAllGlobals());

test('guest console entries preserve the requested login destinations', () => {
  render(
    <LocaleProvider>
      <AuthProvider
        initialSnapshot={{ status: 'anonymous' }}
        actions={{
          restore: () => Promise.resolve({ ok: true, data: null }),
          login: () => Promise.resolve({ ok: false, error: { kind: 'business' } }),
          logout: () => Promise.resolve({ ok: true, data: null }),
        }}
      >
        <SiteFrame>
          <main id="main">
            <PublishedLink
              link={{ kind: 'action', action: 'console', section: 'keys', label: 'Manage keys' }}
            />
            <PublishedLink
              link={{ kind: 'internal', path: '/console/usage?range=30', label: 'Usage' }}
            />
          </main>
        </SiteFrame>
      </AuthProvider>
    </LocaleProvider>,
  );
  expect(screen.getByRole('link', { name: 'Manage keys' })).toHaveAttribute(
    'href',
    '/login?next=%2Fconsole%2Fkeys',
  );
  expect(screen.getByRole('link', { name: 'Usage' })).toHaveAttribute(
    'href',
    '/login?next=%2Fconsole%2Fusage%3Frange%3D30',
  );
  const consoleLabel = 'Console';
  const header = within(screen.getByRole('banner'));
  expect(header.getByRole('link', { name: consoleLabel })).toHaveAttribute(
    'href',
    '/login?next=%2Fconsole',
  );
  const footer = within(screen.getByRole('contentinfo'));
  fireEvent.click(header.getByRole('button', { name: 'Open navigation' }));
  const mobile = within(
    screen.getByRole('navigation', {
      name: 'Mobile navigation',
    }),
  );
  expect(mobile.getByRole('link', { name: consoleLabel })).toHaveAttribute(
    'href',
    '/login?next=%2Fconsole',
  );
  expect(footer.queryByRole('button', { name: consoleLabel })).toBeNull();
});

test('an unavailable session still opens login from the console button', () => {
  render(
    <LocaleProvider>
      <AuthProvider
        initialSnapshot={{ status: 'unavailable', error: { kind: 'configuration' } }}
        actions={{
          restore: () => Promise.resolve({ ok: false, error: { kind: 'configuration' } }),
          login: () => Promise.resolve({ ok: false, error: { kind: 'configuration' } }),
          logout: () => Promise.resolve({ ok: false, error: { kind: 'configuration' } }),
        }}
      >
        <SiteFrame>
          <main />
        </SiteFrame>
      </AuthProvider>
    </LocaleProvider>,
  );
  expect(within(screen.getByRole('banner')).getByRole('link', { name: 'Console' })).toHaveAttribute(
    'href',
    '/login?next=%2Fconsole',
  );
});
