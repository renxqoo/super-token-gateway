import { useState } from 'react'
import { type ColumnDef } from '@tanstack/react-table'
import { parityApi } from '@/api'
import { type AdminApiKeyItem } from '@/api/parity'
import { formatDateTime } from '@/lib/datetime'
import { Badge } from '@/components/ui/badge'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'
import { ConfirmAction } from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import {
  ResourceTable,
  RowActions,
  type FilterField,
} from '@/components/resource-table'

const filters: FilterField[] = [
  { key: 'search', label: '关键词（名称/前缀）' },
  { key: 'billing_account_id', label: '计费账户 ID' },
]

type KeyAction = {
  type: 'toggle' | 'revoke'
  item: AdminApiKeyItem
}

export function AdminApiKeysPage() {
  const [action, setAction] = useState<KeyAction | null>(null)

  const columns: ColumnDef<AdminApiKeyItem>[] = [
    { accessorKey: 'name', header: '密钥名称' },
    {
      accessorKey: 'key_prefix',
      header: '前缀',
      cell: ({ row }) => (
        <CopyableText value={row.original.key_prefix} className='font-mono' />
      ),
    },
    {
      accessorKey: 'billing_account_name',
      header: '计费账户',
      cell: ({ row }) => (
        <CopyableText
          value={row.original.billing_account_id}
          label={row.original.billing_account_name}
        />
      ),
    },
    { accessorKey: 'role', header: '角色' },
    {
      accessorKey: 'models',
      header: '允许模型',
      cell: ({ row }) =>
        row.original.models.length === 0 ? (
          '全部'
        ) : (
          <span className='block max-w-44 truncate'>
            {row.original.models.join(', ')}
          </span>
        ),
    },
    {
      accessorKey: 'spend_limit_atoms',
      header: '消费上限',
      cell: ({ row }) =>
        row.original.spend_limit_atoms ? (
          <span>
            <Amount atoms={row.original.spend_limit_atoms} /> /{' '}
            {row.original.spend_limit_window}
          </span>
        ) : (
          '不限'
        ),
    },
    {
      accessorKey: 'enabled',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='enabled' value={row.original.enabled} />
      ),
    },
    {
      accessorKey: 'sync_status',
      header: '同步',
      cell: ({ row }) => (
        <Badge
          variant={
            row.original.sync_status === 'SYNCED' ? 'secondary' : 'destructive'
          }
        >
          {row.original.sync_status}
        </Badge>
      ),
    },
    {
      accessorKey: 'created_at',
      header: '创建时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      id: 'actions',
      cell: ({ row: { original } }) => (
        <RowActions
          actions={[
            {
              label: original.enabled ? '停用' : '启用',
              onSelect: () => setAction({ type: 'toggle', item: original }),
            },
            {
              label: '紧急吊销',
              destructive: true,
              onSelect: () => setAction({ type: 'revoke', item: original }),
            },
          ]}
        />
      ),
    },
  ]

  return (
    <PageLayout
      title='API Key 治理'
      description='检索全平台客户的推理 API Key，支持紧急启停和吊销并实时同步网关。'
    >
      <ResourceTable
        resource='admin-api-keys'
        fetchPage={parityApi.listApiKeys}
        columns={columns}
        filters={filters}
        getRowId={(item) => item.id}
        emptyText='没有匹配的 API Key'
      />
      {action?.type === 'toggle' && (
        <ConfirmAction
          title={action.item.enabled ? '停用 API Key' : '启用 API Key'}
          description={`确认要${action.item.enabled ? '停用' : '启用'}密钥「${action.item.name}」（${action.item.key_prefix}）吗？`}
          confirmText={action.item.enabled ? '确认停用' : '确认启用'}
          destructive={action.item.enabled}
          successText='API Key 状态已更新'
          refresh={['admin-api-keys']}
          onConfirm={() =>
            parityApi.updateApiKey(action.item.id, {
              enabled: !action.item.enabled,
            })
          }
          onClose={() => setAction(null)}
        />
      )}
      {action?.type === 'revoke' && (
        <ConfirmAction
          title='紧急吊销 API Key'
          description={`吊销后密钥「${action.item.name}」（${action.item.key_prefix}）将永久失效且无法恢复。`}
          confirmText='确认吊销'
          destructive
          successText='API Key 已吊销'
          refresh={['admin-api-keys']}
          onConfirm={() => parityApi.revokeApiKey(action.item.id)}
          onClose={() => setAction(null)}
        />
      )}
    </PageLayout>
  )
}
