import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { copyText } from '../../../../lib/copy-text';
import type { RequestRecord } from '../core-analytics-contract';
import { computeTotalTokens, CoreRequestTable } from '../core-request-table';

vi.mock('../../../../lib/copy-text', () => ({ copyText: vi.fn() }));

const missing: RequestRecord = {
  id: 'missing-usage',
  createdAt: '2026-10-21T00:00:00Z',
  model: 'test/model',
  requestId: 'actual-native-request',
  chargeMicro: null,
  inputTokens: null,
  outputTokens: null,
  durationMs: null,
};

afterEach(() => vi.unstubAllEnvs());

test('request records distinguish missing values from zero, compute total tokens, and render 4-decimal credits', () => {
  render(
    <ConsoleTestProvider>
      <CoreRequestTable
        items={[
          missing,
          {
            ...missing,
            id: 'zero-usage',
            requestId: null,
            inputTokens: '0',
            outputTokens: '0',
            chargeMicro: '0',
            durationMs: 0,
          },
          {
            ...missing,
            id: 'partial-usage',
            requestId: 'req-partial',
            inputTokens: '10',
            outputTokens: null,
            chargeMicro: '1',
            durationMs: 250,
          },
          {
            ...missing,
            id: 'big-usage',
            requestId: 'req-big',
            inputTokens: '9007199254740993',
            outputTokens: '7',
            chargeMicro: '12345',
            durationMs: 500,
          },
        ]}
      />
    </ConsoleTestProvider>,
  );
  const [, missingRow, zeroRow, partialRow, bigRow] = screen.getAllByRole('row');
  const missingCells = within(missingRow).getAllByRole('cell');
  for (const index of [2, 3, 4, 5, 6]) expect(missingCells[index]).toHaveTextContent(/^-$/);
  expect(missingCells[7]).toHaveTextContent(/^actual-native-request$/);

  const zeroCells = within(zeroRow).getAllByRole('cell');
  expect(zeroCells[2]).toHaveTextContent(/^0$/);
  expect(zeroCells[3]).toHaveTextContent(/^0$/);
  expect(zeroCells[4]).toHaveTextContent(/^0$/);
  expect(zeroCells[5]).toHaveTextContent('0.0000 Credits');
  expect(zeroCells[6]).toHaveTextContent(/^0 ms$/);
  expect(zeroCells[7]).toHaveTextContent(/^-$/);

  const partialCells = within(partialRow).getAllByRole('cell');
  expect(partialCells[2]).toHaveTextContent(/^10$/);
  expect(partialCells[3]).toHaveTextContent(/^-$/);
  expect(partialCells[4]).toHaveTextContent(/^-$/);
  expect(partialCells[5]).toHaveTextContent('0.0001 Credits');

  const bigCells = within(bigRow).getAllByRole('cell');
  expect(bigCells[4]).toHaveTextContent('9,007,199,254,741,000');
  expect(bigCells[5]).toHaveTextContent('1.2345 Credits');
});

test('computeTotalTokens returns exact BigInt sum only when both input and output are present', () => {
  expect(computeTotalTokens(missing)).toBeNull();
  expect(computeTotalTokens({ ...missing, inputTokens: '10', outputTokens: null })).toBeNull();
  expect(computeTotalTokens({ ...missing, inputTokens: null, outputTokens: '5' })).toBeNull();
  expect(computeTotalTokens({ ...missing, inputTokens: '0', outputTokens: '0' })).toBe('0');
  expect(
    computeTotalTokens({
      ...missing,
      inputTokens: '9007199254740993',
      outputTokens: '9007199254740993',
    }),
  ).toBe('18014398509481986');
});

test('table supports local timestamps, model drill-down, request ID copying, and record selection', async () => {
  vi.stubEnv('TZ', 'Asia/Shanghai');
  vi.mocked(copyText).mockResolvedValue(true);
  const onSelectModel = vi.fn();
  const onSelectRecord = vi.fn();
  const record: RequestRecord = {
    ...missing,
    id: 'row-1',
    createdAt: '2026-10-21T18:14:00.000Z',
    inputTokens: '12',
    outputTokens: '8',
    chargeMicro: '100',
  };

  render(
    <ConsoleTestProvider>
      <CoreRequestTable
        items={[record]}
        onSelectModel={onSelectModel}
        onSelectRecord={onSelectRecord}
      />
    </ConsoleTestProvider>,
  );

  const [, row] = screen.getAllByRole('row');
  expect(within(row).getAllByRole('cell')[0]).toHaveTextContent('10/22/2026 02:14:00');

  fireEvent.click(screen.getByRole('button', { name: 'test/model' }));
  expect(onSelectModel).toHaveBeenCalledExactlyOnceWith('test/model');
  expect(onSelectRecord).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Request ID: actual-native-request' }));
  await waitFor(() => expect(copyText).toHaveBeenCalledExactlyOnceWith('actual-native-request'));
  await waitFor(() => expect(screen.getByText('Copied')).toBeInTheDocument());
  expect(onSelectRecord).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Details' }));
  expect(onSelectRecord).toHaveBeenCalledExactlyOnceWith(record);
});

test('table aligns request cells and the empty row with the visible columns', () => {
  const { rerender } = render(
    <ConsoleTestProvider>
      <CoreRequestTable
        items={[
          {
            ...missing,
            id: 'r1',
            inputTokens: '100',
            outputTokens: '25',
            chargeMicro: '10000',
            durationMs: 250,
          },
        ]}
        visibleColumns={{
          input: false,
          output: true,
          totalTokens: false,
          charge: true,
          duration: false,
          requestId: false,
        }}
      />
    </ConsoleTestProvider>,
  );

  expect(screen.queryByRole('columnheader', { name: 'Input tokens' })).not.toBeInTheDocument();
  expect(screen.queryByRole('columnheader', { name: 'Total tokens' })).not.toBeInTheDocument();
  expect(screen.queryByRole('columnheader', { name: 'Duration' })).not.toBeInTheDocument();
  expect(screen.queryByRole('columnheader', { name: 'Request ID' })).not.toBeInTheDocument();
  expect(screen.getAllByRole('columnheader')).toHaveLength(5);

  const cells = screen.getAllByRole('cell');
  expect(cells).toHaveLength(5);
  expect(cells[2]).toHaveTextContent(/^25$/);
  expect(cells[3]).toHaveTextContent('1.0000 Credits');
  expect(within(cells[4]).getByRole('button', { name: 'Details' })).toBeInTheDocument();

  rerender(
    <ConsoleTestProvider>
      <CoreRequestTable
        items={[]}
        visibleColumns={{
          input: false,
          output: false,
          totalTokens: false,
          charge: false,
          duration: false,
          requestId: false,
        }}
      />
    </ConsoleTestProvider>,
  );

  expect(screen.getAllByRole('columnheader')).toHaveLength(3);
  expect(screen.getByRole('cell', { name: 'No matching records' })).toHaveAttribute('colSpan', '3');
});

test('a model exceeding the UTF-8 filter limit is readable without submitting an invalid filter', () => {
  const onSelectModel = vi.fn();
  const tooLong = '模'.repeat(67);
  render(
    <ConsoleTestProvider>
      <CoreRequestTable
        items={[missing, { ...missing, id: 'long', model: tooLong }]}
        onSelectModel={onSelectModel}
      />
    </ConsoleTestProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'test/model' }));
  expect(onSelectModel).toHaveBeenCalledWith('test/model');
  expect(screen.getByText(tooLong)).toBeVisible();
  expect(screen.queryByRole('button', { name: tooLong })).not.toBeInTheDocument();
});
