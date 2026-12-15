import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { expect, test, vi } from 'vitest';
import { testMessages } from '../../../i18n/testing/messages';
import { TablePagination } from '../table-pagination';

function renderPagination({
  page = 1,
  size = 20,
  total = '60',
  disabled = false,
  locale = 'en',
} = {}) {
  const onPageChange = vi.fn();
  const view = render(
    <NextIntlClientProvider locale={locale} messages={testMessages[locale]} timeZone="UTC">
      <TablePagination
        page={page}
        size={size}
        total={total}
        maxPage={1000000}
        disabled={disabled}
        onPageChange={onPageChange}
      />
    </NextIntlClientProvider>,
  );
  return { ...view, onPageChange };
}

test('a numbered page can be opened directly without visiting intermediate pages', () => {
  const { onPageChange } = renderPagination();
  fireEvent.click(screen.getByRole('button', { name: '3 / 3' }));
  expect(onPageChange).toHaveBeenCalledExactlyOnceWith(3);
});

test('large totals stay exact and navigation respects the server page limit', () => {
  const { onPageChange } = renderPagination({ page: 1000000, total: '9007199254740993' });
  expect(screen.getByText('Showing 19,999,981–20,000,000 of 9,007,199,254,740,993')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '1 / 450,359,962,737,050' }));
  expect(onPageChange).toHaveBeenCalledExactlyOnceWith(1);
});

test('RTL navigation keeps previous and next associated with the correct page numbers', () => {
  const { onPageChange } = renderPagination({ page: 2, locale: 'ar' });
  expect(screen.getByRole('button', { current: 'page' })).toBeDisabled();
  fireEvent.click(
    screen.getByRole('button', { name: testMessages.ar.console.pagination.previous }),
  );
  fireEvent.click(screen.getByRole('button', { name: testMessages.ar.console.pagination.next }));
  expect(onPageChange.mock.calls).toEqual([[1], [3]]);
});
