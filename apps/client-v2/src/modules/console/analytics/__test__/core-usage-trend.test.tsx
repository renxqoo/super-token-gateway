import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { CoreUsageTrend } from '../core-usage-trend';
import type { UsageBucket } from '../core-analytics-contract';

const tooltip = vi.hoisted(() => ({
  active: true,
  overrideLabel: false,
  label: undefined as unknown,
}));

beforeEach(() => vi.stubEnv('TZ', 'Asia/Shanghai'));
afterEach(() => vi.unstubAllEnvs());

vi.mock('recharts', async () => {
  const { cloneElement, createContext, useContext } = await import('react');
  interface Point {
    date: string;
    original: unknown;
  }
  const Points = createContext<Point[]>([]);
  return {
    ResponsiveContainer: ({ children }: { children: ReactNode }) => children,
    AreaChart: ({ data, children }: { data: Point[]; children: ReactNode }) => (
      <Points value={data}>{children}</Points>
    ),
    XAxis: ({ tickFormatter }: { tickFormatter?: (value: unknown) => string }) => {
      const [point] = useContext(Points);
      return <span data-testid="date-tick">{tickFormatter?.(point.date) ?? point.date}</span>;
    },
    Tooltip: ({
      content,
    }: {
      content: ReactElement<{
        active: boolean;
        label: unknown;
        payload: { payload: Point }[];
      }>;
    }) => {
      const [point] = useContext(Points);
      return cloneElement(content, {
        active: tooltip.active,
        label: tooltip.overrideLabel ? tooltip.label : point.date,
        payload: [{ payload: point }],
      });
    },
    CartesianGrid: () => null,
    YAxis: () => null,
    Area: () => null,
  };
});

const bucket: UsageBucket = {
  start: '2026-10-21T00:00:00Z',
  tokens: '9007199254740993',
};

function TrendView({ series }: { series: UsageBucket[] }) {
  return (
    <CoreUsageTrend
      trend={{ ok: true, data: { range: null, tokens: '9007199254740993', series } }}
      onRetry={vi.fn()}
    />
  );
}

test('Token chart dates use the local day when an instant crosses UTC midnight', () => {
  const { container } = render(
    <ConsoleTestProvider initialLocale="de">
      <TrendView series={[{ ...bucket, start: '2026-10-21T00:30:00+08:00' }]} />
    </ConsoleTestProvider>,
  );
  expect(container.querySelector('time')).toHaveTextContent('21.10.2026 00:30');
  expect(screen.getByTestId('date-tick')).toHaveTextContent('21. Okt.');
  expect(screen.getByText(/9\.007\.199\.254\.740\.993/)).toBeVisible();
});

test('the first and last partial day shows the actual local interval covered by the gateway bucket', () => {
  vi.stubEnv('TZ', 'America/New_York');
  render(
    <ConsoleTestProvider>
      <CoreUsageTrend
        trend={{
          ok: true,
          data: {
            range: { from: '2026-11-02T14:00:00Z', to: '2026-11-02T23:00:00Z' },
            tokens: '12',
            series: [{ start: '2026-11-02T00:00:00Z', tokens: '12' }],
          },
        }}
        onRetry={vi.fn()}
      />
    </ConsoleTestProvider>,
  );
  expect(screen.getByTestId('date-tick')).toHaveTextContent('Nov 2');
  const tooltipTimes = screen.getByRole('img').querySelectorAll('time');
  expect(Array.from(tooltipTimes, (time) => time.textContent)).toEqual([
    '11/02/2026 09:00',
    '11/02/2026 18:00',
  ]);
});

test('a non-string tooltip label cannot become a date', () => {
  tooltip.overrideLabel = true;
  tooltip.label = 123;
  try {
    const { container } = render(
      <ConsoleTestProvider>
        <TrendView series={[bucket]} />
      </ConsoleTestProvider>,
    );
    expect(container.querySelector('time')).toBeNull();
    expect(screen.getByText(/9,007,199,254,740,993/)).toBeVisible();
  } finally {
    tooltip.overrideLabel = false;
    tooltip.label = undefined;
  }
});

test('an inactive Token tooltip does not show private counts or a date', () => {
  tooltip.active = false;
  try {
    const { container } = render(
      <ConsoleTestProvider initialLocale="de">
        <TrendView series={[bucket]} />
      </ConsoleTestProvider>,
    );
    expect(container.querySelector('time')).toBeNull();
    expect(screen.queryByText(/9\.007\.199\.254\.740\.993/)).not.toBeInTheDocument();
  } finally {
    tooltip.active = true;
  }
});

test('invalid Token bucket dates leave the axis and tooltip date empty', () => {
  const { container } = render(
    <ConsoleTestProvider initialLocale="de">
      <TrendView series={[{ ...bucket, start: 'not-a-date' }]} />
    </ConsoleTestProvider>,
  );
  expect(screen.getByTestId('date-tick')).toBeEmptyDOMElement();
  expect(container.querySelector('time')).toBeNull();
  expect(screen.getByText(/9\.007\.199\.254\.740\.993/)).toBeVisible();
});

test('empty Token aggregation shows an explanation without an empty chart', () => {
  render(
    <ConsoleTestProvider>
      <CoreUsageTrend
        trend={{
          ok: true,
          data: {
            range: { from: '2026-10-21T00:00:00Z', to: '2026-10-22T00:00:00Z' },
            tokens: null,
            series: [],
          },
        }}
        onRetry={vi.fn()}
      />
    </ConsoleTestProvider>,
  );
  expect(screen.getByRole('status')).toBeVisible();
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
});

test('failed Token aggregation shows a retry instead of claiming no matching records', () => {
  const retry = vi.fn();
  render(
    <ConsoleTestProvider>
      <CoreUsageTrend trend={{ ok: false, error: { kind: 'timeout' } }} onRetry={retry} />
    </ConsoleTestProvider>,
  );
  expect(screen.getByRole('alert')).toBeVisible();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(retry).toHaveBeenCalledOnce();
});

test('Spend toggle renders 4-decimal credits and request counts when chargeMicro is available in the local time zone', () => {
  const { container } = render(
    <ConsoleTestProvider>
      <TrendView
        series={[
          {
            start: '2026-10-21T18:00:00Z',
            tokens: '500',
            requests: '12',
            chargeMicro: '1',
          },
        ]}
      />
    </ConsoleTestProvider>,
  );

  expect(screen.getByTestId('date-tick')).toHaveTextContent('Oct 22');
  expect(container.querySelector('time')).toHaveTextContent('10/22/2026 02:00');

  fireEvent.click(screen.getByRole('button', { name: 'Spend' }));
  expect(screen.getByText(/0\.0001/)).toBeVisible();
  expect(screen.getByText(/Consumption records: 12/)).toBeVisible();
});

test('Spend toggle is hidden when series omits chargeMicro', () => {
  render(
    <ConsoleTestProvider>
      <TrendView series={[bucket]} />
    </ConsoleTestProvider>,
  );
  expect(screen.queryByRole('button', { name: 'Spend' })).not.toBeInTheDocument();
});
