import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { expect, test, vi } from 'vitest';
import { selectClientMessages } from '../../../../i18n/client-message-scope';
import { testMessages } from '../../../../i18n/testing/messages';
import Loading from '../loading';

const navigation = vi.hoisted(() => ({ pathname: '' }));
vi.mock('../../../../lib/navigation', () => ({
  usePathname: () => navigation.pathname,
}));

const id = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';

function renderLoading(pathname: string) {
  navigation.pathname = pathname;
  const messages = testMessages.en;
  render(
    <NextIntlClientProvider
      locale="en"
      messages={{
        ...selectClientMessages(messages, 'root'),
        ...selectClientMessages(messages, 'console'),
      }}
    >
      <Loading />
    </NextIntlClientProvider>,
  );
}

test.each([
  ['/console/teams', 'Team management'],
  ['/console/support', 'Support'],
  ['/console/support/new', 'Support'],
  [`/console/support/manage/${id}`, 'Manage tickets'],
  [`/console/recharges/${id}`, 'Order details'],
  ['/', 'Console'],
] as const)(
  'loading %s uses the destination heading %s without analytics placeholders',
  (pathname, heading) => {
    renderLoading(pathname);
    expect(screen.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Reported token trend' })).not.toBeInTheDocument();
  },
);

test('the wallet skeleton shows the same single balance as the ready wallet', () => {
  renderLoading('/console/billing');
  expect(screen.getByText('Balance', { exact: true })).toBeVisible();
  expect(screen.queryByText('Reserved credits', { exact: true })).not.toBeInTheDocument();
  expect(screen.queryByText('Available credits', { exact: true })).not.toBeInTheDocument();
});
