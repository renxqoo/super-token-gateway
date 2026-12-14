import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { PriceComparison } from '../price-comparison';

test('a supplied standard price is struck through with the calculated localized saving', () => {
  render(
    <PriceComparison
      discount={0.5}
      discounted
      standardPriceMicro="70000"
      locale="en"
      label="OneAster standard price"
    />,
  );
  expect(screen.getByText('7').closest('del')).toHaveAttribute('title', 'OneAster standard price');
  expect(screen.getByText('−50%')).toBeVisible();
});

test.each([undefined, '0', '35000', '20000'])(
  'standard price %s cannot imply a fabricated discount',
  (standardPriceMicro) => {
    const { container } = render(
      <PriceComparison
        discount={null}
        discounted={false}
        standardPriceMicro={standardPriceMicro}
        locale="en"
        label="Standard price"
      />,
    );
    expect(container).toBeEmptyDOMElement();
  },
);

test('a tiny positive saving retains its standard price without a misleading zero-percent badge', () => {
  const { container } = render(
    <PriceComparison
      discount={0}
      discounted
      standardPriceMicro="100000"
      locale="en"
      label="Standard price"
    />,
  );
  expect(screen.getByText('10').closest('del')).not.toBeNull();
  expect(container).not.toHaveTextContent('%');
});

test('a discount without its comparison amount cannot render a strikethrough or badge', () => {
  const { container } = render(
    <PriceComparison discount={0.55} discounted locale="en" label="Official price" />,
  );
  expect(container).toBeEmptyDOMElement();
});
