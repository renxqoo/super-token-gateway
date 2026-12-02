function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseJsonObject(text: string) {
  if (!text.trim()) return {}
  try {
    const value: unknown = JSON.parse(text)
    return isJsonObject(value) ? value : null
  } catch {
    return null
  }
}

export function prettyJson(value: unknown) {
  return JSON.stringify(value ?? {}, null, 2)
}

export function hasUnsafeInteger(value: unknown): boolean {
  if (typeof value === 'number')
    return Number.isInteger(value) && !Number.isSafeInteger(value)
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.values(value).some(hasUnsafeInteger)
  )
}
