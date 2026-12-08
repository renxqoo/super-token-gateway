import { useEffect, useState } from 'react'

export type RateWindow = {
  effective_from: string
  effective_to: string | null
  cancelled_at?: string
}

export function useRateClock(versions: readonly RateWindow[]) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let next = Infinity
    for (const version of versions) {
      if (version.cancelled_at) continue
      for (const timestamp of [version.effective_from, version.effective_to]) {
        if (!timestamp) continue
        const time = Date.parse(timestamp)
        if (time > now) next = Math.min(next, time)
      }
    }
    if (!Number.isFinite(next)) return
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.max(1, Math.min(next - Date.now(), 2_147_483_647))
    )
    return () => window.clearTimeout(timer)
  }, [now, versions])
  return now
}

type Version = RateWindow & {
  id: string
  base_currency: string
  quote_currency?: string
}
export function rateVersionStates(versions: readonly Version[], now: number) {
  const states = new Map<
    string,
    'ACTIVE' | 'SCHEDULED' | 'EXPIRED' | 'SUPERSEDED' | 'CANCELLED'
  >()
  const current = new Map<string, Version>()
  for (const version of versions) {
    const start = Date.parse(version.effective_from)
    if (version.cancelled_at) states.set(version.id, 'CANCELLED')
    else if (start > now) states.set(version.id, 'SCHEDULED')
    else if (version.effective_to && Date.parse(version.effective_to) <= now)
      states.set(version.id, 'EXPIRED')
    else {
      states.set(version.id, 'SUPERSEDED')
      const pair =
        version.base_currency + '/' + (version.quote_currency ?? 'POINTS')
      const previous = current.get(pair)
      if (!previous || start > Date.parse(previous.effective_from))
        current.set(pair, version)
    }
  }
  for (const version of current.values()) states.set(version.id, 'ACTIVE')
  return states
}
