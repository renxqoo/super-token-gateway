import { z } from 'zod';
import { isStripeTradeNo } from './stripe-values';
import { QueryReadError, type QueryOwner } from '../../../lib/query';
import { isAccountId, isUuid, hasControlCharacters } from '../../../lib/validation';
import { orderStates, paymentStatuses, payCurrencies } from './payment-contract';
import { isStripeOrderPayment, isStripeOrderQuote } from './stripe-values';
import type { StripeOrderQuery } from './stripe-contract';

const integer = z
  .string()
  .max(100)
  .regex(/^(0|[1-9]\d*)$/);
const positive = z
  .string()
  .max(100)
  .regex(/^[1-9]\d*$/);
const accountId = z.string().refine(isAccountId);
const timestamp = z
  .string()
  .max(40)
  .refine(
    (value) =>
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
      Number.isFinite(Date.parse(value)),
  );
const paymentOrderSchema = z
  .object({
    id: z.string().refine(isUuid),
    userId: accountId,
    currency: z.literal('usd'),
    amountUsdCents: positive,
    creditMicro: integer,
    state: z.enum(orderStates),
    creditedCredits: z
      .string()
      .max(17)
      .regex(/^(0|[1-9]\d*)\.\d{4}$/)
      .optional(),
    creditStatus: z.enum(['none', 'partial', 'complete']).optional(),
    feeMode: z.enum(['deduct', 'on_top']).optional(),
    amountQuota: positive.optional(),
    invoiceId: z
      .string()
      .regex(/^[1-9]\d{0,127}$/)
      .nullable(),
    checkoutUrl: z.string().max(4096).nullable(),
    latestPaymentStatus: z.enum(paymentStatuses).nullable(),
    createdAt: timestamp,
    updatedAt: timestamp,
    paidAt: timestamp.nullable(),
    archived: z.boolean(),
    archivedAt: timestamp.nullable(),
    payCurrency: z.enum(payCurrencies).nullable(),
    expiresAt: timestamp.nullable(),
    paymentWindowExpired: z.boolean(),
  })
  .strict()
  .refine((value) => {
    try {
      return (
        (value.amountQuota === undefined ||
          BigInt(value.amountQuota) === BigInt(value.amountUsdCents) * 10000n) &&
        (value.amountQuota === undefined ||
          BigInt(value.creditMicro) <= BigInt(value.amountQuota)) &&
        (value.creditedCredits === undefined ||
          BigInt(value.creditedCredits.replace('.', '')) === BigInt(value.creditMicro))
      );
    } catch {
      return false;
    }
  });
const text = (maximum: number, empty = false) =>
  z
    .string()
    .min(empty ? 0 : 1)
    .max(maximum)
    .refine((value) => !hasControlCharacters(value));
const orderSchema = z
  .object({
    id: accountId,
    userId: accountId,
    amount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    amountUsdCents: integer.nullable(),
    creditMicro: integer.nullable(),
    tradeNo: text(255),
    paymentMethod: text(50, true),
    paymentProvider: text(50, true),
    createdAt: timestamp,
    completedAt: timestamp.nullable(),
    status: z.enum(['pending', 'success', 'expired', 'failed']),
  })
  .strict()
  .refine((order) =>
    isStripeOrderPayment(order.paymentProvider, order.paymentMethod)
      ? order.amountUsdCents === null || isStripeOrderQuote(order.amountUsdCents)
      : order.amountUsdCents !== null,
  );
const orderPageSchema = z
  .object({
    page: z.number().int().min(1).max(1000000),
    size: z.number().int().min(1).max(100),
    total: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    items: z.array(orderSchema).max(100),
  })
  .strict();

export function parsePaymentOrderDto(value: unknown, owner: QueryOwner, id: string) {
  const result = paymentOrderSchema.safeParse(value);
  if (!result.success || result.data.id !== id || result.data.userId !== owner.id)
    throw new QueryReadError({ kind: 'invalid-response' });
  return result.data;
}
export function parseOrderPageDto(value: unknown, owner: QueryOwner, input: StripeOrderQuery) {
  const result = orderPageSchema.safeParse(value);
  if (!result.success) throw new QueryReadError({ kind: 'invalid-response' });
  const { data } = result;
  if (
    data.page !== input.page ||
    data.size !== input.size ||
    data.items.some((item) => item.userId !== owner.id) ||
    new Set(data.items.map((item) => item.id)).size !== data.items.length ||
    data.items.length !==
      Math.min(input.size, Math.max(0, data.total - (input.page - 1) * input.size))
  )
    throw new QueryReadError({ kind: 'invalid-response' });
  return data;
}
export function parseOrderParameters(parameters: URLSearchParams): StripeOrderQuery | null {
  if (
    [...parameters.keys()].some((key) => !['page', 'size', 'keyword'].includes(key)) ||
    parameters.getAll('page').length !== 1 ||
    parameters.getAll('size').length !== 1 ||
    parameters.getAll('keyword').length > 1
  )
    return null;
  const page = parameters.get('page') ?? '';
  const size = parameters.get('size') ?? '';
  if (!/^[1-9]\d{0,6}$/.test(page) || !/^[1-9]\d{0,2}$/.test(size)) return null;
  const keyword = parameters.get('keyword');
  if (keyword !== null && !isStripeTradeNo(keyword)) return null;
  const result = {
    page: Number(page),
    size: Number(size),
    ...(keyword === null ? {} : { keyword }),
  };
  return result.page <= 1000000 && result.size <= 100 ? result : null;
}
