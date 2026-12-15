import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { AccountQueryProvider } from '../../../../lib/query';
import type { CoreAnalyticsData, RequestRecord } from '../core-analytics-contract';
import { CoreAnalyticsPage } from '../core-analytics-page';

function makeRecord(index: number): RequestRecord {
  return {
    id: String(index),
    requestId: `req-${index}`,
    model: index % 2 === 0 ? 'anthropic/claude-sonnet-4' : 'openai/gpt-4o',
    chargeMicro: '1000',
    inputTokens: '10',
    outputTokens: '5',
    durationMs: 120,
    createdAt: '2026-11-10T05:00:00Z',
  };
}

const sampleRecords = Array.from({ length: 12 }, (_, idx) => makeRecord(idx + 1));

const data: CoreAnalyticsData = {
  query: { from: '2026-11-07T00:00:00Z', to: '2026-11-14T00:00:00Z', page: 1, size: 20 },
  totals: { requests: '12', chargeMicro: '12000' },
  trend: {
    ok: true,
    data: {
      range: { from: '2026-11-07T00:00:00Z', to: '2026-11-14T00:00:00Z' },
      tokens: '180',
      series: [
        {
          start: '2026-11-10T00:00:00.000Z',
          tokens: '180',
          requests: '12',
          chargeMicro: '12000',
        },
      ],
      models: [
        { model: 'anthropic/claude-sonnet-4', requests: '6', tokens: '90', chargeMicro: '8000' },
        { model: 'openai/gpt-4o', requests: '6', tokens: '90', chargeMicro: '4000' },
      ],
    },
  },
  items: sampleRecords,
  total: '12',
};

function renderPage(
  page: 'dashboard' | 'usage',
  overrideData: CoreAnalyticsData = data,
  initialModel?: string,
) {
  return render(
    <ConsoleTestProvider>
      <AccountQueryProvider
        source={{
          getIdentity: () => ({ status: 'authenticated', owner: { id: '42' }, revision: 0 }),
          subscribe: () => () => {},
        }}
      >
        <CoreAnalyticsPage
          page={page}
          initialModel={initialModel}
          initial={{
            owner: { id: '42' },
            result: { ok: true, data: overrideData },
            query: overrideData.query,
            dataUpdatedAt: Date.now(),
          }}
        />
      </AccountQueryProvider>
    </ConsoleTestProvider>,
  );
}

afterEach(() => vi.unstubAllEnvs());

test.each(['dashboard', 'usage'] as const)(
  '%s shows the overview range on the browser-local calendar day',
  (page) => {
    vi.stubEnv('TZ', 'America/New_York');
    const { container } = renderPage(page);
    const rangeStarts = container.querySelectorAll('time[datetime="2026-11-07T00:00:00Z"]');
    expect(rangeStarts.length).toBeGreaterThan(0);
    for (const start of rangeStarts) expect(start).toHaveTextContent('11/06/2026 19:00');
    expect(screen.queryByText('UTC')).not.toBeInTheDocument();
  },
);

test('Dashboard renders segmented DateRangeSelect without Refresh, compact top models links, and top 8 recent records', () => {
  renderPage('dashboard');
  const region = within(screen.getByRole('region', { name: 'Dashboard' }));
  expect(region.getByRole('group', { name: 'Date range' })).toBeInTheDocument();
  expect(region.getByRole('button', { name: '7D' })).toHaveAttribute('aria-pressed', 'true');
  expect(region.getByRole('button', { name: '30D' })).toHaveAttribute('aria-pressed', 'false');
  expect(region.queryAllByRole('button', { name: 'Refresh' })).toHaveLength(0);
  const detail = new URL(
    region.getByRole('link', { name: 'View all usage →' }).getAttribute('href') ?? '',
    'https://client.example',
  );
  expect(detail.pathname).toBe('/console/usage');
  expect(detail.searchParams.get('from')).toBe(data.query.from);
  expect(detail.searchParams.get('to')).toBe(data.query.to);
  expect(region.getByText(/≈ \$0\.0120 USD/)).toBeInTheDocument();
  expect(region.getByText(/1\.2000/)).toBeInTheDocument();
  const kpiList = region.getAllByRole('definition');
  expect(kpiList).toHaveLength(3);
  expect(region.getByText('Active models · 2')).toBeVisible();

  const modelsRegion = within(screen.getByRole('region', { name: 'Usage by model' }));
  const byModel = new URL(
    modelsRegion.getByRole('link', { name: 'anthropic/claude-sonnet-4' }).getAttribute('href') ??
      '',
    'https://client.example',
  );
  expect(byModel.searchParams.get('model')).toBe('anthropic/claude-sonnet-4');
  expect(byModel.searchParams.get('from')).toBe(data.query.from);
  expect(byModel.searchParams.get('to')).toBe(data.query.to);

  const table = region.getByRole('table', { name: 'Consumption records' });
  expect(within(table).getAllByRole('row')).toHaveLength(9);
});

