import { fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { expect, test } from 'vitest';
import { readPublishedTestMessages } from '../../../../i18n/testing/published-messages';
import { ModelDetailRates } from '../model-detail-rates';

test.each([
  { locale: 'zh-Hans', price: '定价', market: '市场价', reference: '参考视频' },
  { locale: 'zh-Hant', price: '定價', market: '市場價', reference: '參考影片' },
  { locale: 'eo', price: 'Price', market: 'Market price', reference: 'Reference video' },
])(
  'the price table keeps a readable reference charge without empty comparison headers in $locale',
  ({ locale, price, market, reference }) => {
    render(
      <NextIntlClientProvider
        locale={locale}
        timeZone="UTC"
        messages={readPublishedTestMessages('en')}
      >
        <ModelDetailRates
          formattingLocale={locale}
          modelName="Video"
          missingPrice="No public quote"
          groups={[
            {
              id: '1080p',
              conditions: [{ key: 'resolution', value: '1080p' }],
              durations: [],
              rates: [
                { key: 'input_duration', unit: 'second', unitQuantity: '1', priceCredits: '16.8' },
              ],
            },
          ]}
        />
      </NextIntlClientProvider>,
    );
    const table = within(screen.getByRole('table'));
    expect(table.getByRole('columnheader', { name: price })).toBeVisible();
    expect(table.queryByRole('columnheader', { name: market })).not.toBeInTheDocument();
    const referenceRow = within(table.getByRole('row', { name: new RegExp(reference) }));
    expect(referenceRow.getByText(locale === 'eo' ? '16,8' : '16.8')).toBeVisible();
    expect(referenceRow.queryByText('—')).not.toBeInTheDocument();
  },
);

test('a long tariff shows the first tier, expands all charges and switches units without changing rates', () => {
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={readPublishedTestMessages('en')}>
      <ModelDetailRates
        formattingLocale="en"
        modelName="Video"
        missingPrice="No quote"
        groups={['720p', '1080p'].map((value) => ({
          id: value,
          conditions: [{ key: 'resolution', value }],
          durations: [],
          rates: ['1', '2', '3', '4'].map((key) => ({
            key,
            unit: 'second' as const,
            unitQuantity: '1',
            priceCredits: '25',
          })),
        }))}
      />
    </NextIntlClientProvider>,
  );
  expect(screen.getAllByRole('rowheader')).toHaveLength(4);
  const expand = screen.getByRole('button', { name: 'Show all rates' });
  fireEvent.click(expand);
  expect(screen.getAllByRole('rowheader')).toHaveLength(8);
  expect(screen.getAllByText('1080p')).toHaveLength(4);
  fireEvent.click(screen.getByRole('button', { name: 'USD' }));
  expect(screen.getAllByText('$0.25')).toHaveLength(8);
  expect(screen.queryByText('25')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Show standard rates' }));
  expect(screen.getAllByRole('rowheader')).toHaveLength(4);
});
