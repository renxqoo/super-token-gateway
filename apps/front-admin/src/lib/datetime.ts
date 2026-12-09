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

export function localInputToIso(value: string, original?: string | null) {
  if (!value) return undefined
  const date = new Date(value)
  if (!isValid(date)) return undefined
  if (original && +date === +new Date(isoToLocalInput(original)))
    return original
  return date.toISOString()
}

export function isoToLocalInput(value: string | undefined) {
  if (!value) return ''
  const date = parseISO(value)
  return isValid(date) ? format(date, "yyyy-MM-dd'T'HH:mm:ss") : ''
}

export function nowLocalInput(now: Date = new Date()) {
  const rounded = new Date(Math.ceil(now.getTime() / 1000) * 1000)
  return format(rounded, "yyyy-MM-dd'T'HH:mm:ss")
}
