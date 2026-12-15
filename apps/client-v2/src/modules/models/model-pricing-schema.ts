import { z } from 'zod';
const amount = z
  .string()
  .max(100)
  .regex(/^(0|[1-9]\d*)$/);
const category = z.enum(['input', 'output', 'image', 'video']);
const unit = z.enum(['million_tokens', 'image', 'second']);
const resolution = z.string().min(1).max(120).nullable();
const discount = z.number().finite().max(1).nullable();
const standardPriceMicro = amount.optional();
const durationPrice = z.object({
  duration: z.number().int().positive().max(3600),
  priceMicro: amount,
  standardPriceMicro,
});
export const pricingRowSchema = z.object({
  code: z
    .string()
    .min(1)
    .max(120)
    .regex(/^[^\p{Cc}]+$/u),
  category,
  unit,
  priceMicro: amount,
  standardPriceMicro,
  officialPriceMicro: amount.optional(),
  discount,
  discounted: z.boolean(),
  resolution,
  durations: z.array(z.number().int().positive().max(3600)).max(120),
  durationPrices: z.array(durationPrice).max(120),
  generateAudio: z.boolean().nullable(),
  tokenDirection: z.enum(['input', 'output']).optional(),
  contextRange: z
    .object({
      minExclusive: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      maxInclusive: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    })
    .refine((range) => range.maxInclusive === undefined || range.maxInclusive > range.minExclusive)
    .optional(),
});
export const officialTokenPriceSchema = z.object({ input: amount, output: amount });

export const pricingSummarySchema = z.object({
  category,
  unit,
  minimum: amount,
  maximum: amount,
  standardPriceMicro,
  discount,
  discounted: z.boolean(),
  resolution,
});
const directoryRate = z.object({
  priceMicro: amount,
  standardPriceMicro,
  unit,
  resolution,
  discounted: z.boolean(),
});
export const directoryPriceSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('token'), input: directoryRate, output: directoryRate, discount }),
    z.object({ kind: z.literal('single'), rate: directoryRate, discount }),
    z.object({
      kind: z.literal('details'),
      discount,
      minimum: z
        .object({
          unit: z.enum(['second', 'count', 'token', 'credit', 'task']),
          unitQuantity: z.enum(['1', '1000000']),
          unitLabel: z.record(z.string(), z.string()).optional(),
          priceCredits: z
            .string()
            .max(102)
            .regex(/^(0|[1-9]\d*)(\.\d+)?$/),
        })
        .optional(),
    }),
  ])
  .nullable();
