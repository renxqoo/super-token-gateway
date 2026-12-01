import { useState } from 'react'
import { type ColumnDef } from '@tanstack/react-table'
import { monitoringApi } from '@/api'
import { type AuditLog } from '@/api/monitoring'
import { formatDateTime } from '@/lib/datetime'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { JsonView } from '@/components/display/json-view'
import { PageLayout } from '@/components/page/page-layout'
import { ResourceTable, RowActions } from '@/components/resource-table'

export function AuditLogsPage() {
  const [detail, setDetail] = useState<AuditLog | null>(null)
  const columns: ColumnDef<AuditLog>[] = [
    {
      accessorKey: 'createdAt',
      header: '时间',
      cell: ({ row }) => formatDateTime(row.original.createdAt),
    },
    {
      accessorKey: 'actorEmail',
      header: '操作人',
      cell: ({ row: { original } }) =>
        original.actorEmail ?? original.actorUserId ?? '系统',
    },
    {
      accessorKey: 'action',
      header: '操作',
      cell: ({ row }) => <code className='text-xs'>{row.original.action}</code>,
    },
    { accessorKey: 'targetType', header: '对象类型' },
    {
      accessorKey: 'targetId',
      header: '对象 ID',
      cell: ({ row }) => <CopyableText value={row.original.targetId} />,
    },
    {
      id: 'actions',
      cell: ({ row }) => (
        <RowActions
          actions={[
            { label: '查看详情', onSelect: () => setDetail(row.original) },
          ]}
        />
      ),
    },
  ]
  return (
    <PageLayout
      title='审计日志'
      description='按时间倒序查看操作记录。后端仅支持翻页，不支持筛选。'
    >
      <ResourceTable
        resource='audit-logs'
        fetchPage={monitoringApi.listAuditLogs}
        columns={columns}
        getRowId={(log) => log.id}
      />
      <DetailSheet
        open={!!detail}
        title='操作详情'
        description={detail?.action}
        onClose={() => setDetail(null)}
      >
        {detail && (
          <>
            <DetailList
              items={[
                { label: '日志 ID', value: <CopyableText value={detail.id} /> },
                {
                  label: '操作人 ID',
                  value: <CopyableText value={detail.actorUserId} />,
                },
                {
                  label: '组织 ID',
                  value: <CopyableText value={detail.orgId} />,
                },
                {
                  label: '对象 ID',
                  value: <CopyableText value={detail.targetId} />,
                },
              ]}
            />
            <JsonView value={detail.metadata} />
          </>
        )}
      </DetailSheet>
    </PageLayout>
  )
}
