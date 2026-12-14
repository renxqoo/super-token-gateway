import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../i18n/testing/console-provider';
import { ConsoleShell } from '../console-shell';

vi.mock('../../../lib/navigation', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  usePathname: () => '/console',
}));

vi.mock('../../auth/auth-account-menu', () => ({
  AuthAccountMenu: () => null,
}));

test('the collapsed console sidebar retains the external documentation alias for its active language', () => {
  render(
    <ConsoleTestProvider initialLocale="zh">
      <ConsoleShell>{null}</ConsoleShell>
    </ConsoleTestProvider>,
  );
  fireEvent.click(within(screen.getByRole('banner')).getByRole('button', { name: '收起侧栏' }));
  const docs = within(screen.getByRole('navigation')).getByRole('link', { name: '开发文档' });
  expect(docs).toHaveAttribute('href', 'https://docs.oneaster.ai/cn');
});

test('grouped console navigation keeps teams immediately before support and renders the workspace slots', () => {
  render(
    <ConsoleTestProvider initialLocale="en">
      <ConsoleShell
        headerWorkspace={<span>Workspace slot</span>}
        sidebarHeader={(collapsed) => <div>{collapsed ? 'Compact' : 'Expanded'}</div>}
      >
        <div>Body</div>
      </ConsoleShell>
    </ConsoleTestProvider>,
  );

  const nav = screen.getByRole('navigation', { name: 'Workspace navigation' });
  const linkTexts = within(nav)
    .getAllByRole('link')
    .map((link) => link.textContent);
  expect(linkTexts).toEqual([
    'Overview',
    'Usage',
    'API keys',
    'Routing',
    'Billing',
    'Alerts',
    'Team workspaces',
    'Support',
    'Model library',
    'Documentation',
  ]);
  expect(screen.getByText('Workspace slot')).toBeVisible();
  expect(screen.getByText('Expanded')).toBeVisible();
});
