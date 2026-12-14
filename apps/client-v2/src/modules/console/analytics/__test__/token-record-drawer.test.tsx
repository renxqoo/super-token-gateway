import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { copyText } from '../../../../lib/copy-text';
import type { RequestRecord } from '../core-analytics-contract';
import { TokenRecordDrawer } from '../token-record-drawer';

vi.mock('../../../../lib/copy-text', () => ({ copyText: vi.fn() }));

afterEach(() => vi.unstubAllEnvs());

const record: RequestRecord = {
  id: '9001',
  requestId: 'req-abc-123',
  model: 'anthropic/claude-sonnet-4',
  chargeMicro: '12345',
  inputTokens: '100',
  outputTokens: '50',
  durationMs: 420,
  createdAt: '2026-10-21T18:14:00.000Z',
};

test('the drawer displays one local timestamp with charge details, copying, and support actions', async () => {
  vi.stubEnv('TZ', 'Asia/Shanghai');
  vi.mocked(copyText).mockResolvedValue(true);
  const onClose = vi.fn();

  render(
    <ConsoleTestProvider>
      <TokenRecordDrawer record={record} onClose={onClose} />
    </ConsoleTestProvider>,
  );

  const dialog = screen.getByRole('dialog', { name: 'Token usage record details' });
  expect(within(dialog).getByText('9001')).toBeInTheDocument();
  expect(within(dialog).getByText('req-abc-123')).toBeInTheDocument();
  expect(within(dialog).queryByText('UTC time')).not.toBeInTheDocument();
  expect(within(dialog).getAllByRole('time')).toHaveLength(1);
  expect(within(dialog).getByText('10/22/2026 02:14:00')).toBeInTheDocument();
  expect(within(dialog).getByText('anthropic/claude-sonnet-4')).toBeInTheDocument();
  expect(within(dialog).getByText('420 ms')).toBeInTheDocument();
  expect(within(dialog).getByText('100')).toBeInTheDocument();
  expect(within(dialog).getByText('50')).toBeInTheDocument();
  expect(within(dialog).getByText('150')).toBeInTheDocument();
  expect(within(dialog).getByText(/1\.2345/)).toBeInTheDocument();
  expect(within(dialog).getByText('Micro credits: 12345')).toBeInTheDocument();
  expect(within(dialog).getByText('≈ $0.0123 USD')).toBeInTheDocument();

  expect(within(dialog).getByRole('link', { name: 'Open support ticket' })).toHaveAttribute(
    'href',
    '/console/support/new?requestId=req-abc-123',
  );

  fireEvent.click(within(dialog).getByRole('button', { name: 'Copy summary' }));
  await waitFor(() => expect(copyText).toHaveBeenCalledOnce());
  expect(vi.mocked(copyText).mock.calls[0]?.[0]).toContain('Record ID: 9001');
  expect(vi.mocked(copyText).mock.calls[0]?.[0]).toContain('Request ID: req-abc-123');
  expect(vi.mocked(copyText).mock.calls[0]?.[0]).toContain('Total tokens: 150');
  expect(vi.mocked(copyText).mock.calls[0]?.[0]).toContain('1.2345 Credits (12345 micro)');
  await waitFor(() =>
    expect(screen.getByText('Reconciliation summary copied')).toBeInTheDocument(),
  );

  fireEvent.click(within(dialog).getByRole('button', { name: 'Request ID: req-abc-123' }));
  await waitFor(() => expect(copyText).toHaveBeenLastCalledWith('req-abc-123'));
  expect(await screen.findByText('Copied')).toBeVisible();
  vi.mocked(copyText).mockResolvedValueOnce(false);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Copy summary' }));
  expect(await screen.findByText(/copy failed|could not copy|failed to copy/i)).toBeVisible();
});

test('the copied reconciliation timestamp uses the current language, local date and numeric offset', async () => {
  vi.stubEnv('TZ', 'Asia/Shanghai');
  vi.mocked(copyText).mockClear().mockResolvedValue(true);
  render(
    <ConsoleTestProvider initialLocale="zh">
      <TokenRecordDrawer record={record} onClose={vi.fn()} />
    </ConsoleTestProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: '复制对账摘要' }));
  await waitFor(() => expect(copyText).toHaveBeenCalledOnce());
  const timeLine = vi
    .mocked(copyText)
    .mock.calls[0]?.[0].split('\n')
    .find((line) => line.startsWith('本地时间'));
  expect(timeLine).toContain('2026/10/22');
  expect(timeLine).toContain('02:14:00');
  expect(timeLine).toContain('GMT+08:00');
});

test('TokenRecordDrawer handles null fields and 1-micro precision cleanly', () => {
  render(
    <ConsoleTestProvider>
      <TokenRecordDrawer
        record={{
          id: '1',
          requestId: null,
          model: null,
          chargeMicro: '1',
          inputTokens: null,
          outputTokens: null,
          durationMs: null,
          createdAt: null,
        }}
        onClose={vi.fn()}
      />
    </ConsoleTestProvider>,
  );

  const dialog = screen.getByRole('dialog', { name: 'Token usage record details' });
  expect(within(dialog).getByText(/0\.0001/)).toBeInTheDocument();
  expect(within(dialog).getByText('Micro credits: 1')).toBeInTheDocument();
  expect(within(dialog).getAllByText('-').length).toBeGreaterThanOrEqual(7);
  expect(within(dialog).getByRole('link', { name: 'Open support ticket' })).toHaveAttribute(
    'href',
    '/console/support/new',
  );
});

test('TokenRecordDrawer URL-encodes special characters in requestId support link', () => {
  render(
    <ConsoleTestProvider>
      <TokenRecordDrawer
        record={{ ...record, requestId: 'req/special?id=1&ok=true' }}
        onClose={vi.fn()}
      />
    </ConsoleTestProvider>,
  );
  const dialog = screen.getByRole('dialog', { name: 'Token usage record details' });
  expect(within(dialog).getByRole('link', { name: 'Open support ticket' })).toHaveAttribute(
    'href',
    '/console/support/new?requestId=req%2Fspecial%3Fid%3D1%26ok%3Dtrue',
  );
});
