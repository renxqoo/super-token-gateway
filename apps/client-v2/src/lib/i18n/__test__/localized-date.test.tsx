import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { TestLocaleProvider as LocaleProvider } from '../../../i18n/testing/locale-provider';
import { useLocalizedDate } from '..';

function DateSamples({ timestamp }: { timestamp: string }) {
  const formatDate = useLocalizedDate();
  return (
    <dl>
      <dt>Full date</dt>
      <dd data-testid="full">{formatDate(timestamp)}</dd>
      <dt>Short date</dt>
      <dd data-testid="short">{formatDate(timestamp, false)}</dd>
    </dl>
  );
}

test('both English date formats use the UTC day across a local midnight boundary', () => {
  render(
    <LocaleProvider>
      <DateSamples timestamp="2026-10-01T01:00:00+08:00" />
    </LocaleProvider>,
  );
  expect(screen.getByTestId('full')).toHaveTextContent('Sep 30, 2026');
  expect(screen.getByTestId('short')).toHaveTextContent('Sep 30');
});
