import { render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { CoreRequestTable } from '../core-request-table';
import type { RequestRecord } from '../core-analytics-contract';
const request: RequestRecord = {
  id: 'utc-request',
  requestId: 'native-request-id',
  createdAt: '2026-10-21T18:14:00.000Z',
  model: 'Published model',
  chargeMicro: '1',
  inputTokens: '10',
  outputTokens: '5',
  durationMs: 100,
};
afterEach(() => vi.unstubAllEnvs());

test('usage records show their original instant on the next browser-local day', () => {
  vi.stubEnv('TZ', 'Asia/Shanghai');
  render(
    <ConsoleTestProvider>
      <CoreRequestTable items={[request]} />
    </ConsoleTestProvider>,
  );
  const [cell] = screen.getAllByRole('cell');
  expect(cell).toHaveTextContent('10/22/2026 02:14:00');
  expect(cell.querySelector('time')).toHaveAttribute('dateTime', request.createdAt);
});
