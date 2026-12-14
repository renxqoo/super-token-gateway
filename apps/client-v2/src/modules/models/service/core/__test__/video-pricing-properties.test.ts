import { expect, test } from 'vitest';
import { parseModelCatalogDetail } from '../read-model-catalog.server';
import { videoSecondDisplay } from '../../../testing/video-quote';

function project(display: unknown, official_price?: unknown) {
  return parseModelCatalogDetail({
    data: {
      model: {
        model_name: 'fixture/video',
        enable_groups: ['default'],
        supported_endpoint_types: ['openai-video'],
        pricing: { display },
        official_price,
      },
    },
  });
}

test.each([
  ['0.068', '0.0408', '6.8'],
  ['0.0000003', '0', '0.00003'],
  ['0.099999999999999999', '0.01', '9.9999999999999999'],
] as const)(
  'regression: generating at %s USD never advertises the hidden %s USD reference rate',
  (output, reference, expected) => {
    const display = videoSecondDisplay({ '480p': output });
    const quote = {
      ...display,
      usage_fields: [
        ...display.usage_fields,
        { key: 'input_duration', unit: 'second', unit_quantity: '1' },
      ],
      rows: [{ ...display.rows[0], prices: { duration: output, input_duration: reference } }],
    };
    for (const usage_fields of [quote.usage_fields, quote.usage_fields.toReversed()]) {
      expect(project({ ...quote, usage_fields }).directoryPrice).toMatchObject({
        kind: 'details',
        minimum: { priceCredits: expected, unit: 'second' },
      });
    }
  },
);

test.each([
  { price: '0.0000003', when: {}, condition_fields: [], discount: 0.999 },
  {
    price: '0.002',
    when: { mode: 'standard' },
    condition_fields: [{ key: 'mode', values: ['standard'] }],
    discount: 0.98,
  },
] as const)(
  'regression: exact second price $price keeps its comparable official rate for any valid condition keys',
  ({ price, when, condition_fields, discount }) => {
    const display = videoSecondDisplay({ '480p': price });
    const detail = project(
      { ...display, condition_fields, rows: [{ ...display.rows[0], when }] },
      { currency: 'USD', unit: 'per_second', rates: { price: '0.1' } },
    );
    expect(detail.directoryPrice?.discount).toBe(discount);
    expect(detail.videoQuote?.rows[0].fees[0]).toMatchObject({
      benchmark: { kind: 'official', priceCredits: '10', discount },
    });
  },
);

test.each(['count', 'second', 'credit'] as const)(
  'regression: %s meters with the same published denominator can be compared in any order',
  (unit) => {
    const display = videoSecondDisplay({ '480p': '0.08' });
    const usage = [
      { key: 'first', unit, unit_quantity: '1', unit_label: { en: 'Video', zh: '视频' } },
      { key: 'other', unit, unit_quantity: '1', unit_label: { zh: '视频', EN: 'Video' } },
    ];
    for (const usage_fields of [usage, usage.toReversed()]) {
      expect(
        project({
          ...display,
          usage_fields,
          rows: [{ ...display.rows[0], prices: { first: '0.08', other: '0.05' } }],
        }).directoryPrice,
      ).toMatchObject({ minimum: { priceCredits: '5', unit } });
    }
  },
);

const power = 10n ** 24n;

function decimal(numerator: bigint, denominator: bigint) {
  const whole = numerator / denominator;
  const remainder = numerator % denominator;
  if (remainder === 0n) return String(whole);
  const width = String(denominator).length - 1;
  return `${whole}.${String(remainder).padStart(width, '0').replace(/0+$/, '')}`;
}

const samples = [
  1n,
  10n ** 16n - 1n,
  10n ** 16n + 1n,
  power - 1n,
  power + 1n,
  10n * power + 1n,
  9_007_199_254_740_993n * power + 1n,
  9_007_199_254_740_993n * power + 2n,
];

test('property: exact video minimum and price conversion match the integer oracle under row, meter and hidden-rate changes', () => {
  for (const left of samples) {
    for (const right of samples) {
      const display = videoSecondDisplay({
        '480p': decimal(left, power),
        '720p': decimal(right, power),
      });
      const hidden = { key: 'input_duration', unit: 'second', unit_quantity: '1' };
      for (const rows of [display.rows, display.rows.toReversed()]) {
        for (const usage_fields of [
          [...display.usage_fields, hidden],
          [hidden, ...display.usage_fields],
        ]) {
          const detail = project({
            ...display,
            usage_fields,
            rows: rows.map((row, index) => ({
              ...row,
              prices: { ...row.prices, input_duration: index === 0 ? '0' : '0.0001' },
            })),
          });
          expect(detail.directoryPrice, `${left}, ${right}`).toMatchObject({
            minimum: { priceCredits: decimal(left < right ? left : right, power / 100n) },
          });
        }
      }
    }
  }
});

test.each([0n, 1n, 31n, 3000n, 10000n])(
  'property: signed exact discounts obey the integer inequality for benchmark %s',
  (benchmark) => {
    const reference = {
      currency: 'USD',
      unit: 'per_second',
      rates: { price: decimal(benchmark, 10n ** 8n) },
    };
    for (const numerator of [0n, 1n, 30n, 31n, 2999n, 3000n, 10001n, 25000n]) {
      const detail = project(
        videoSecondDisplay({ '480p': decimal(numerator, 10n ** 8n) }),
        reference,
      );
      const comparison = detail.videoQuote?.rows[0].fees[0].benchmark;
      expect(comparison?.priceCredits).toBe(decimal(benchmark, 10n ** 6n));
      if (benchmark === 0n) {
        expect(comparison?.discount).toBe(null);
      } else {
        const discount = comparison?.discount;
        if (typeof discount !== 'number') throw new Error('Comparable fee lost its discount');
        const quotient = BigInt(Math.round(discount * 1000));
        const dividend = 1000n * (benchmark - numerator);
        const remainder = dividend - quotient * benchmark;
        expect(remainder < benchmark && remainder > -benchmark).toBe(true);
        expect(remainder === 0n || remainder < 0n === dividend < 0n).toBe(true);
        expect(comparison?.strike).toBe(quotient > 0n);
      }
    }
  },
);

test.each(['missing', 'standard'] as const)(
  'property: the same lowest price uses a conservative discount when another tier has %s evidence',
  (other) => {
    const display = videoSecondDisplay({ '480p': '0.1', '720p': '0.1' });
    const strict = {
      code: '480p',
      resolution: '480p',
      unit: 'second',
      price_micro: '100000',
      standard_price_micro: '400000',
    };
    const conservative = {
      ...strict,
      code: '720p',
      resolution: '720p',
      standard_price_micro: '200000',
    };
    const standard = other === 'missing' ? [strict] : [strict, conservative];
    for (const rows of [display.rows, display.rows.toReversed()]) {
      const detail = parseModelCatalogDetail({
        data: {
          model: {
            model_name: 'fixture/video',
            supported_endpoint_types: ['openai-video'],
            enable_groups: ['default'],
            pricing: { display: { ...display, rows }, rows: standard },
          },
        },
      });
      const expected = other === 'missing' ? null : 0.5;
      expect(detail.directoryPrice?.discount).toBe(expected);
      expect(detail.videoQuote?.minimums[0].fee.benchmark?.discount ?? null).toBe(expected);
    }
  },
);
