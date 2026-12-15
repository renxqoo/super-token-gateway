const integerFormatters = new Map<string, Intl.NumberFormat>();
const compactFormatters = new Map<string, Intl.NumberFormat>();

function cachedFormatter(
  cache: Map<string, Intl.NumberFormat>,
  locale: string,
  options?: Intl.NumberFormatOptions,
) {
  const existing = cache.get(locale);
  if (existing) return existing;
  const formatter = new Intl.NumberFormat(locale, options);
  if (cache.size >= 32) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(locale, formatter);
  return formatter;
}

export function formatLocalizedInteger(value: number, locale: string) {
  return cachedFormatter(integerFormatters, locale).format(value);
}

export function formatLocalizedCompact(value: number, locale: string) {
  return cachedFormatter(compactFormatters, locale, {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value);
}
