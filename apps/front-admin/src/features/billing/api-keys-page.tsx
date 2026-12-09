import { useState } from 'react'
import { z } from 'zod'
import { type ColumnDef } from '@tanstack/react-table'
import { parityApi } from '@/api'
import { type AdminApiKeyItem } from '@/api/parity'
import { formatDateTime } from '@/lib/datetime'
import { atomsToDecimal, decimalToAtoms } from '@/lib/money'
import { amount, integer, requiredText } from '@/lib/validation'
import { Badge } from '@/components/ui/badge'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'
import {
  ConfirmAction,
  FormDialog,
  NumberField,
  SelectField,
  TextField,
} from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import {
  ResourceTable,
  RowActions,
  type FilterField,
} from '@/components/resource-table'
import { BillingAccountFilter } from '@/features/shared/entity-filter'

const roleLabels: Record<string, string> = {
  ADMIN: '管理员',
  BILLING: '计费',
  INVOKER: '推理调用',
  VIEWER: '只读',
}

const windowLabels: Record<string, string> = {
  LIFETIME: '终身',
  DAILY: '每日',
  MONTHLY: '每月',
}

const filters: FilterField[] = [
  { key: 'search', label: '关键词（名称/前缀）' },
  {
    key: 'billing_account_id',
    label: '计费账户',
    control: BillingAccountFilter,
  },
  {
    key: 'include_revoked',
    label: '吊销状态',
    options: [
      { value: 'false', label: '仅有效密钥' },
      { value: 'true', label: '包含已吊销' },
    ],
  },
]

const editKeySchema = z.object({
  name: requiredText('密钥名称', 120),
  rpm: integer('RPM 限制', 1, 10_000_000).optional(),
  tpm: integer('TPM 限制', 1, Number.MAX_SAFE_INTEGER).optional(),
  tags: z.string().trim().max(500),
  spend_limit: z
    .union([z.literal(''), amount('消费上限', { allowZero: true })])
    .transform((value) =>
      value === '' ? null : decimalToAtoms(value, { allowZero: true })
    ),
  spend_limit_window: z.enum(['LIFETIME', 'DAILY', 'MONTHLY']),
})

