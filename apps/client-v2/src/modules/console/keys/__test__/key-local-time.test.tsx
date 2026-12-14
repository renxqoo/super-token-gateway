import { render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { CoreKeyList } from '../core-key-list';
import { key } from '../testing/core-keys-fixture';

afterEach(() => vi.unstubAllEnvs());

test('key expiration retains the local year and exact time across a year boundary', () => {
  vi.stubEnv('TZ', 'Asia/Singapore');
  render(
    <ConsoleTestProvider>
      <CoreKeyList
        items={[
          {
            ...key,
            createdAt: '2026-12-31T16:00:00Z',
            expiresAt: '2027-12-31T16:30:45Z',
          },
        ]}
        pending={false}
        onRevoke={vi.fn()}
      />
    </ConsoleTestProvider>,
  );
  const times = screen.getByRole('table').querySelectorAll('time');
  expect(times[0]).toHaveTextContent('01/01/2027 00:00:00');
  expect(times[1]).toHaveTextContent('01/01/2028 00:30:45');
  expect(times[1]).toHaveAttribute('dateTime', '2027-12-31T16:30:45Z');
});