test('dashboard uses the overview count and amount when the detailed log period totals differ', () => {
  if (!data.trend.ok) throw new Error('Expected recorded fixture');
  renderPage('dashboard', {
    ...data,
    totals: { requests: '12', chargeMicro: '12000' },
    trend: {
      ok: true,
      data: { ...data.trend.data, totals: { requests: '8', chargeMicro: '8000' } },
    },
  });
  const metrics = within(screen.getByRole('region', { name: 'Dashboard' })).getAllByRole(
    'definition',
  );
  expect(metrics[0]).toHaveTextContent('8');
  expect(metrics[2]).toHaveTextContent('0.8000');
  expect(metrics[2]).not.toHaveTextContent('1.2000');
});

test.each([
  [
    'the selected range has no totals',
    { ok: true, data: { range: null, totals: null, tokens: null, series: [] } },
  ],
  ['the overview request times out', { ok: false, error: { kind: 'timeout' } }],
] satisfies [string, CoreAnalyticsData['trend']][])(
  'dashboard does not claim zero spend when %s',
  (_, trend) => {
    renderPage('dashboard', { ...data, trend });
    const dashboard = within(screen.getByRole('region', { name: 'Dashboard' }));
    const spend = dashboard.getByText('Recorded spend', { exact: true, selector: 'dt' });
    const summary = spend.closest('dl');
    if (!summary) throw new Error('Expected the dashboard summary');
    expect(spend.nextElementSibling?.textContent).toBe('-');
    expect(within(summary).getAllByText('-', { exact: true })).toHaveLength(3);
  },
);

test('Usage page renders reconciliation controls, filters, summary strip, and tabs with record drawer and export dialog', async () => {
  renderPage(
    'usage',
    { ...data, query: { ...data.query, model: 'openai/gpt-4o' } },
    'openai/gpt-4o',
  );
  const region = within(screen.getByRole('region', { name: 'Usage & activity' }));
  expect(region.getByRole('button', { name: 'Refresh' })).toBeEnabled();
  expect(region.getByRole('button', { name: 'Export CSV' })).toBeEnabled();
  expect(region.queryByRole('group', { name: 'Time zone' })).not.toBeInTheDocument();
  expect(region.queryByRole('button', { name: 'UTC' })).not.toBeInTheDocument();
  expect(region.getByLabelText('Model')).toHaveValue('openai/gpt-4o');

  fireEvent.change(region.getByLabelText('Filter page by request ID'), {
    target: { value: 'req-11' },
  });
  const table = region.getByRole('table', { name: 'Consumption records' });
  expect(within(table).getByText('req-11')).toBeInTheDocument();
  expect(within(table).queryByText('req-1')).not.toBeInTheDocument();

  fireEvent.click(within(table).getByRole('button', { name: 'Details' }));
  const drawer = await screen.findByRole('dialog', { name: 'Token usage record details' });
  expect(within(drawer).getByText('req-11')).toBeInTheDocument();
  fireEvent.click(within(drawer).getByRole('button', { name: 'Close dialog' }));
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: 'Token usage record details' })).toBeNull(),
  );

  fireEvent.click(region.getByRole('tab', { name: 'Trends & breakdown' }));
  const breakdownRegion = within(await region.findByRole('region', { name: 'Usage by model' }));
  const breakdownTable = breakdownRegion.getByRole('table', { name: 'Usage by model' });
  expect(breakdownTable).toBeInTheDocument();
  expect(
    within(breakdownTable).getByRole('rowheader', { name: 'Matched total (12)' }),
  ).toBeInTheDocument();
  expect(within(breakdownTable).getByText('100.0%')).toBeInTheDocument();

  fireEvent.click(region.getAllByRole('button', { name: 'Export CSV' })[0]);
  expect(
    await screen.findByRole('dialog', { name: 'Export reconciliation data' }),
  ).toBeInTheDocument();
});

test('Usage keeps the spend summary above the table and lists only individual requests', () => {
  renderPage('usage');
  const region = within(screen.getByRole('region', { name: 'Usage & activity' }));
  expect(region.getAllByText(/1\.2000/).length).toBeGreaterThan(0);

  const table = region.getByRole('table', { name: 'Consumption records' });
  expect(
    within(table)
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent),
  ).toEqual([
    'Local time',
    'Model',
    'Input tokens',
    'Output tokens',
    'Total tokens',
    'Recorded spend',
    'Duration',
    'Request ID',
    'Details',
  ]);
  expect(within(table).getAllByRole('button', { name: 'Details' })).toHaveLength(12);
  expect(within(table).getAllByRole('row')).toHaveLength(13);
  expect(within(table).queryByText(/1\.2000/)).not.toBeInTheDocument();
});

test('Filtering the request list to no matches explains the empty result without a matched total', () => {
  renderPage('usage');
  fireEvent.change(screen.getByLabelText('Filter page by request ID'), {
    target: { value: 'not-in-this-page' },
  });
  const table = within(screen.getByRole('table', { name: 'Consumption records' }));
  expect(table.getByRole('cell', { name: 'No matching records' })).toBeVisible();
  expect(table.getAllByRole('row')).toHaveLength(2);
});

