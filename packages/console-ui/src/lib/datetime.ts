import { format, isValid, parseISO } from 'date-fns'

export function formatDateTime(
  value: string | null | undefined,
  includeOffset = false
): string {
  if (!value) return '—'
  const date = parseISO(value)
  return isValid(date)
    ? format(
        date,
        includeOffset ? 'yyyy-MM-dd HH:mm:ss xxx' : 'yyyy-MM-dd HH:mm:ss'
      )
    : value
}

export function formatDateTimeShort(value: string | null | undefined): string {
  if (!value) return '—'
  const date = parseISO(value)
  return isValid(date) ? format(date, 'MM-dd HH:mm') : value
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '—'
  const date = parseISO(value)
  return isValid(date) ? format(date, 'yyyy-MM-dd') : value
}

export function isoToLocalInput(value: string | null | undefined): string {
  if (!value) return ''
  const date = parseISO(value)
  return isValid(date) ? format(date, "yyyy-MM-dd'T'HH:mm:ss") : ''
}

export function localInputToIso(
  value: string,
  originalIso?: string | null
): string | undefined {
  if (!value) return undefined
  const date = new Date(value)
  if (!isValid(date)) return undefined
  if (originalIso && +date === +new Date(isoToLocalInput(originalIso))) {
    return originalIso
  }
  return date.toISOString()
}

export function nowLocalInput(now: Date = new Date()): string {
  const rounded = new Date(Math.ceil(now.getTime() / 1000) * 1000)
  return format(rounded, "yyyy-MM-dd'T'HH:mm:ss")
}
