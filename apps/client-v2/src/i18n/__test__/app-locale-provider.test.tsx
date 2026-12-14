import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import type * as Navigation from '../../lib/navigation';
import { useNavigationState } from '../../lib/navigation-state';
import { LanguageSelect } from '../../components/layout/language-select';
import { Toaster } from '../../components/ui/toast';
import { AppLocaleProvider } from '../app-locale-provider';

import { testMessages } from '../testing/messages';
import { interfaceLanguagePublication } from '../locale-registry';
import type { LanguageTargetResolver, LanguageTargetResult } from '../../lib/i18n/locale-context';

const navigation = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', async (original) => ({
  ...(await original<object>()),
  useRouter: () => navigation,
}));
vi.mock('../../lib/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof Navigation>()),
  usePathname: () => '/docs',
}));

function validDraft(value: unknown): value is string {
  return typeof value === 'string';
}

function PublicDraft() {
  const [draft, setDraft] = useNavigationState('public.draft', '', validDraft);
  return (
    <input
      aria-label="Public draft"
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
    />
  );
}

function Page({
  locale = 'en',
  resolveTarget,
}: {
  locale?: 'en' | 'zh';
  resolveTarget?: LanguageTargetResolver;
}) {
  return (
    <AppLocaleProvider
      initialLocale={locale}
      initialMessages={testMessages[locale]}
      publication={interfaceLanguagePublication}
      resolveTarget={resolveTarget}
    >
      <Toaster>
        <PublicDraft />
        <LanguageSelect />
      </Toaster>
    </AppLocaleProvider>
  );
}

beforeEach(() => {
  navigation.replace.mockClear();
  sessionStorage.clear();
  window.history.replaceState({}, '', '/docs?model=vendor%2Fmodel#quickstart');
});

test('B-I18N-UI blocked handoff storage keeps the page and draft, shows the existing language error and supports retry', async () => {
  const view = render(<Page />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Keep this draft' } });
  const write = vi.spyOn(window.sessionStorage, 'setItem').mockImplementation(() => {
    throw new Error('Blocked storage');
  });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'zh' } });
  expect(navigation.replace).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox')).toHaveValue('Keep this draft');
  expect(screen.getByRole('combobox')).toHaveValue('en');
  expect(screen.getByText('Unable to load this language. Please try again.')).toBeVisible();
  write.mockRestore();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'zh' } });
  expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(
    '/zh/docs?model=vendor%2Fmodel#quickstart',
    { scroll: false },
  );
  view.rerender(<Page locale="zh" />);
  await waitFor(() =>
    expect(
      screen.queryByText('Unable to load this language. Please try again.'),
    ).not.toBeInTheDocument(),
  );
  expect(sessionStorage.getItem('oneaster.navigation-state')).toBeNull();
});

test('B-I18N-HISTORY locale preference follows the active URL locale, including history navigation', () => {
  const view = render(<Page />);
  expect(document.cookie).toContain('oneaster.locale=en');
  window.history.replaceState({}, '', '/zh/docs?model=vendor%2Fmodel#quickstart');
  view.rerender(<Page locale="zh" />);
  expect(document.cookie).toContain('oneaster.locale=zh');
  window.history.replaceState({}, '', '/docs?model=vendor%2Fmodel#quickstart');
  view.rerender(<Page />);
  expect(document.cookie).toContain('oneaster.locale=en');
});

test('blocked preference cookies do not break rendering or language navigation', () => {
  vi.spyOn(document, 'cookie', 'set').mockImplementation(() => {
    throw new Error('Blocked cookies');
  });
  expect(() => render(<Page />)).not.toThrow();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'zh' } });
  expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(
    '/zh/docs?model=vendor%2Fmodel#quickstart',
    { scroll: false },
  );
});

test('published language navigation uses the confirmed destination and preserves the public draft', async () => {
  const resolve = vi.fn<LanguageTargetResolver>().mockResolvedValue({ ok: true, href: '/models' });
  render(<Page resolveTarget={resolve} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Keep this draft' } });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'zh' } });
  await waitFor(() =>
    expect(navigation.replace).toHaveBeenCalledExactlyOnceWith('/zh/models', {
      scroll: false,
    }),
  );
  expect(screen.getByRole('textbox')).toHaveValue('Keep this draft');
});

test('failed target publication keeps the current page, error feedback and editable draft', async () => {
  render(<Page resolveTarget={vi.fn<LanguageTargetResolver>().mockResolvedValue({ ok: false })} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Keep this draft' } });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'zh' } });
  await waitFor(() =>
    expect(screen.getByText('Unable to load this language. Please try again.')).toBeVisible(),
  );
  expect(navigation.replace).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox')).toHaveValue('Keep this draft');
});

test('B-CMS-NAV late language availability cannot navigate after leaving the page', async () => {
  let finish!: (value: LanguageTargetResult) => void;
  const resolve = vi.fn<LanguageTargetResolver>().mockImplementation(
    () =>
      new Promise((done) => {
        finish = done;
      }),
  );
  const view = render(<Page resolveTarget={resolve} />);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'zh' } });
  view.unmount();
  await act(async () => {
    await Promise.resolve(finish({ ok: true, href: '/models' }));
  });
  expect(navigation.replace).not.toHaveBeenCalled();
  expect(sessionStorage.getItem('oneaster.navigation-state')).toBeNull();
});
