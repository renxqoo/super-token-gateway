import { getMoneyFormat } from './get-money-format';
import { isValidMoneyGrouping } from './validation';

export function parseMoneyCents(value: string, locale: string): number | null {
  const cents = parseMoneyCentsBigInt(value, locale);
  return cents !== null && cents <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cents) : null;
}

export function parseMoneyCentsBigInt(value: string, locale: string): bigint | null {
  const amount = value.trim();
  if (!amount || amount.length > 64) return null;
  const { sections, format } = moneySections(amount, locale);
  if (sections.length > 2) return null;
  const [integer = '', fraction = ''] = sections;
  if (sections.length === 2 && !/^\d{1,2}$/.test(fraction)) return null;
  const groups = integer.split(format.group);
  if (
    !isValidMoneyGrouping(groups, {
      primary: format.primaryGroupSize,
      secondary: format.secondaryGroupSize,
    })
  )
    return null;
  return BigInt(`${groups.join('')}${fraction.padEnd(2, '0')}`);
}

export function hasExcessMoneyPrecision(value: string, locale: string) {
  const { sections } = moneySections(value.trim(), locale);
  return sections.length === 2 && /^\d{3,}$/.test(sections[1]);
}

function moneySections(amount: string, locale: string) {
  let numberingSystem: string | undefined;
  if (new Intl.Locale(locale).language === 'ar') {
    numberingSystem = /[٠-٩٫٬]/.test(amount) ? 'arab' : 'latn';
  }
  const format = getMoneyFormat(locale, numberingSystem);
  let normalized = Array.from(amount)
    .map((character) => format.digits.get(character) ?? character)
    .join('');
  if (/^[\u00a0\u202f]$/.test(format.group)) {
    normalized = normalized.replace(/[ \u00a0\u202f]/g, format.group);
  }
  return { sections: normalized.split(format.decimal), format };
}
