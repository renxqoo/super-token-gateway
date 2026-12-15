import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { TeamUsageTrendChart } from '../team-usage-trend-chart';

afterEach(() => vi.unstubAllEnvs());

const startIso = '2026-10-29T16:30:00.000Z';
const endIso = '2026-10-30T00:00:00.000Z';
const bucket = {
  start_timestamp: String(Date.parse(startIso) / 1000),
  end_timestamp: String(Date.parse(endIso) / 1000),
  record_count: '1',
  input_tokens: '3',
  output_tokens: '4',
  charged_quota: '100',
};

function setChartDimensions() {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return this.tagName === 'SPAN' ? new DOMRect(0, 0, 32, 12) : new DOMRect(0, 0, 640, 300);
  });
}

test('the team chart labels a partial settlement day with the local date at its actual start', async () => {
  vi.stubEnv('TZ', 'Asia/Singapore');
  setChartDimensions();
  render(
    <ConsoleTestProvider initialLocale="en">
      <TeamUsageTrendChart
        trend={{ ...bucket, granularity: 'day', summary: bucket, series: [bucket] }}
        pending={false}
        error={null}
        onRetry={() => {}}
      />
    </ConsoleTestProvider>,
  );
  expect(await screen.findByText('Oct 30')).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Token activity' })).toBeVisible();
  fireEvent.keyDown(screen.getByRole('application'), { key: 'ArrowRight' });
  expect(await screen.findByText('10/30/2026 00:30')).toBeVisible();
  expect(screen.getByText('10/30/2026 08:00')).toBeVisible();
});

test('a member chart keeps the last covered local day after a missing day across the autumn clock change', async () => {
  vi.stubEnv('TZ', 'America/New_York');
  setChartDimensions();
  const start = Date.parse('2026-11-01T04:00:00Z') / 1000;
  const lastDay = Date.parse('2026-11-02T05:00:00Z') / 1000;
  const end = Date.parse('2026-11-02T06:30:00Z') / 1000;
  render(
    <ConsoleTestProvider initialLocale="en">
      <TeamUsageTrendChart
        trend={{
          start_timestamp: String(start),
          end_timestamp: String(end),
          granularity: 'local-day',
          summary: bucket,
          series: [{ ...bucket, start_timestamp: String(lastDay), end_timestamp: String(end) }],
        }}
        pending={false}
        error={null}
        onRetry={() => {}}
      />
    </ConsoleTestProvider>,
  );
  await screen.findByText('Nov 2');
  fireEvent.keyDown(screen.getByRole('application'), { key: 'ArrowLeft' });
  expect(await screen.findByText('11/02/2026 00:00')).toBeVisible();
  expect(screen.getByText('11/02/2026 01:30')).toBeVisible();
});

test.each(['Spend', 'Settled requests'])(
  'team %s line reaches zero for an hour without settlement receipts',
  (metric) => {
    setChartDimensions();
    const hour = 3600;
    const firstHour = Date.parse('2026-10-30T00:00:00Z') / 1000;
    render(
      <ConsoleTestProvider initialLocale="en">
        <TeamUsageTrendChart
          trend={{
            start_timestamp: String(firstHour + 1800),
            end_timestamp: String(firstHour + 4 * hour),
            granularity: 'hour',
            summary: {
              record_count: '2',
              charged_quota: '200',
              input_tokens: '6',
              output_tokens: '8',
            },
            series: [
              {
                ...bucket,
                start_timestamp: String(firstHour + 1800),
                end_timestamp: String(firstHour + hour),
              },
              {
                ...bucket,
                start_timestamp: String(firstHour + 2 * hour),
                end_timestamp: String(firstHour + 3 * hour),
                charged_quota: '0',
                record_count: '0',
                input_tokens: '0',
                output_tokens: '0',
              },
              {
                ...bucket,
                start_timestamp: String(firstHour + 3 * hour),
                end_timestamp: String(firstHour + 4 * hour),
              },
            ],
          }}
          pending={false}
          error={null}
          onRetry={() => {}}
        />
      </ConsoleTestProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: metric }));
    const chart = screen.getByRole('img', { name: 'Token activity' });
    const dots = chart.querySelectorAll('.recharts-area-dots circle');
    expect(dots).toHaveLength(4);
    const zero = dots[2].getAttribute('cy');
    expect(dots[1]).toHaveAttribute('cy', zero);
    expect(Number(dots[0].getAttribute('cy'))).toBeLessThan(Number(zero));
    expect(chart.querySelector('.recharts-area-curve')?.getAttribute('d')).toMatch(
      /^M[^ML]+(?:L[^ML]+){3}$/,
    );
  },
);
