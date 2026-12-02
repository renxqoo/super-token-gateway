export type JsonObject = Record<string, unknown>

export type Rates = Record<string, { numerator: string; denominator: string }>

export function segment(value: string) {
  return encodeURIComponent(value)
}
