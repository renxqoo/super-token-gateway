import { expect, test } from 'vitest';
import { readPublishedTestMessages } from '../../../i18n/testing/published-messages';
import { modelPricingFixture } from '../../models/testing/pricing';
import { formatModalityBillingUnit } from '../pricing-billing-unit';
import type { PricingEntry } from '../pricing-contract';
import {
  IMAGE_SPEC,
  findMaxDiscountPercent,
  formatEstimatorUsd,
  formatMonthlyUsd,
  formatOutputPerDollar,
  formatVolumeDisplay,
  parseEstimatorRate,
  sliderPositionToVolume,
  volumeToSliderPosition,
} from '../pricing-estimator-rates';

const { pricingPage } = readPublishedTestMessages('en');

function makeEntry(overrides: Partial<PricingEntry>): PricingEntry {
  return {
    id: 'test-model',
    modelId: 'test-model',
    name: 'Test Model',
    slug: 'test-model',
    developer: 'TestLab',
    category: 'video',
    modelKind: 'video',
    priceUnavailable: false,
    contextWindowTokens: null,
    ...overrides,
  };
}

test('regression: parseEstimatorRate reads officialPriceMicro and discount even when discounted flag is false', () => {
  const entry = makeEntry({
    name: 'Grok Imagine Video 1.5',
    developer: 'xAI',
    price: modelPricingFixture({
      modelId: 'grok-imagine-video-1-5-preview',
      modelName: 'grok-imagine-video-1-5-preview',
      available: true,
      priceVersion: 1,
      rows: [
        {
          code: 'video-0',
          unit: 'second',
          priceMicro: '12000',
          officialPriceMicro: '80000',
          resolution: null,
          durations: [],
          generateAudio: null,
          category: 'video',
          discounted: false,
          discount: 0.85,
          durationPrices: [],
        },
      ],
    }),
  });

  const parsed = parseEstimatorRate(entry);
  if (!parsed || parsed.referenceUnitCost === null) throw new Error('Expected parsed rate');
  expect(parsed.unitCost).toBeCloseTo(0.012, 6);
  expect(parsed.referenceUnitCost).toBeCloseTo(0.08, 6);
  expect(parsed.discountRatio).toBeCloseTo(0.85, 4);
  expect(formatEstimatorUsd(parsed.unitCost)).toBe('$0.012');
  expect(formatEstimatorUsd(parsed.referenceUnitCost)).toBe('$0.080');
  expect(formatOutputPerDollar(parsed)).toBe('83.3 sec');
  expect(formatModalityBillingUnit(entry, parsed, (key) => pricingPage[key])).toBe(
    'Video · per sec',
  );
});

test('parseEstimatorRate resolves input/output token rates and officialTokenPrice references', () => {
  const entry = makeEntry({
    category: 'text',
    modelKind: 'text',
    price: {
      ...modelPricingFixture({
        modelId: 'gpt-6-astra',
        modelName: 'gpt-6-astra',
        available: true,
        priceVersion: 1,
        rows: [
          {
            code: 'input-0',
            tokenDirection: 'input',
            unit: 'million_tokens',
            priceMicro: '5000000',
            officialPriceMicro: '10000000',
            resolution: null,
            durations: [],
            generateAudio: null,
            category: 'input',
            discounted: false,
            discount: 0.5,
            durationPrices: [],
          },
          {
            code: 'output-0',
            tokenDirection: 'output',
            unit: 'million_tokens',
            priceMicro: '25000000',
            officialPriceMicro: '50000000',
            resolution: null,
            durations: [],
            generateAudio: null,
            category: 'output',
            discounted: false,
            discount: 0.5,
            durationPrices: [],
          },
        ],
      }),
      officialTokenPrice: { input: '10000000', output: '50000000' },
    },
  });

  const parsed = parseEstimatorRate(entry);
  if (!parsed) throw new Error('Expected parsed rate');
  expect(parsed.unitCost).toBe(5);
  expect(parsed.outputUnitCost).toBe(25);
  expect(parsed.referenceUnitCost).toBe(10);
  expect(parsed.referenceOutputUnitCost).toBe(50);
  expect(parsed.discountRatio).toBe(0.5);
  expect(formatOutputPerDollar(parsed)).toBe('200K tokens');
  expect(formatVolumeDisplay(parsed, 50)).toBe('50M tokens');
  expect(formatModalityBillingUnit(entry, parsed, (key) => pricingPage[key])).toBe(
    'Text LLM · per 1M tokens',
  );
});

test('parseEstimatorRate omits reference price and savings when official price equals OneAster price', () => {
  const entry = makeEntry({
    category: 'text',
    modelKind: 'text',
    price: {
      ...modelPricingFixture({
        modelId: 'claude-opus-5',
        modelName: 'claude-opus-5',
        available: true,
        priceVersion: 1,
        rows: [
          {
            code: 'input',
            unit: 'million_tokens',
            priceMicro: '5000000',
            standardPriceMicro: '5000000',
            resolution: null,
            durations: [],
            generateAudio: null,
            category: 'input',
            discounted: false,
            discount: 0,
            durationPrices: [],
          },
        ],
      }),
      officialTokenPrice: { input: '5000000', output: '25000000' },
    },
  });

  const parsed = parseEstimatorRate(entry);
  expect(parsed?.referenceUnitCost).toBeNull();
  expect(parsed?.discountRatio).toBeNull();
});

test('parseEstimatorRate parses details minimum credit rates for video quotes', () => {
  const entry = makeEntry({
    price: {
      modelId: 'happywan/video',
      modelName: 'happywan/video',
      available: true,
      rows: [],
      summaries: [],
      pricingStatus: 'available',
      directoryPrice: {
        kind: 'details',
        discount: null,
        minimum: {
          priceCredits: '5',
          unit: 'second',
          unitQuantity: '1',
        },
      },
    },
  });

  const parsed = parseEstimatorRate(entry);
  if (!parsed) throw new Error('Expected parsed rate');
  expect(parsed.unitCost).toBeCloseTo(0.05, 6);
  expect(formatEstimatorUsd(parsed.unitCost)).toBe('$0.050');
  expect(formatOutputPerDollar(parsed)).toBe('20 sec');
  expect(findMaxDiscountPercent([entry])).toBeNull();
});

test('piecewise slider maps the four evenly-spaced stops and snaps intermediate positions', () => {
  expect(volumeToSliderPosition(500, IMAGE_SPEC.stops)).toBe(0);
  expect(volumeToSliderPosition(5000, IMAGE_SPEC.stops)).toBe(100);
  expect(volumeToSliderPosition(25000, IMAGE_SPEC.stops)).toBe(200);
  expect(volumeToSliderPosition(100000, IMAGE_SPEC.stops)).toBe(300);

  expect(sliderPositionToVolume(0, IMAGE_SPEC.stops, IMAGE_SPEC.step)).toBe(500);
  expect(sliderPositionToVolume(100, IMAGE_SPEC.stops, IMAGE_SPEC.step)).toBe(5000);
  expect(sliderPositionToVolume(200, IMAGE_SPEC.stops, IMAGE_SPEC.step)).toBe(25000);
  expect(sliderPositionToVolume(300, IMAGE_SPEC.stops, IMAGE_SPEC.step)).toBe(100000);
  expect(sliderPositionToVolume(150, IMAGE_SPEC.stops, IMAGE_SPEC.step)).toBe(15000);

  expect(formatMonthlyUsd(2140)).toBe('$2,140.00');
  expect(formatMonthlyUsd(0.0025)).toBe('$0.0025');
});
