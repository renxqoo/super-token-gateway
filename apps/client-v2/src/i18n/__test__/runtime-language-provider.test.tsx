import type * as Navigation from '../../lib/navigation';
import { useDirection } from '@base-ui/react/direction-provider';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { AppLocaleProvider } from '../app-locale-provider';
import { LanguageSelect } from '../../components/layout/language-select';
import { testMessages } from '../testing/messages';
import { useLocaleSwitch } from '../../lib/i18n';
import type { LanguagePublication } from '../language-contract';

const navigation = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', async (original) => ({
  ...(await original<object>()),
  useRouter: () => navigation,
}));
vi.mock('../../lib/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof Navigation>()),
  usePathname: () => '/docs',
}));

const publication: LanguagePublication = {
  defaultLocale: 'it',
  locales: [
    { code: 'it', label: 'Italiano', shortLabel: 'IT', htmlLang: 'it', direction: 'ltr' },
    { code: 'fa', label: 'فارسی', shortLabel: 'FA', htmlLang: 'fa', direction: 'rtl' },
  ],
};

beforeEach(() => {
  navigation.replace.mockClear();
  sessionStorage.clear();
  window.history.replaceState({}, '', '/it/docs?model=example#quickstart');
});

test('language options do not expose the cn route alias as an HTML language tag', () => {
  render(
    <AppLocaleProvider
      initialLocale="cn"
      initialMessages={testMessages.zh}
      publication={{
        defaultLocale: 'cn',
        locales: [
          {
            code: 'cn',
            label: '简体中文',
            shortLabel: '简中',
            htmlLang: 'zh-CN',
            direction: 'ltr',
          },
        ],
      }}
    >
      <LanguageSelect />
    </AppLocaleProvider>,
  );
  expect(screen.getByRole('option', { name: '简体中文' })).toHaveAttribute('lang', 'zh-CN');
  expect(screen.getByRole('combobox')).toHaveValue('cn');
});

test('CMS-only languages control provider options and navigation without a local message loader', () => {
  render(
    <AppLocaleProvider
      initialLocale="it"
      initialMessages={testMessages.en}
      publication={publication}
    >
      <LanguageSelect />
    </AppLocaleProvider>,
  );
  expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
    'Italiano',
    'فارسی',
  ]);
  expect(screen.getByRole('combobox')).toHaveValue('it');
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'fa' } });
  expect(navigation.replace).toHaveBeenCalledExactlyOnceWith('/fa/docs?model=example#quickstart', {
    scroll: false,
  });
  expect(screen.queryByRole('option', { name: 'English' })).not.toBeInTheDocument();
});

function DirectionProbe() {
  const direction = useDirection();
  const { setLocale } = useLocaleSwitch();
  return (
    <>
      <output aria-label="Direction">{direction}</output>
      <button onClick={() => setLocale('en')}>Unavailable English</button>
    </>
  );
}

test('runtime language direction and inactive-locale guards use the supplied publication', () => {
  render(
    <AppLocaleProvider
      initialLocale="fa"
      initialMessages={testMessages.en}
      publication={publication}
    >
      <LanguageSelect />
      <DirectionProbe />
    </AppLocaleProvider>,
  );
  expect(screen.getByLabelText('Direction')).toHaveTextContent('rtl');
  fireEvent.click(screen.getByRole('button', { name: 'Unavailable English' }));
  expect(navigation.replace).not.toHaveBeenCalled();
});
