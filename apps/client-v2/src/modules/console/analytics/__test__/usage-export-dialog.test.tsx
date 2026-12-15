import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { UsageExportDialog } from '../usage-export-dialog';

const baseQuery = {
  from: '2026-11-01T00:00:00Z',
  to: '2026-11-23T00:00:00Z',
  page: 1,
  size: 20,
  model: 'anthropic/claude-sonnet-4',
};

const models = [
  { model: 'anthropic/claude-sonnet-4', requests: '10', tokens: '1000', chargeMicro: '12345' },
  { model: '=evil-model', requests: '2', tokens: '200', chargeMicro: '1' },
];

afterEach(() => vi.unstubAllEnvs());

test('UsageExportDialog shows preview details, 10,000-row warning, and exports logs or model summary CSV', async () => {
  vi.stubEnv('TZ', 'America/New_York');
  const onOpenChange = vi.fn();
  const onExportLogs = vi.fn((_filename: string, onSuccess: () => void) => {
    onSuccess();
    return Promise.resolve();
  });
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:model-summary');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  let downloadedFilename = '';
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloadedFilename = this.download;
  });

  render(
    <ConsoleTestProvider>
      <UsageExportDialog
        open
        onOpenChange={onOpenChange}
        query={baseQuery}
        trendRange={{ from: '2026-11-01T01:00:00Z', to: '2026-11-22T23:00:00Z' }}
        totals={{ requests: '10001', chargeMicro: '12346' }}
        models={models}
        pendingExport={false}
        onExportLogs={onExportLogs}
      />
    </ConsoleTestProvider>,
  );

  const dialog = screen.getByRole('dialog', { name: 'Export reconciliation data' });
  expect(within(dialog).queryByText('Time zone')).not.toBeInTheDocument();
  expect(within(dialog).queryByText('UTC')).not.toBeInTheDocument();
  expect(within(dialog).getByText('anthropic/claude-sonnet-4')).toBeInTheDocument();
  expect(within(dialog).getByText('10,001')).toBeInTheDocument();
  expect(within(dialog).getByText(/1\.2346/)).toBeInTheDocument();
  expect(within(dialog).getByRole('alert')).toHaveTextContent(
    'Matches exceed the 10,000-row export limit',
  );

  fireEvent.click(within(dialog).getByRole('button', { name: 'Download CSV' }));
  await waitFor(() => expect(onExportLogs).toHaveBeenCalledOnce());
  expect(onExportLogs.mock.calls[0]?.[0]).toMatch(
    /^oneaster_personal_token-records_\d{8}-\d{8}_local\.csv$/,
  );
  expect(onOpenChange).toHaveBeenCalledWith(false);

  fireEvent.click(within(dialog).getByLabelText('Model summary statement (CSV)'));
  expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
  expect(within(dialog).getByText('10/31/2026 21:00')).toBeInTheDocument();
  expect(within(dialog).getByText('11/22/2026 18:00')).toBeInTheDocument();
  expect(within(dialog).queryByText('UTC')).not.toBeInTheDocument();
  expect(within(dialog).getByText('2')).toBeInTheDocument();

  fireEvent.click(within(dialog).getByRole('button', { name: 'Download CSV' }));
  expect(create).toHaveBeenCalledOnce();
  expect(click).toHaveBeenCalledOnce();
  expect(downloadedFilename).toMatch(/^oneaster_personal_by-model_\d{8}-\d{8}_utc\.csv$/);
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:model-summary');
  expect(await screen.findAllByText('CSV exported')).toHaveLength(2);
});

test('UsageExportDialog disables model summary option when no models exist and omits warning below 10,000 rows', () => {
  render(
    <ConsoleTestProvider>
      <UsageExportDialog
        open
        onOpenChange={vi.fn()}
        query={{ ...baseQuery, model: undefined }}
        totals={{ requests: '10000', chargeMicro: '1' }}
        models={[]}
        pendingExport={false}
        onExportLogs={vi.fn()}
      />
    </ConsoleTestProvider>,
  );

  const dialog = screen.getByRole('dialog', { name: 'Export reconciliation data' });
  expect(within(dialog).getByLabelText('Model summary statement (CSV)')).toBeDisabled();
  expect(within(dialog).getByText('All')).toBeInTheDocument();
  expect(within(dialog).getByText(/0\.0001/)).toBeInTheDocument();
  expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
});
