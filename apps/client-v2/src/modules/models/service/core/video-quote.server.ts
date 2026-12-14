import 'server-only';

import { z } from 'zod';
import { isRecord } from '../../../../lib/validation';
import { formatMicroCreditsPlain } from '../../../../lib/credits';
import { lowerPrice, showsVideoFeeInDetail } from '../../video-quote';
import { publishedVideoBenchmarks } from './catalog-price-rows.server';
import type {
  VideoQuote,
  VideoQuoteBenchmark,
  VideoQuoteFee,
  VideoQuoteMinimum,
  VideoQuoteLabels,
} from '../../video-quote';

const fieldKey = z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_.-]{0,119}$/);
const text = z
  .string()
  .min(1)
  .max(240)
  .regex(/^[^\p{Cc}]+$/u);
const labels = z.record(z.string().regex(/^[a-zA-Z0-9-]{2,35}$/), text).refine((value) => {
  const keys = Object.keys(value);
  return new Set(keys.map((key) => key.toLowerCase())).size === keys.length;
});
const conditionValue = z.union([text, z.boolean()]);
const amount = z
  .string()
  .max(100)
  .regex(/^(0|[1-9]\d*)(\.\d+)?$/);
const usageField = z.object({
  key: fieldKey,
  unit: z.enum(['second', 'count', 'token', 'credit']),
  unit_quantity: z.enum(['1', '1000000']),
  label: labels.optional(),
  unit_label: labels.optional(),
});
const condition = z.object({
  key: fieldKey,
  values: z.array(conditionValue).min(1).max(100),
  label: labels.optional(),
  labels: z.record(text, labels).optional(),
});
const priceRow = z.object({
  when: z.record(fieldKey, conditionValue),
  base_price_usd: amount,
  prices: z.record(fieldKey, amount),
});
const example = z.object({
  label: text.optional(),
  facts: z.record(fieldKey, z.union([conditionValue, z.number().finite()])),
  amount_usd: amount,
});
const display = z.object({
  version: z.literal(2),
  currency: z.literal('USD'),
  group: z.literal('default'),
  usage_fields: z.array(usageField).max(32),
  condition_fields: z.array(condition).max(16),
  rows: z.array(priceRow).min(1).max(100),
  examples: z.array(example).max(100),
});

function pricingSource(pricing: Record<string, unknown>, task: unknown) {
  if (Object.hasOwn(pricing, 'display')) return pricing;
  if (
    !isRecord(task) ||
    typeof task.plugin_key !== 'string' ||
    !task.plugin_key ||
    !Array.isArray(pricing.billing_plugin_variants)
  )
    return null;
  const options: unknown[] = pricing.billing_plugin_variants;
  const matches = options.filter(
    (variant): variant is Record<string, unknown> =>
      isRecord(variant) && variant.plugin_key === task.plugin_key,
  );
  return matches.length === 1 ? matches[0] : null;
}

function scaledDecimal(usd: string, places: number) {
  const [whole, fraction = ''] = usd.split('.');
  const digits = whole + fraction.padEnd(places, '0');
  const boundary = whole.length + places;
  const integer = digits.slice(0, boundary).replace(/^0+(?=\d)/, '');
  const remainder = digits.slice(boundary).replace(/0+$/, '');
  return remainder ? `${integer}.${remainder}` : integer;
}

export function unitPriceMicro(credits: string) {
  const micro = scaledDecimal(credits, 4);
  return micro.includes('.') || micro.length > 100 ? null : micro;
}

export function readPricingDisplay(
  pricing: unknown,
  task: unknown,
  reference?: VideoQuoteFee,
): VideoQuote | undefined {
  if (!isRecord(pricing)) return undefined;
  const source = pricingSource(pricing, task);
  if (!source) return undefined;
  const parsed = display.safeParse(source.display);
  if (!parsed.success) return undefined;
  const { usage_fields: usage, condition_fields: conditions, rows } = parsed.data;
  const usageKeys = new Set(usage.map((field) => field.key));
  const conditionKeys = new Set(conditions.map((field) => field.key));
  if (
    usageKeys.size !== usage.length ||
    conditionKeys.size !== conditions.length ||
    conditions.some(
      (field) =>
        usageKeys.has(field.key) ||
        new Set(field.values).size !== field.values.length ||
        field.values.some((entry) => typeof entry !== typeof field.values[0]),
    ) ||
    usage.some((field) => (field.unit === 'token' ? '1000000' : '1') !== field.unit_quantity)
  )
    return undefined;
  const combinations = new Set<string>();
  const projected: VideoQuote['rows'][number][] = [];
  for (const row of rows) {
    if (
      Object.keys(row.when).length !== conditions.length ||
      conditions.some((field) => !field.values.includes(row.when[field.key])) ||
      Object.keys(row.prices).some((key) => !usageKeys.has(key))
    )
      return undefined;
    const signature = JSON.stringify(conditions.map(({ key }) => row.when[key]));
    if (combinations.has(signature)) return undefined;
    combinations.add(signature);
    projected.push(projectQuoteRow(row, usage, conditions));
  }
  const priced = pricingDisplayBenchmarks(projected, source, reference);
  return { rows: priced, minimums: videoFeeMinimums(priced) };
}

