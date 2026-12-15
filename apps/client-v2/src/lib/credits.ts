export const walletCreditsPerUsd = 100;
export const creditUnitLabel = 'Credits';

export function isDecimalInteger(value: unknown, signed = false): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 100 &&
    (signed ? /^-?(0|[1-9]\d*)$/ : /^(0|[1-9]\d*)$/).test(value)
  );
}

export function formatMicroCredits(
  micro: string,
  locale: string,
  {
    trimTrailingZeros = false,
    fractionDigits = 4,
  }: { trimTrailingZeros?: boolean; fractionDigits?: 2 | 4 } = {},
): string {
  if (!isDecimalInteger(micro, true)) throw new Error('Invalid micro amount');
  const value = BigInt(micro);
  const magnitude = value < 0n ? -value : value;
  const fraction = (magnitude % 10000n).toString().padStart(4, '0').slice(0, fractionDigits);
  return formatDecimalParts(
    {
      integer: magnitude / 10000n,
      fraction: trimTrailingZeros ? fraction.replace(/0+$/, '') : fraction,
      negative: value < 0n,
    },
    locale,
  );
}

export function formatQuoteCredits(credits: string, locale: string): string {
  const [integer, fraction = ''] = credits.split('.');
  return formatDecimalParts({ integer: BigInt(integer), fraction, negative: false }, locale);
}

export function formatQuoteUsd(credits: string, locale: string): string {
  const [whole, fraction = ''] = credits.split('.');
  const value = BigInt(whole);
  const creditsPerUsd = BigInt(walletCreditsPerUsd);
  const cents = (value % creditsPerUsd).toString().padStart(2, '0');
  const amount = formatDecimalParts(
    {
      integer: value / creditsPerUsd,
      fraction: (cents + fraction).replace(/0+$/, '').padEnd(2, '0'),
      negative: false,
    },
    locale,
  );
  return `$${amount}`;
}

function formatDecimalParts(
  { integer, fraction, negative }: { integer: bigint; fraction: string; negative: boolean },
  locale: string,
) {
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const decimal =
    new Intl.NumberFormat(locale).formatToParts(1.1).find((part) => part.type === 'decimal')
      ?.value ?? '.';
  const digits = Array.from({ length: 10 }, (_, digit) => format.format(digit));
  const localizedFraction = Array.from(fraction, (digit) => digits[Number(digit)]).join('');
  const sign = negative
    ? new Intl.NumberFormat(locale)
        .formatToParts(-1)
        .filter((part) => part.type === 'minusSign' || part.type === 'literal')
        .map((part) => part.value)
        .join('')
    : '';
  return `${sign}${format.format(integer)}${fraction ? decimal + localizedFraction : ''}`;
}

export function parseCreditInput(raw: string): string | null {
  if (!/^(?:0|[1-9]\d{0,11})(?:\.\d{1,4})?$/.test(raw)) return null;
  const [integer, fraction = ''] = raw.split('.');
  const micro = BigInt(integer) * 10000n + BigInt(fraction.padEnd(4, '0'));
  return micro > 0n && micro <= 9007199254740991n ? micro.toString() : null;
}

export function formatMicroCreditsPlain(micro: string): string {
  if (!isDecimalInteger(micro, true)) throw new Error('Invalid micro amount');
  const value = BigInt(micro);
  const sign = value < 0n ? '-' : '';
  const magnitude = value < 0n ? -value : value;
  const integer = (magnitude / 10000n).toString();
  const fraction = (magnitude % 10000n).toString().padStart(4, '0');
  return `${sign}${integer}.${fraction}`;
}

export function formatMicroUsd(micro: string, locale: string): string {
  if (!isDecimalInteger(micro, true)) throw new Error('Invalid micro amount');
  const value = BigInt(micro);
  const magnitude = value < 0n ? -value : value;
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const integer = format.format(magnitude / 1000000n);
  const fraction = ((magnitude % 1000000n) / 100n).toString().padStart(4, '0');
  const decimal =
    new Intl.NumberFormat(locale).formatToParts(1.1).find((part) => part.type === 'decimal')
      ?.value ?? '.';
  const digits = Array.from({ length: 10 }, (_, digit) => format.format(digit));
  const localizedFraction = Array.from(fraction, (digit) => digits[Number(digit)]).join('');
  const sign =
    value < 0n
      ? new Intl.NumberFormat(locale)
          .formatToParts(-1)
          .filter((part) => part.type === 'minusSign' || part.type === 'literal')
          .map((part) => part.value)
          .join('')
      : '';
  return `${sign}$${integer}${decimal}${localizedFraction}`;
}
