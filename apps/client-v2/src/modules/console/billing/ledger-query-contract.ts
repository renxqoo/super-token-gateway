import { isRecord, isSafeIntegerInRange, hasControlCharacters } from '../../../lib/validation';
import { isDecimalInteger } from '../../../lib/credits';
import type { WalletLedgerEntry, WalletLedgerInput, WalletLedgerPage } from './wallet-contract';

export function parseLedgerParameters(parameters: URLSearchParams): WalletLedgerInput | null {
  const input: Record<string, unknown> = {};
  for (const [key, value] of parameters) {
    if (!['page', 'size'].includes(key) || key in input || !/^[1-9][0-9]*$/.test(value))
      return null;
    input[key] = Number(value);
  }
  return isSafeIntegerInRange(input.page, 1, 1000000) && isSafeIntegerInRange(input.size, 1, 100)
    ? { page: input.page, size: input.size }
    : null;
}

function date(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function requestId(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === 'string' && value.length > 0 && !hasControlCharacters(value))
  );
}

function parseEntry(value: unknown): WalletLedgerEntry {
  if (
    !isRecord(value) ||
    !isDecimalInteger(value.id) ||
    value.id === '0' ||
    !requestId(value.requestId) ||
    !(
      value.event === 'credit' ||
      value.event === 'reserve' ||
      value.event === 'settle' ||
      value.event === 'release'
    ) ||
    !isDecimalInteger(value.balanceDeltaMicro, true) ||
    !isDecimalInteger(value.reservedDeltaMicro, true) ||
    typeof value.reference !== 'string' ||
    hasControlCharacters(value.reference) ||
    !date(value.createdAt)
  )
    throw new Error('Invalid ledger entry');
  return {
    id: value.id,
    requestId: value.requestId,
    event: value.event,
    balanceDeltaMicro: value.balanceDeltaMicro,
    reservedDeltaMicro: value.reservedDeltaMicro,
    reference: value.reference,
    createdAt: value.createdAt,
  };
}

export function parseLedgerPage(value: unknown, input: WalletLedgerInput): WalletLedgerPage {
  if (
    !isRecord(value) ||
    value.page !== input.page ||
    value.size !== input.size ||
    !isDecimalInteger(value.total) ||
    !Array.isArray(value.items) ||
    value.items.length > input.size ||
    BigInt(value.total) < BigInt(value.items.length)
  )
    throw new Error('Invalid ledger');
  const items = value.items.map(parseEntry);
  if (new Set(items.map((item) => item.id)).size !== items.length)
    throw new Error('Duplicate ledger entry');
  return { ...input, total: value.total, items };
}
