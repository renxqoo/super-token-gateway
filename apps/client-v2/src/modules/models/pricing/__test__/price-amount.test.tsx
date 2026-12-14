import { render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { expect, test } from 'vitest';
import ja from '../../../../i18n/locale-bundles/ja';
import zh from '../../../../i18n/locale-bundles/zh';
import { PriceAmount } from '../price-amount';

test('Japanese token pricing preserves the leading digit in the million-token unit', () => {
  render(
    <NextIntlClientProvider locale="ja" messages={ja} timeZone="UTC">
      <PriceAmount unit="million_tokens" minimum="10000" variant="emphasized" />
    </NextIntlClientProvider>,
  );

  const price = screen.getByTitle('1 クレジット/100万トークンあたり');
  expect(within(price).getByText('1')).toBeVisible();
  expect(within(price).getByText('クレジット/100万トークンあたり')).toBeVisible();
});

test('Chinese image pricing keeps the billed quantity when it matches the selling price', () => {
  render(
    <NextIntlClientProvider locale="zh" messages={zh} timeZone="UTC">
      <PriceAmount unit="image" minimum="10000" variant="emphasized" />
    </NextIntlClientProvider>,
  );

  const price = screen.getByTitle('每 1 张图片 1 积分');
  expect(within(price).getByText('1')).toBeVisible();
  expect(within(price).getByText('每 1 张图片 积分')).toBeVisible();
});
