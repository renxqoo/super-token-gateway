import { useState } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { keysApi } from '@/api'
import { Plus } from 'lucide-react'
import { type ApiKeyRecord, type ApiKeyWithSecret } from '@/api/keys'
import { formatDateTime } from '@/lib/datetime'
import { atomsToDecimal, decimalToAtoms, isValidAmount } from '@/lib/money'
import { optionalDateTime, requiredText } from '@/lib/validation'
import { useWorkspace } from '@/hooks/use-workspace'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { StatusBadge } from '@/components/display/status-badge'
import {
  ConfirmAction,
  FormDialog,
  SelectField,
  SwitchField,
  TextField,
  TextareaField,
} from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { DataGrid, RowActions } from '@/components/resource-table'

const keySchema = z.object({
  name: requiredText('密钥名称', 120),
  role: z.enum(['ADMIN', 'BILLING', 'INVOKER', 'VIEWER']),
  models_text: z.string(),
  operations_text: z.string(),
  cidrs_text: z.string(),
  spend_limit_decimal: z
    .string()
    .trim()
    .refine(
      (value) => value === '' || isValidAmount(value, { allowZero: true }),
      { error: '消费上限必须是非负数字（最多 18 位小数）' }
    ),
  spend_limit_window: z.enum(['LIFETIME', 'DAILY', 'MONTHLY']),
  expires_at: optionalDateTime,
  enabled: z.boolean(),
})

function splitCsv(raw: string) {
  return raw
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function KeyDialog({
  accountId,
  existing,
  onCreated,
  onClose,
}: {
  accountId: string
  existing?: ApiKeyRecord
  onCreated?: (created: ApiKeyWithSecret) => void
  onClose: () => void
}) {
  return (
    <FormDialog
      title={existing ? '编辑 API Key' : '创建 API Key'}
      description={
        existing
          ? '更新模型范围、消费限额、IP 白名单或启停状态。'
          : '完整密钥仅在创建成功后展示一次，请妥善保存。'
      }
      wide
      schema={keySchema}
      defaultValues={{
        name: existing?.name ?? '',
        role: existing?.role ?? 'INVOKER',
        models_text: existing?.models.join('\n') ?? '',
        operations_text: existing?.operations.join(',') ?? '',
        cidrs_text: existing?.allowedCidrs.join('\n') ?? '',
        spend_limit_decimal: existing?.spendLimitAtoms
          ? atomsToDecimal(existing.spendLimitAtoms)
          : '',
        spend_limit_window: existing?.spendLimitWindow ?? 'MONTHLY',
        expires_at: '',
        enabled: existing?.enabled ?? true,
      }}
      submitText={existing ? '保存修改' : '创建密钥'}
      successText={existing ? 'API Key 已更新' : 'API Key 已创建'}
      refresh={['client-api-keys']}
      onSubmit={(values) => {
        const spendLimitAtoms = values.spend_limit_decimal
          ? decimalToAtoms(values.spend_limit_decimal, { allowZero: true })
          : null
        const models = splitCsv(values.models_text)
        const operations = splitCsv(values.operations_text)
        const allowed_cidrs = splitCsv(values.cidrs_text)
        if (existing) {
          return keysApi.update(accountId, existing.id, {
            name: values.name,
            models,
            operations,
            allowed_cidrs,
            enabled: values.enabled,
            spend_limit_atoms: spendLimitAtoms,
            spend_limit_window: values.spend_limit_window,
            ...(values.expires_at ? { expires_at: values.expires_at } : {}),
          })
        }
        return keysApi.create(accountId, {
          name: values.name,
          role: values.role,
          models,
          operations,
          allowed_cidrs,
          spend_limit_atoms: spendLimitAtoms,
          spend_limit_window: values.spend_limit_window,
          ...(values.expires_at ? { expires_at: values.expires_at } : {}),
        })
      }}
      onDone={({ data }) => {
        if (!existing && 'key' in data && typeof data.key === 'string') {
          onCreated?.(data as ApiKeyWithSecret)
        }
      }}
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <TextField control={control} name='name' label='密钥名称' />
          <SelectField
            control={control}
            name='role'
            label='密钥角色'
            disabled={Boolean(existing)}
            options={[
              { value: 'INVOKER', label: '推理调用（INVOKER）' },
              { value: 'VIEWER', label: '只读元数据（VIEWER）' },
              { value: 'BILLING', label: '账务查询（BILLING）' },
              { value: 'ADMIN', label: '管理权限（ADMIN）' },
            ]}
          />
          <TextField
            control={control}
            name='spend_limit_decimal'
            label='消费上限（留空不限）'
          />
          <SelectField
            control={control}
            name='spend_limit_window'
            label='限额周期'
            options={[
              { value: 'MONTHLY', label: '按月（MONTHLY）' },
              { value: 'DAILY', label: '按天（DAILY）' },
              { value: 'LIFETIME', label: '总计（LIFETIME）' },
            ]}
          />
          <TextField
            control={control}
            name='expires_at'
            label='过期时间（选填）'
            type='datetime-local'
          />
          <TextField
            control={control}
            name='operations_text'
            label='允许操作（逗号分隔，留空全部）'
            placeholder='chat,responses,messages,gemini'
          />
          <TextareaField
            control={control}
            name='models_text'
            label='允许模型（每行一个，留空全部）'
            rows={3}
          />
          <TextareaField
            control={control}
            name='cidrs_text'
            label='IP 白名单 CIDR（每行一个，留空全部）'
            rows={3}
          />
          {existing && (
            <div className='full'>
              <SwitchField control={control} name='enabled' label='启用密钥' />
            </div>
          )}
        </>
      )}
    </FormDialog>
  )
}