function pricingDisplayBenchmarks(
  rows: VideoQuote['rows'],
  source: Record<string, unknown>,
  reference: VideoQuoteFee | undefined,
): VideoQuote['rows'] {
  const fee = rows[0]?.fees[0];
  if (
    reference?.unit === 'task' &&
    rows.length === 1 &&
    rows[0].conditions.length === 0 &&
    rows[0].fees.length === 1 &&
    (fee.unit === 'task' || (fee.key === 'requests' && fee.unit === 'count'))
  ) {
    return [
      {
        ...rows[0],
        fees: [{ ...fee, benchmark: videoBenchmark(fee, reference.priceCredits, 'official') }],
      },
    ];
  }
  if (
    fee?.unit !== 'second' ||
    fee.unitLabel ||
    !showsVideoFeeInDetail(fee) ||
    !rows.every((row) => row.fees.length === 1 && row.fees[0].key === fee.key)
  )
    return rows;

  const standards = publishedVideoBenchmarks(source);
  return rows.map((row) => {
    const [current] = row.fees;
    const standard = findVideoStandard(row, standards);
    let benchmark;
    if (standard !== null)
      benchmark = videoBenchmark(
        current,
        trimDecimal(formatMicroCreditsPlain(standard)),
        'standard',
      );
    else if (reference?.unit === 'second')
      benchmark = videoBenchmark(current, reference.priceCredits, 'official');
    return { ...row, fees: [{ ...current, benchmark }] };
  });
}

function findVideoStandard(
  row: VideoQuote['rows'][number],
  standards: ReturnType<typeof publishedVideoBenchmarks>,
): string | null {
  if (row.conditions.some(({ key }) => key !== 'resolution' && key !== 'generate_audio'))
    return null;
  const resolution = row.conditions.find(({ key }) => key === 'resolution')?.value ?? null;
  const audio = row.conditions.find(({ key }) => key === 'generate_audio')?.value ?? null;
  const price = unitPriceMicro(row.fees[0].priceCredits);
  const matches = standards.filter(
    (standard) =>
      standard.priceMicro === price &&
      standard.resolution === resolution &&
      standard.generateAudio === audio,
  );
  return matches.length === 1 ? (matches[0].standardPriceMicro ?? null) : null;
}

function trimDecimal(value: string) {
  return value.replace(/0+$/, '').replace(/\.$/, '');
}

function videoBenchmark(
  current: VideoQuoteFee,
  priceCredits: string,
  kind: VideoQuoteBenchmark['kind'],
): VideoQuoteBenchmark {
  const [whole, fraction = ''] = priceCredits.split('.');
  const [currentWhole, currentFraction = ''] = current.priceCredits.split('.');
  const precision = Math.max(fraction.length, currentFraction.length);
  const benchmark = BigInt(whole + fraction.padEnd(precision, '0'));
  const price = BigInt(currentWhole + currentFraction.padEnd(precision, '0'));
  const discount =
    benchmark === 0n ? null : Number(((benchmark - price) * 1000n) / benchmark) / 1000;
  return {
    kind,
    priceCredits,
    discount,
    strike: kind === 'standard' ? price < benchmark : (discount ?? 0) > 0,
  };
}

function videoFeeMinimums(rows: VideoQuote['rows']): VideoQuoteMinimum[] {
  const fees = new Map<string, VideoQuoteMinimum>();
  for (const { conditions, fees: rowFees } of rows) {
    for (const fee of rowFees) {
      const prior = fees.get(fee.key);
      if (!prior || preferMinimum(fee, prior.fee)) fees.set(fee.key, { fee, conditions });
    }
  }
  return [...fees.values()];
}

