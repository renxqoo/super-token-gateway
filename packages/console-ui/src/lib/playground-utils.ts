import { useEffect } from 'react'

export const ROUTING_SUFFIXES = [':floor', ':nitro', ':thinking'] as const

export type RoutingSuffix = (typeof ROUTING_SUFFIXES)[number]

export type OptionalRoutingSuffix = '' | RoutingSuffix

export function splitModelSuffix(raw: string): {
  base: string
  suffix: OptionalRoutingSuffix
} {
  const trimmed = raw.trim()
  for (const suffix of ROUTING_SUFFIXES) {
    if (trimmed.endsWith(suffix)) {
      return { base: trimmed.slice(0, -suffix.length), suffix }
    }
  }
  return { base: trimmed, suffix: '' }
}

export function useRevokeObjectUrl(url: string | null | undefined) {
  useEffect(() => {
    if (url) return () => URL.revokeObjectURL(url)
  }, [url])
}
