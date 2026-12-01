import { type SyncedRow } from '@/api/shared'
import { StatusBadge } from './status-badge'

type SyncBadgeProps = {
  row: Pick<
    SyncedRow,
    'syncStatus' | 'lastSyncError' | 'desiredRevision' | 'syncedRevision'
  >
}

export function SyncBadge({ row }: SyncBadgeProps) {
  return (
    <div className='space-y-1'>
      <StatusBadge
        domain='sync'
        value={row.syncStatus}
        title={`版本 ${row.syncedRevision}/${row.desiredRevision}`}
      />
      {row.lastSyncError && (
        <p
          className='max-w-48 truncate text-xs text-destructive'
          title={row.lastSyncError}
        >
          {row.lastSyncError}
        </p>
      )}
    </div>
  )
}
