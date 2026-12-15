import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { TeamReports } from '../team-reports';

test('project CSV exports only matching rows and keeps unrounded micro amounts, zeroes and spreadsheet escaping', async () => {
  const downloads: Blob[] = [];
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    if (blob instanceof Blob) downloads.push(blob);
    return 'blob:test';
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const user = userEvent.setup();
  render(
    <ConsoleTestProvider>
      <TeamReports
        projects={[
          {
            id: 'a',
            project: '=SUM(A1)',
            center: 'East',
            tokens: '0',
            requests: '1',
            chargeMicro: '10001',
          },
          {
            id: 'b',
            project: 'Batch',
            center: 'West',
            tokens: null,
            requests: null,
            chargeMicro: null,
          },
        ]}
      />
    </ConsoleTestProvider>,
  );
  await user.click(screen.getByRole('button', { name: 'Project costs' }));
  const table = within(screen.getByRole('table', { name: 'Project costs' }));
  expect(table.getByText('0')).toBeVisible();
  expect(within(table.getByRole('row', { name: /Batch/ })).getAllByText('-')).toHaveLength(3);
  await user.click(screen.getByRole('combobox', { name: 'Cost center' }));
  await user.click(await screen.findByRole('option', { name: 'East' }));
  expect(table.queryByText('Batch')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Export CSV' }));
  expect(downloads).toHaveLength(1);
  expect(await downloads[0].text()).toContain("\r\n'=SUM(A1),East,1,0,1.0001,10001\r\n");
  expect(await downloads[0].text()).not.toContain('Batch');
});

test('audit search isolates the target and reset restores events without inventing missing IPs', () => {
  render(
    <ConsoleTestProvider>
      <TeamReports
        events={['alpha', 'beta'].map((target) => ({
          id: target,
          target,
          createdAt: '2026-12-01T00:00:00Z',
          action: 'archive',
          actor: 'Editor',
          sourceIp: null,
        }))}
      />
    </ConsoleTestProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Audit log' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'BETA' } });
  const table = within(screen.getByRole('table', { name: 'Audit log' }));
  expect(table.getByText('beta')).toBeVisible();
  expect(table.getByText('-')).toBeVisible();
  expect(table.queryByText('alpha')).toBeNull();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'gamma' } });
  expect(table.getByRole('cell', { name: 'No matching records' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
  expect(table.getByText('alpha')).toBeVisible();
});
