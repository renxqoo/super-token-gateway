import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { CoreUsageTrend } from '../core-usage-trend';

test.each(['Tokens', 'Spend'])(
  '%s trend connects across days with zero recorded usage',
  (metric) => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      return this.tagName === 'SPAN' ? new DOMRect(0, 0, 32, 12) : new DOMRect(0, 0, 640, 300);
    });
    render(
      <ConsoleTestProvider initialLocale="en">
        <CoreUsageTrend
          trend={{
            ok: true,
            data: {
              range: { from: '2026-10-20T12:00:00Z', to: '2026-10-25T08:00:00Z' },
              tokens: '42',
              series: [
                { start: '2026-10-21T00:00:00Z', tokens: '30', chargeMicro: '9000' },
                { start: '2026-10-23T00:00:00Z', tokens: '0', chargeMicro: '0' },
                { start: '2026-10-24T00:00:00Z', tokens: '12', chargeMicro: '3000' },
              ],
            },
          }}
          onRetry={() => {}}
        />
      </ConsoleTestProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: metric }));
    const chart = screen.getByRole('img', { name: 'Aggregated token activity' });
    const dots = chart.querySelectorAll('.recharts-area-dots circle');
    expect(dots).toHaveLength(6);
    const zero = dots[3].getAttribute('cy');
    expect(dots[0]).toHaveAttribute('cy', zero);
    expect(dots[2]).toHaveAttribute('cy', zero);
    expect(dots[5]).toHaveAttribute('cy', zero);
    expect(Number(dots[1].getAttribute('cy'))).toBeLessThan(Number(zero));
    expect(chart.querySelector('.recharts-area-curve')?.getAttribute('d')).toMatch(/^M[^M]+$/);

    fireEvent.keyDown(screen.getByRole('application'), { key: 'ArrowRight' });
    expect(screen.getByText('-')).toBeVisible();
  },
);