type KeyAction = {
  type: 'toggle' | 'revoke' | 'edit'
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
      accessorKey: 'org_name',
      header: '所属组织',
      cell: ({ row }) =>
        row.original.org_name ?? <CopyableText value={row.original.org_id} />,
    },
    {
      accessorKey: 'billing_account_name',
      header: '计费账户',
      cell: ({ row }) => (
        <CopyableText
          value={row.original.billing_account_id}
          label={`${row.original.billing_account_name} (${row.original.currency || 'USD'})`}
        />
      ),
    },
    {
      id: 'member',
      header: '归属成员',
      cell: ({ row }) =>
        row.original.member_display_name || row.original.member_email ? (
          <div className='min-w-0'>
            <div className='truncate font-medium'>
              {row.original.member_display_name ?? '—'}
            </div>
            {row.original.member_email && (
              <div className='truncate text-xs text-muted-foreground'>
                {row.original.member_email}
              </div>
            )}
          </div>
        ) : (
          '—'
        ),
    },
    {
      accessorKey: 'role',
      header: '角色',
      cell: ({ row }) => roleLabels[row.original.role] ?? row.original.role,
    },
    {
      id: 'rate_limits',
      header: 'RPM / TPM',
      cell: ({ row }) =>
        row.original.rpm || row.original.tpm
          ? `${row.original.rpm ?? '继承'} / ${row.original.tpm ?? '继承'}`
          : '继承账户',
    },
    {
      accessorKey: 'tags',
      header: '标签',
      cell: ({ row }) =>
        row.original.tags && row.original.tags.length > 0 ? (
          <div className='flex flex-wrap gap-1'>
            {row.original.tags.map((tag) => (
              <Badge key={tag} variant='outline'>
                {tag}
              </Badge>
            ))}
          </div>
        ) : (
          '—'
        ),
    },
    {
      accessorKey: 'spend_limit_atoms',
      header: '消费上限',
      cell: ({ row }) =>
        row.original.spend_limit_atoms ? (
          <span>
            <Amount
              atoms={row.original.spend_limit_atoms}
              currency={row.original.currency}
              compact
            />{' '}
            /{' '}
            {windowLabels[row.original.spend_limit_window] ??
              row.original.spend_limit_window}
          </span>
        ) : (
          '不限'
        ),
    },
    {
      accessorKey: 'enabled',
      header: '状态',
      cell: ({ row }) =>
        row.original.revoked_at ? (
          <Badge variant='destructive'>已吊销</Badge>
        ) : (
          <StatusBadge domain='enabled' value={row.original.enabled} />
        ),
    },
    {
      accessorKey: 'sync_status',
      header: '同步',
      cell: ({ row }) => (
        <StatusBadge domain='sync' value={row.original.sync_status} />
      ),
    },
    {
      accessorKey: 'created_at',
      header: '创建时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      id: 'actions',
      cell: ({ row: { original } }) =>
        original.revoked_at ? null : (
          <RowActions
            actions={[
              {
                label: '编辑限额',
                onSelect: () => setAction({ type: 'edit', item: original }),
              },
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
      description='检索全平台客户的推理 API Key，支持配置单键限流/标签、紧急启停和吊销并实时同步网关。'
    >
      <ResourceTable
        resource='admin-api-keys'
        fetchPage={parityApi.listApiKeys}
        columns={columns}
        filters={filters}
        getRowId={(item) => item.id}
        emptyText='没有匹配的 API Key'
      />
      {action?.type === 'edit' && (
        <FormDialog
          title='编辑 API Key 限额与标签'
          description={`${action.item.name}（${action.item.key_prefix}）`}
          schema={editKeySchema}
          defaultValues={{
            name: action.item.name,
            rpm: action.item.rpm ?? undefined,
            tpm: action.item.tpm ?? undefined,
            tags: (action.item.tags ?? []).join(', '),
            spend_limit:
              action.item.spend_limit_atoms === null
                ? ''
                : atomsToDecimal(action.item.spend_limit_atoms),
            spend_limit_window:
              action.item.spend_limit_window === 'DAILY' ||
              action.item.spend_limit_window === 'MONTHLY'
                ? action.item.spend_limit_window
                : 'LIFETIME',
          }}
          successText='API Key 已更新'
          refresh={['admin-api-keys']}
          onSubmit={({
            name,
            rpm,
            tpm,
            tags,
            spend_limit,
            spend_limit_window,
          }) =>
            parityApi.updateApiKey(action.item.id, {
              name,
              rpm: rpm ?? null,
              tpm: tpm ?? null,
              tags: tags
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean),
              spend_limit_atoms: spend_limit,
              spend_limit_window,
            })
          }
          onClose={() => setAction(null)}
        >
          {({ control }) => (
            <>
              <TextField control={control} name='name' label='密钥名称' />
              <TextField
                control={control}
                name='tags'
                label='归因标签（逗号分隔）'
                placeholder='prod, agent'
              />
              <NumberField
                control={control}
                name='rpm'
                label='单键 RPM（留空继承账户）'
              />
              <NumberField
                control={control}
                name='tpm'
                label='单键 TPM（留空继承账户）'
              />
              <TextField
                control={control}
                name='spend_limit'
                label='消费上限'
                suffix={action.item.currency || 'USD'}
              />
              <SelectField
                control={control}
                name='spend_limit_window'
                label='消费统计周期'
                options={[
                  { value: 'LIFETIME', label: '终身（LIFETIME）' },
                  { value: 'DAILY', label: '每日（DAILY）' },
                  { value: 'MONTHLY', label: '每月（MONTHLY）' },
                ]}
              />
            </>
          )}
        </FormDialog>
      )}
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
