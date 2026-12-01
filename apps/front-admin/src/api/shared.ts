type SyncStatus = 'PENDING' | 'SYNCED' | 'FAILED'

export type SyncedRow = {
  desiredRevision: number
  syncedRevision: number
  syncStatus: SyncStatus
  lastSyncError: string | null
  createdAt: string
  updatedAt: string
}

export type JsonObject = Record<string, unknown>

export type Rates = Record<string, { numerator: string; denominator: string }>

export type ConfigNode = {
  node_id: string
  applied_epoch: number
  last_seen_at: string
  stopped_at: string | null
  applied_at: string | null
  status: 'APPLIED' | 'SUPERSEDED' | 'OFFLINE' | 'PENDING'
}

export function segment(value: string) {
  return encodeURIComponent(value)
}
