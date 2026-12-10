import { type SyncedRow } from '@/api/shared'
import { Badge } from '@/components/ui/badge'
import { StatusBadge } from './status-badge'

type SyncBadgeProps = {
  row: Pick<
    SyncedRow,
    'syncStatus' | 'lastSyncError' | 'desiredRevision' | 'syncedRevision'
  >
  lazyInactive?: boolean
}

export function SyncBadge({ row, lazyInactive = false }: SyncBadgeProps) {
  if (
    lazyInactive &&
    row.syncStatus === 'PENDING' &&
    row.syncedRevision === 0 &&
    !row.lastSyncError
  ) {
    return (
      <Badge
        variant='outline'
        className='text-muted-foreground'
        title='按需同步，首次充值或创建 Key 时自动同步到网关'
      >
        未激活
      </Badge>
    )
  }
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
