import { type ConfigNode } from '@/api/shared'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { StatusBadge } from '@/components/display/status-badge'
import { ReleaseNodes } from '@/features/shared/release-nodes'

type ReleaseSummaryProps = {
  release: {
    id: string
    config_epoch?: number
    local_applied_epoch?: number
    nodes?: ConfigNode[]
    rollback_of?: string | null
  }
  status: string
}

export function ReleaseSummary({ release, status }: ReleaseSummaryProps) {
  return (
    <div className='space-y-4'>
      <DetailList
        items={[
          { label: '发布 ID', value: <CopyableText value={release.id} /> },
          {
            label: '状态',
            value: <StatusBadge domain='release' value={status} />,
          },
          { label: '发布的配置版本', value: release.config_epoch },
          { label: '当前节点配置版本', value: release.local_applied_epoch },
          ...(release.rollback_of
            ? [
                {
                  label: '回滚自',
                  value: <CopyableText value={release.rollback_of} />,
                },
              ]
            : []),
        ]}
      />
      {release.nodes && <ReleaseNodes nodes={release.nodes} />}
    </div>
  )
}