function preferMinimum(fee: VideoQuoteFee, previous: VideoQuoteFee) {
  if (fee.priceCredits !== previous.priceCredits)
    return lowerPrice(fee.priceCredits, previous.priceCredits);
  const previousDiscount = previous.benchmark?.discount;
  if (previousDiscount == null) return false;
  const discount = fee.benchmark?.discount;
  return discount == null || discount < previousDiscount;
}

export function videoDirectoryMinimum(quote: VideoQuote) {
  const fees = quote.minimums.map(({ fee }) => fee).filter(showsVideoFeeInDetail);
  const seconds = fees.filter(({ unit }) => unit === 'second');
  const plainSeconds = seconds.filter(({ unitLabel }) => !unitLabel);
  let candidates = fees;
  if (plainSeconds.length > 0) candidates = plainSeconds;
  else if (seconds.length > 0) candidates = seconds;
  const [first] = candidates;
  if (!first || candidates.some((fee) => !sameDenominator(fee, first))) return null;

  const keys = new Set(candidates.map(({ key }) => key));
  const billed =
    candidates.length > 1
      ? quote.rows.flatMap(({ fees: rowFees }) =>
          rowFees.filter(({ key, priceCredits }) => keys.has(key) && priceCredits !== '0'),
        )
      : [];
  const { priceCredits, unit, unitQuantity, unitLabel, benchmark } = (
    billed.length > 0 ? billed : candidates
  ).reduce((lowest, fee) => (preferMinimum(fee, lowest) ? fee : lowest));
  return {
    minimum: { priceCredits, unit, unitQuantity, unitLabel },
    discount: benchmark?.discount ?? null,
  };
}

function sameDenominator(left: VideoQuoteFee, right: VideoQuoteFee) {
  if (left === right) return true;
  if (left.unit !== right.unit || left.unitQuantity !== right.unitQuantity) return false;
  if (left.unitLabel || right.unitLabel)
    return canonicalUnitLabel(left.unitLabel) === canonicalUnitLabel(right.unitLabel);
  return left.unit !== 'count' && left.unit !== 'credit';
}

function canonicalUnitLabel(translations: VideoQuoteLabels | undefined) {
  return (
    translations &&
    JSON.stringify(
      Object.entries(translations)
        .map(([key, label]) => [key.toLowerCase(), label])
        .toSorted(([left], [right]) => left.localeCompare(right, 'en')),
    )
  );
}

function projectQuoteRow(
  row: z.infer<typeof priceRow>,
  usage: z.infer<typeof usageField>[],
  conditions: z.infer<typeof condition>[],
): VideoQuote['rows'][number] {
  const fees: VideoQuoteFee[] = usage.flatMap((field) =>
    Object.hasOwn(row.prices, field.key)
      ? [
          {
            key: field.key,
            unit: field.unit,
            unitQuantity: field.unit_quantity,
            label: field.label,
            unitLabel: field.unit_label,
            priceCredits: scaledDecimal(row.prices[field.key], 2),
          },
        ]
      : [],
  );
  const base = scaledDecimal(row.base_price_usd, 2);
  if (base !== '0' || fees.length === 0)
    fees.unshift({ key: '', unit: 'task', unitQuantity: '1', priceCredits: base });
  return {
    conditions: conditions.map((field) => {
      const value = row.when[field.key];
      const labelKey = String(value);
      return {
        key: field.key,
        label: field.label,
        value,
        valueLabel:
          field.labels && Object.hasOwn(field.labels, labelKey)
            ? field.labels[labelKey]
            : undefined,
      };
    }),
    fees,
  };
}

export function readSecondReference(price: unknown) {
  return readReference(price, 'per_second', 'second');
}

export function readRequestReference(price: unknown) {
  return readReference(price, 'per_request', 'task');
}

function readReference(
  price: unknown,
  sourceUnit: 'per_second' | 'per_request',
  unit: 'second' | 'task',
): VideoQuoteFee | undefined {
  if (
    !isRecord(price) ||
    price.currency !== 'USD' ||
    price.unit !== sourceUnit ||
    !isRecord(price.rates)
  )
    return undefined;
  const parsed = amount.safeParse(price.rates.price);
  if (!parsed.success) return undefined;
  return { key: '', unit, unitQuantity: '1', priceCredits: scaledDecimal(parsed.data, 2) };
}
