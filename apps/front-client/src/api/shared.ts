export type JsonObject = Record<string, unknown>

export function segment(value: string) {
  return encodeURIComponent(value)
}

export function safeQuery<T extends Record<string, unknown>>(
  query: T | undefined
): Record<string, unknown> | undefined {
  return typeof query === 'object' && query !== null ? query : undefined
}
