export function isLanguageTag(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 100) return false;
  try {
    return Intl.getCanonicalLocales(value)[0] === value;
  } catch {
    return false;
  }
}

export function isRouteLanguageTag(value: unknown): value is string {
  return isLanguageTag(value) && /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(value);
}