test('Usage page model drill-down switches back to logs tab and applies model filter', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(() =>
    Promise.resolve(
      Response.json({
        ok: true,
        data: {
          ...data,
          query: { ...data.query, model: 'anthropic/claude-sonnet-4', page: 1 },
        },
      }),
    ),
  );
  vi.stubGlobal('fetch', fetcher);

  renderPage('usage');
  const region = within(screen.getByRole('region', { name: 'Usage & activity' }));
  fireEvent.click(region.getByRole('tab', { name: 'Trends & breakdown' }));
  const breakdownRegion = within(await region.findByRole('region', { name: 'Usage by model' }));
  const viewButtons = breakdownRegion.getAllByRole('button', { name: 'View records' });
  fireEvent.click(viewButtons[0]);

  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  expect(region.getByLabelText('Model')).toHaveValue('anthropic/claude-sonnet-4');
  expect(region.getByRole('tab', { name: 'Token usage records' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await waitFor(() =>
    expect(region.getByRole('table', { name: 'Consumption records' })).toBeInTheDocument(),
  );

  fireEvent.click(region.getByRole('button', { name: 'Reset' }));
  await waitFor(() => expect(region.getByLabelText('Model')).toHaveValue(''));
  expect(region.getByRole('button', { name: 'Reset' })).toBeDisabled();
  expect(region.getByText('req-1')).toBeInTheDocument();

  vi.unstubAllGlobals();
});

test.each(['dashboard', 'usage'] as const)(
  '%s does not label a single page as the full range or guess request status',
  (page) => {
    renderPage(page, { ...data, items: [makeRecord(1)] });
    const metrics = screen.getAllByRole('definition');
    expect(metrics[1]).toHaveTextContent('180');
    expect(metrics[1].parentElement).not.toHaveTextContent(/10 in|5 out/);
    const table = within(screen.getByRole('table', { name: 'Consumption records' }));
    expect(table.queryByText('Completed')).not.toBeInTheDocument();
    expect(table.queryByText(/UTC/)).not.toBeInTheDocument();
    expect(table.getByRole('button', { name: 'Details' })).toBeEnabled();
  },
);

test('usage filtering submits the typed model explicitly without applying the previous value on blur', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({
      ok: true,
      data: { ...data, query: { ...data.query, model: 'openai/gpt-4o' } },
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  try {
    renderPage('usage');
    const model = screen.getByLabelText('Model');
    fireEvent.change(model, { target: { value: 'openai/gpt-4' } });
    fireEvent.change(model, { target: { value: 'openai/gpt-4o' } });
    fireEvent.blur(model);
    expect(fetcher).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    const [[input]] = fetcher.mock.calls;
    expect(
      new URL(
        input instanceof Request ? input.url : input,
        'https://client.example',
      ).searchParams.get('model'),
    ).toBe('openai/gpt-4o');
  } finally {
    vi.unstubAllGlobals();
  }
});

test('diagnostics can isolate a request and open its details without guessing a result from a charge', async () => {
  renderPage('usage');
  fireEvent.click(screen.getByRole('tab', { name: 'Request diagnostics' }));
  const panel = within(screen.getByRole('tabpanel', { name: 'Request diagnostics' }));
  fireEvent.change(panel.getByRole('searchbox'), { target: { value: 'req-12' } });
  const row = panel.getByRole('row', { name: /req-12/ });
  expect(panel.queryByText('req-11')).toBeNull();
  expect(within(row).getByText('120 ms')).toBeVisible();
  expect(within(row).queryByText('Success')).toBeNull();
  fireEvent.click(within(row).getByRole('button', { name: 'Details' }));
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByText('req-12')).toBeVisible();
  expect(dialog.getByText('Error code').nextElementSibling).toHaveTextContent(/^-$/);
});

test('request diagnostics offers only request history and model views', () => {
  renderPage('usage');
  fireEvent.click(screen.getByRole('tab', { name: 'Request diagnostics' }));
  const views = within(screen.getByRole('group', { name: 'Request diagnostics' }));
  expect(views.getByRole('button', { name: 'Request history' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(views.getByRole('button', { name: 'Model' })).toHaveAttribute('aria-pressed', 'false');
  expect(views.getAllByRole('button')).toHaveLength(2);
});

test('model diagnostics drill into only the selected group and reset to all records on this page', () => {
  renderPage('usage');
  fireEvent.click(screen.getByRole('tab', { name: 'Request diagnostics' }));
  const panel = within(screen.getByRole('tabpanel', { name: 'Request diagnostics' }));
  fireEvent.click(panel.getByRole('button', { name: 'Model' }));
  const group = within(panel.getByRole('row', { name: /openai/ }));
  expect(group.getByText('6')).toBeVisible();
  expect(group.getByText('0.6000')).toBeVisible();
  fireEvent.click(group.getByRole('button', { name: 'View records' }));
  expect(panel.getByText('req-11')).toBeVisible();
  expect(panel.queryByText('req-12')).toBeNull();
  fireEvent.click(panel.getByRole('button', { name: 'Reset' }));
  expect(panel.getByText('req-12')).toBeVisible();
});
