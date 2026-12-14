import { render, screen } from '@testing-library/react';

import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, test, vi } from 'vitest';
import { TestLocaleProvider } from '../../../i18n/testing/locale-provider';
import { LocaleProvider } from '../../../i18n/locale-provider';
import { LocalTime } from '../local-time';

afterEach(() => vi.unstubAllEnvs());

test('local timestamps preserve the original instant and display the local 24-hour clock', () => {
  vi.stubEnv('TZ', 'Asia/Singapore');
  const timestamp = '2026-10-30T06:52:39Z';
  const { container } = render(
    <TestLocaleProvider>
      <LocalTime timestamp={timestamp} />
    </TestLocaleProvider>,
  );
  const time = container.querySelector('time');
  expect(time).toHaveAttribute('datetime', timestamp);
  expect(time).toHaveTextContent('10/30/2026 14:52:39');
  expect(time?.title).toContain('+08:00');
  expect(time).toHaveAttribute('aria-label', time?.title);
});

test('a CMS Chinese route code does not fall back to English timestamp formatting', () => {
  vi.stubEnv('TZ', 'Asia/Singapore');
  const { container } = render(
    <NextIntlClientProvider locale="cn" messages={{}} timeZone="UTC">
      <LocaleProvider
        initialLocale="cn"
        languages={[
          {
            code: 'cn',
            label: '简体中文',
            shortLabel: '简中',
            htmlLang: 'zh-CN',
            direction: 'ltr',
          },
        ]}
        onLocaleChange={() => {}}
      >
        <LocalTime timestamp="2026-10-29T16:00:00Z" />
      </LocaleProvider>
    </NextIntlClientProvider>,
  );
  expect(container.querySelector('time')).toHaveTextContent('2026/10/30 00:00:00');
});

test('the complete local timestamp distinguishes both occurrences of the daylight saving fallback hour', () => {
  vi.stubEnv('TZ', 'America/New_York');
  render(
    <TestLocaleProvider>
      <LocalTime timestamp="2026-11-01T05:30:00Z" />
      <LocalTime timestamp="2026-11-01T06:30:00Z" />
    </TestLocaleProvider>,
  );
  expect(screen.getByLabelText(/01:30:00 GMT-04:00/)).toHaveTextContent('11/01/2026 01:30:00');
  expect(screen.getByLabelText(/01:30:00 GMT-05:00/)).toHaveTextContent('11/01/2026 01:30:00');
});
