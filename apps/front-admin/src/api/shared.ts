export type JsonObject = Record<string, unknown>

export type KeysetCursor = {
  before_created_at: string
  before_id: string
}

export function segment(value: string): string {
  return encodeURIComponent(value)
}
