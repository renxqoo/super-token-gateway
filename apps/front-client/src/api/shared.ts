export type JsonObject = Record<string, unknown>

export function segment(value: string) {
  return encodeURIComponent(value)
}
