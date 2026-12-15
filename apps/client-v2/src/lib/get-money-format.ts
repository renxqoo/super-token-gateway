export function getMoneyFormat(locale: string, numberingSystem?: string) {
  const formatter = new Intl.NumberFormat(locale, { useGrouping: true, numberingSystem });
  const parts = formatter.formatToParts(1234567890123.45);
  const digits = new Map<string, string>();
  const digitFormatter = new Intl.NumberFormat(locale, { useGrouping: false, numberingSystem });
  for (let digit = 0; digit <= 9; digit += 1) {
    digits.set(digitFormatter.format(digit), String(digit));
  }
  const sizes = parts.filter((part) => part.type === 'integer').map((part) => part.value.length);
  return {
    decimal: parts.find((part) => part.type === 'decimal')?.value ?? '.',
    group: parts.find((part) => part.type === 'group')?.value ?? ',',
    primaryGroupSize: sizes.at(-1) ?? 3,
    secondaryGroupSize: sizes.at(-2) ?? 3,
    digits,
  };
}