function KeySpendSheet({
  accountId,
  item,
  onClose,
}: {
  accountId: string
  item: ApiKeyRecord
  onClose: () => void
}) {
  const spendQuery = useQuery({
    queryKey: ['client-key-spend', accountId, item.id],
    queryFn: () => keysApi.getSpend(accountId, item.id),
  })
  return (
    <DetailSheet open title={`消费统计：${item.name}`} onClose={onClose}>
      <QueryContent query={spendQuery}>
        {(spend) => (
          <DetailList
            items={[
              { label: '密钥前缀', value: item.keyPrefix },
              { label: '限额周期', value: spend.window },
              {
                label: '当前已用',
                value: (
                  <Amount atoms={spend.spent_atoms} currency={spend.currency} />
                ),
              },
              {
                label: '消费上限',
                value: spend.limit_atoms ? (
                  <Amount atoms={spend.limit_atoms} currency={spend.currency} />
                ) : (
                  '不限'
                ),
              },
              {
                label: '上次重置',
                value: formatDateTime(spend.reset_at),
              },
            ]}
          />
        )}
      </QueryContent>
    </DetailSheet>
  )
}

export function ApiKeysPage() {
  const workspace = useWorkspace()
  const accountId = workspace.billingAccountId
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<ApiKeyRecord | null>(null)
  const [spending, setSpending] = useState<ApiKeyRecord | null>(null)
  const [confirming, setConfirming] = useState<{
    kind: 'revoke' | 'rotate' | 'reset'
    item: ApiKeyRecord
  } | null>(null)
  const [revealedSecret, setRevealedSecret] = useState<{
    name: string
    key: string
  } | null>(null)

  const query = useQuery({
    queryKey: ['client-api-keys', accountId],
    queryFn: () => keysApi.list(accountId!, { limit: 100, offset: 0 }),
    enabled: Boolean(accountId),
  })

  const columns: ColumnDef<ApiKeyRecord>[] = [
    { accessorKey: 'name', header: '名称' },
    {
      accessorKey: 'keyPrefix',
      header: '前缀',
      cell: ({ row }) => (
        <CopyableText value={row.original.keyPrefix} className='font-mono' />
      ),
    },
    { accessorKey: 'role', header: '角色' },
    {
      accessorKey: 'spendLimitAtoms',
      header: '消费上限',
      cell: ({ row }) =>
        row.original.spendLimitAtoms ? (
          <span>
            <Amount
              atoms={row.original.spendLimitAtoms}
              currency={workspace.billingAccount?.currency}
            />{' '}
            / {row.original.spendLimitWindow}
          </span>
        ) : (
          '不限'
        ),
    },
    {
      accessorKey: 'enabled',
      header: '状态',
      cell: ({ row }) =>
        row.original.revokedAt ? (
          <Badge variant='destructive'>已吊销</Badge>
        ) : (
          <StatusBadge domain='enabled' value={row.original.enabled} />
        ),
    },
    {
      accessorKey: 'expiresAt',
      header: '过期时间',
      cell: ({ row }) => formatDateTime(row.original.expiresAt),
    },
    {
      accessorKey: 'createdAt',
      header: '创建时间',
      cell: ({ row }) => formatDateTime(row.original.createdAt),
    },
    {
      id: 'actions',
      cell: ({ row: { original } }) =>
        original.revokedAt ? null : (
          <RowActions
            actions={[
              {
                label: '查看消费',
                onSelect: () => setSpending(original),
              },
              {
                label: '编辑',
                onSelect: () => setEditing(original),
              },
              {
                label: '轮换密钥',
                onSelect: () =>
                  setConfirming({ kind: 'rotate', item: original }),
              },
              {
                label: '重置已用额度',
                onSelect: () =>
                  setConfirming({ kind: 'reset', item: original }),
              },
              {
                label: '吊销',
                destructive: true,
                onSelect: () =>
                  setConfirming({ kind: 'revoke', item: original }),
              },
            ]}
          />
        ),
    },
  ]

  return (
    <PageLayout
      title='API Keys'
      description='签发、限额、轮换与吊销推理 API Key。支持模型白名单、操作限制与 CIDR 访问控制。'
      actions={
        <Button disabled={!accountId} onClick={() => setCreating(true)}>
          <Plus /> 创建 API Key
        </Button>
      }
    >
      {revealedSecret && (
        <Alert>
          <AlertTitle>请立即复制保存密钥「{revealedSecret.name}」</AlertTitle>
          <AlertDescription className='flex flex-wrap items-center justify-between gap-2'>
            <CopyableText
              value={revealedSecret.key}
              className='max-w-full font-mono'
            />
            <Button
              size='sm'
              variant='ghost'
              onClick={() => setRevealedSecret(null)}
            >
              我已保存
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <QueryContent query={query}>
        {({ items }) => (
          <DataGrid
            rows={items}
            columns={columns}
            getRowId={(item) => item.id}
            emptyText='暂无 API Key，点击右上角创建一个吧。'
          />
        )}
      </QueryContent>

      {creating && accountId && (
        <KeyDialog
          accountId={accountId}
          onCreated={(created) =>
            setRevealedSecret({ name: created.name, key: created.key })
          }
          onClose={() => setCreating(false)}
        />
      )}
      {editing && accountId && (
        <KeyDialog
          accountId={accountId}
          existing={editing}
          onClose={() => setEditing(null)}
        />
      )}
      {spending && accountId && (
        <KeySpendSheet
          accountId={accountId}
          item={spending}
          onClose={() => setSpending(null)}
        />
      )}
      {confirming && accountId && (
        <ConfirmAction
          title={
            confirming.kind === 'revoke'
              ? '吊销 API Key'
              : confirming.kind === 'rotate'
                ? '轮换 API Key'
                : '重置消费统计'
          }
          description={
            confirming.kind === 'revoke'
              ? `吊销后「${confirming.item.name}」将立即失效且无法恢复。`
              : confirming.kind === 'rotate'
                ? `轮换将生成全新密钥并使「${confirming.item.name}」的旧密钥失效。`
                : `确认将「${confirming.item.name}」当前周期的已用消费计数清零吗？`
          }
          confirmText='确认执行'
          destructive={confirming.kind === 'revoke'}
          successText='操作已完成'
          refresh={['client-api-keys', 'client-key-spend']}
          onConfirm={async () => {
            if (confirming.kind === 'revoke') {
              return keysApi.revoke(accountId, confirming.item.id)
            }
            if (confirming.kind === 'reset') {
              return keysApi.resetSpend(accountId, confirming.item.id)
            }
            const res = await keysApi.rotate(accountId, confirming.item.id)
            if (res.data.key) {
              setRevealedSecret({
                name: confirming.item.name,
                key: res.data.key,
              })
            }
            return res
          }}
          onClose={() => setConfirming(null)}
        />
      )}
    </PageLayout>
  )
}
