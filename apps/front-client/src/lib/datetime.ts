import { format, isValid, parseISO } from 'date-fns'

export function formatDateTime(
  value: string | null | undefined,
  includeOffset = false
) {
  if (!value) return '—'
  const date = parseISO(value)
  return isValid(date)
    ? format(
        date,
        includeOffset ? 'yyyy-MM-dd HH:mm:ss xxx' : 'yyyy-MM-dd HH:mm:ss'
      )
    : value
}

export function localInputToIso(value: string) {
  if (!value) return undefined
  const date = new Date(value)
  return isValid(date) ? date.toISOString() : undefined
}

export function isoToLocalInput(value: string | undefined) {
  if (!value) return ''
  const date = parseISO(value)
  return isValid(date) ? format(date, "yyyy-MM-dd'T'HH:mm:ss") : ''
}
