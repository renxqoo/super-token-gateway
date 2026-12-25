import {
  type ChannelHealthEvent,
  type ChannelHealthSummaryItem,
  type ChannelHealthWindow,
  type ChannelRouteHealthSlaItem,
} from '@/api/channel-health'
import {
  inferModelFamily,
  isRouteStandby,
  resolveEffectiveChannelStatus,
  type EffectiveChannelHealthStatus,
  type ModelFamilyKey,
} from './channel-health-format'

export type HealthBoardTab = 'cards' | 'matrix' | 'events'

export type HealthFilterState = {
  showDisabled: boolean
  familyFilter: 'ALL' | ModelFamilyKey
  presetFilter: string
  channelFilter: string
  statusFilter: 'ALL' | EffectiveChannelHealthStatus
  sampleFilter: 'ALL' | 'SAMPLED' | 'EMPTY'
  keyword: string
}

const ALERT_EVENT_TYPES = new Set([
  'PROBE_FAIL',
  'CIRCUIT_OPEN',
  'SOFT_BUDGET_DISABLED',
])

export function normalizeWindow(raw: string | undefined): ChannelHealthWindow {
  if (
    raw === '15m' ||
    raw === '1h' ||
    raw === '6h' ||
    raw === '24h' ||
    raw === '7d'
  ) {
    return raw
  }
  return '1h'
}

export function normalizeTab(raw: string | undefined): HealthBoardTab {
  if (raw === 'matrix' || raw === 'events') return raw
  return 'cards'
}

export function countAlertHealthEvents(
  events: readonly ChannelHealthEvent[]
): number {
  let count = 0
  for (const item of events) {
    if (ALERT_EVENT_TYPES.has(item.event_type)) {
      count += 1
    }
  }
  return count
}

export function countRouteFamilies(
  routes: readonly ChannelRouteHealthSlaItem[]
): Record<ModelFamilyKey, number> {
  const familyCounts: Record<ModelFamilyKey, number> = {
    Claude: 0,
    GPT: 0,
    Gemini: 0,
    DeepSeek: 0,
    Other: 0,
  }
  for (const item of routes) {
    familyCounts[inferModelFamily(item.model, item.provider_preset)] += 1
  }
  return familyCounts
}

export function filterHealthRoutes(
  routes: readonly ChannelRouteHealthSlaItem[],
  filters: HealthFilterState
): ChannelRouteHealthSlaItem[] {
  const normalizedKeyword = filters.keyword.trim().toLowerCase()
  return routes.filter((item) => {
    if (!filters.showDisabled && !item.enabled) return false
    if (
      filters.familyFilter !== 'ALL' &&
      inferModelFamily(item.model, item.provider_preset) !==
        filters.familyFilter
    ) {
      return false
    }
    if (
      filters.presetFilter !== 'ALL' &&
      item.provider_preset !== filters.presetFilter
    ) {
      return false
    }
    if (
      filters.channelFilter !== 'ALL' &&
      item.channel_id !== filters.channelFilter
    ) {
      return false
    }
    if (filters.statusFilter !== 'ALL') {
      const effectiveRouteStatus = isRouteStandby(item)
        ? 'standby'
        : item.status
      if (effectiveRouteStatus !== filters.statusFilter) {
        return false
      }
    }
    if (filters.sampleFilter === 'SAMPLED' && item.attempts_total === 0) {
      return false
    }
    if (filters.sampleFilter === 'EMPTY' && item.attempts_total > 0) {
      return false
    }
    if (
      normalizedKeyword &&
      !`${item.model} ${item.channel_name} ${item.provider_preset} ${item.upstream_model}`
        .toLowerCase()
        .includes(normalizedKeyword)
    ) {
      return false
    }
    return true
  })
}

export function filterHealthChannels(
  channels: readonly ChannelHealthSummaryItem[],
  filters: Omit<HealthFilterState, 'familyFilter'>
): ChannelHealthSummaryItem[] {
  const normalizedKeyword = filters.keyword.trim().toLowerCase()
  return channels.filter((ch) => {
    if (!filters.showDisabled && !ch.enabled) return false
    if (
      filters.presetFilter !== 'ALL' &&
      ch.provider_preset !== filters.presetFilter
    ) {
      return false
    }
    if (
      filters.channelFilter !== 'ALL' &&
      ch.channel_id !== filters.channelFilter
    ) {
      return false
    }
    if (
      filters.statusFilter !== 'ALL' &&
      resolveEffectiveChannelStatus(ch) !== filters.statusFilter
    ) {
      return false
    }
    const chAttempts = ch.attempts_total ?? ch.metrics.request_count
    if (filters.sampleFilter === 'SAMPLED' && chAttempts === 0) {
      return false
    }
    if (filters.sampleFilter === 'EMPTY' && chAttempts > 0) return false
    if (
      normalizedKeyword &&
      !`${ch.channel_name} ${ch.provider_preset}`
        .toLowerCase()
        .includes(normalizedKeyword)
    ) {
      return false
    }
    return true
  })
}
