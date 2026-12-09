import { useEffect, useState } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { keysApi } from '@/api'
import { Plus } from 'lucide-react'
import { type ApiKeyRecord, type ApiKeyWithSecret } from '@/api/keys'
import {
  formatDateTime,
  isoToLocalInput,
  localInputToIso,
} from '@/lib/datetime'
import { atomsToDecimal, decimalToAtoms, isValidAmount } from '@/lib/money'
import { statusLabel } from '@/lib/status'
import { optionalDateTime, requiredText } from '@/lib/validation'
import { useWorkspace } from '@/hooks/use-workspace'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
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
import { DataGrid, Pager, RowActions } from '@/components/resource-table'
import {
  MemberFilterPicker,
  MemberSelectField,
} from '@/features/organization/member-select'

const optionalPosInt = z
  .string()
  .trim()
  .refine(
    (val) =>
      val === '' ||
      (/^[1-9][0-9]*$/.test(val) && Number.isSafeInteger(Number(val))),
    { error: '请输入正整数或留空' }
  )

const keySchema = z.object({
  name: requiredText('密钥名称', 120),
  role: z.enum(['ADMIN', 'BILLING', 'INVOKER', 'VIEWER']),
  member_id: z.string().trim(),
  models_text: z.string(),
  operations_text: z.string(),
  cidrs_text: z.string(),
  rpm_text: optionalPosInt,
  tpm_text: optionalPosInt,
  tags_text: z.string().trim().max(500),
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
  orgId,
  enterpriseManaged,
  existing,
  orgRole,
  onCreated,
  onClose,
}: {
  accountId: string
  orgId: string | null
  enterpriseManaged: boolean
  existing?: ApiKeyRecord
  orgRole: string
  onCreated?: (created: ApiKeyWithSecret) => void
  onClose: () => void
}) {
  const isFinanceOnly = orgRole === 'FINANCE'
  const isDeveloper = orgRole === 'DEVELOPER'
  const expiryInput = isoToLocalInput(existing?.expiresAt ?? undefined)
  const canAssignMember =
    !existing &&
    enterpriseManaged &&
    Boolean(orgId) &&
    (orgRole === 'OWNER' || orgRole === 'ADMIN')

  return (
    <FormDialog
      title={existing ? '编辑 API Key' : '创建 API Key'}
      description={
        existing
          ? '更新模型范围、单键限流、标签、消费限额、IP 白名单或启停状态。'
          : '完整密钥仅在创建成功后展示一次，请妥善保存。'
      }
      wide
      schema={keySchema}
      defaultValues={{
        name: existing?.name ?? '',
        role: existing?.role ?? 'INVOKER',
        member_id: '',
        models_text: existing?.models.join('\n') ?? '',
        operations_text: existing?.operations.join(',') ?? '',
        cidrs_text: existing?.allowedCidrs.join('\n') ?? '',
        rpm_text: existing?.rpm ? String(existing.rpm) : '',
        tpm_text: existing?.tpm ? String(existing.tpm) : '',
        tags_text: (existing?.tags ?? []).join(', '),
        spend_limit_decimal: existing?.spendLimitAtoms
          ? atomsToDecimal(existing.spendLimitAtoms)
          : '',
        spend_limit_window: existing?.spendLimitWindow ?? 'MONTHLY',
        expires_at: expiryInput,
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
        const rpm = values.rpm_text ? Number(values.rpm_text) : null
        const tpm = values.tpm_text ? Number(values.tpm_text) : null
        const tags = splitCsv(values.tags_text)
        if (existing) {
          if (isFinanceOnly) {
            return keysApi.update(accountId, existing.id, {
              spend_limit_atoms: spendLimitAtoms,
              spend_limit_window: values.spend_limit_window,
            })
          }
          return keysApi.update(accountId, existing.id, {
            name: values.name,
            models,
            operations,
            allowed_cidrs,
            rpm,
            tpm,
            tags,
            enabled: values.enabled,
            ...(values.expires_at !== localInputToIso(expiryInput)
              ? { expires_at: values.expires_at ?? null }
              : {}),
            ...(!isDeveloper
              ? {
                  spend_limit_atoms: spendLimitAtoms,
                  spend_limit_window: values.spend_limit_window,
                }
              : {}),
          })
        }
        return keysApi.create(accountId, {
          name: values.name,
          role: values.role,
          ...(canAssignMember && values.member_id
            ? { member_id: values.member_id }
            : {}),
          models,
          operations,
          allowed_cidrs,
          rpm,
          tpm,
          tags,
          ...(!isDeveloper || spendLimitAtoms !== null
            ? { spend_limit_atoms: spendLimitAtoms }
            : {}),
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
          <TextField
            control={control}
            name='name'
            label='密钥名称'
            disabled={isFinanceOnly}
          />
          <SelectField
            control={control}
            name='role'
            label='密钥角色'
            disabled={Boolean(existing)}
            options={
              isDeveloper
                ? [
                    { value: 'INVOKER', label: '推理调用（INVOKER）' },
                    { value: 'VIEWER', label: '只读元数据（VIEWER）' },
                  ]
                : [
                    { value: 'INVOKER', label: '推理调用（INVOKER）' },
                    { value: 'VIEWER', label: '只读元数据（VIEWER）' },
                    { value: 'BILLING', label: '账务查询（BILLING）' },
                    { value: 'ADMIN', label: '管理权限（ADMIN）' },
                  ]
            }
          />
          {canAssignMember && orgId && (
            <div className='full'>
              <MemberSelectField
                control={control}
                name='member_id'
                label='归属企业成员（选填，留空归属本人）'
                orgId={orgId}
                emptyLabel='归属当前登录成员'
              />
            </div>
          )}
          <TextField
            control={control}
            name='spend_limit_decimal'
            label={
              !existing && isDeveloper
                ? '消费上限（留空继承账户）'
                : '消费上限（留空不限）'
            }
            disabled={Boolean(existing) && isDeveloper}
          />
          <SelectField
            control={control}
            name='spend_limit_window'
            label='限额周期'
            disabled={Boolean(existing) && isDeveloper}
            options={[
              { value: 'MONTHLY', label: '按月（MONTHLY）' },
              { value: 'DAILY', label: '按天（DAILY）' },
              { value: 'LIFETIME', label: '总计（LIFETIME）' },
            ]}
          />
          <TextField
            control={control}
            name='rpm_text'
            label='单键 RPM 限制（留空继承账户）'
            disabled={isFinanceOnly}
          />
          <TextField
            control={control}
            name='tpm_text'
            label='单键 TPM 限制（留空继承账户）'
            disabled={isFinanceOnly}
          />
          <TextField
            control={control}
            name='expires_at'
            label='过期时间（选填，清空可移除过期限制）'
            type='datetime-local'
            disabled={isFinanceOnly}
          />
          <TextField
            control={control}
            name='tags_text'
            label='归因标签（逗号分隔）'
            placeholder='prod, agent'
            disabled={isFinanceOnly}
          />
          <div className='full'>
            <TextField
              control={control}
              name='operations_text'
              label='允许操作（逗号分隔，留空全部）'
              placeholder='chat,responses,messages,gemini'
              disabled={isFinanceOnly}
            />
          </div>
          <TextareaField
            control={control}
            name='models_text'
            label='允许模型（每行一个，留空全部）'
            rows={3}
            disabled={isFinanceOnly}
          />
          <TextareaField
            control={control}
            name='cidrs_text'
            label='IP 白名单 CIDR（每行一个，留空全部）'
            rows={3}
            disabled={isFinanceOnly}
          />
          {existing && !isFinanceOnly && (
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
  fallbackCurrency,
  onClose,
}: {
  accountId: string
  item: ApiKeyRecord
  fallbackCurrency?: string
  onClose: () => void
}) {
  const spendQuery = useQuery({
    queryKey: ['client-key-spend', accountId, item.id],
    queryFn: () => keysApi.getSpend(accountId, item.id),
  })
  return (
    <DetailSheet open title={`消费统计：${item.name}`} onClose={onClose}>
      <QueryContent query={spendQuery}>
        {(spend) => {
          const cur = spend.currency ?? fallbackCurrency
          return (
            <DetailList
              items={[
                { label: '密钥前缀', value: item.keyPrefix },
                {
                  label: '限额周期',
                  value: statusLabel('spendWindow', spend.spend_limit_window),
                },
                {
                  label: '当前周期已用',
                  value: <Amount atoms={spend.spent_atoms} currency={cur} />,
                },
                {
                  label: '预扣中',
                  value: (
                    <Amount
                      atoms={spend.reserved_atoms ?? '0'}
                      currency={cur}
                    />
                  ),
                },
                {
                  label: '消费上限',
                  value: spend.spend_limit_atoms ? (
                    <Amount atoms={spend.spend_limit_atoms} currency={cur} />
                  ) : (
                    '不限'
                  ),
                },
                {
                  label: '剩余可用额度',
                  value:
                    spend.remaining_atoms !== null ? (
                      <Amount atoms={spend.remaining_atoms} currency={cur} />
                    ) : (
                      '不限'
                    ),
                },
                {
                  label: '周期起算时间',
                  value: formatDateTime(spend.spend_window_start),
                },
              ]}
            />
          )
        }}
      </QueryContent>
    </DetailSheet>
  )
}

export function ApiKeysPage() {
  const workspace = useWorkspace()
  return (
    <ApiKeysContent
      key={`${workspace.orgId ?? ''}:${workspace.billingAccountId ?? ''}`}
    />
  )
}

function ApiKeysContent() {
  const workspace = useWorkspace()
  const accountId = workspace.billingAccountId
  const orgId = workspace.orgId
  const orgRole = workspace.org?.role ?? 'VIEWER'
  const canCreate = ['OWNER', 'ADMIN', 'DEVELOPER'].includes(orgRole)
  const canEdit = ['OWNER', 'ADMIN', 'FINANCE', 'DEVELOPER'].includes(orgRole)
  const canResetSpend = ['OWNER', 'ADMIN', 'FINANCE'].includes(orgRole)
  const canManageLifecycle = ['OWNER', 'ADMIN', 'DEVELOPER'].includes(orgRole)
  const isEnterprise = Boolean(workspace.billingAccount?.enterpriseManaged)
  const canFilterMember =
    isEnterprise && Boolean(orgId) && ['OWNER', 'ADMIN'].includes(orgRole)

  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [memberFilter, setMemberFilter] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim())
      setPage(1)
    }, 200)
    return () => window.clearTimeout(timer)
  }, [search])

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
    queryKey: [
      'client-api-keys',
      accountId,
      debouncedSearch,
      memberFilter,
      page,
      pageSize,
    ],
    queryFn: () =>
      keysApi.list(accountId!, {
        limit: pageSize,
        offset: (page - 1) * pageSize,
        ...(debouncedSearch ? { search: debouncedSearch } : {}),
        ...(memberFilter ? { member_id: memberFilter } : {}),
      }),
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
    ...(isEnterprise
      ? [
          {
            id: 'member',
            header: '归属成员',
            cell: ({ row }) => {
              const name = row.original.member_display_name
              const email = row.original.member_email
              if (name || email) {
                return (
                  <div className='min-w-0'>
                    <div className='truncate font-medium'>{name ?? email}</div>
                    {name && email && (
                      <div className='truncate text-xs text-muted-foreground'>
                        {email}
                      </div>
                    )}
                  </div>
                )
              }
              const id =
                row.original.enterpriseMemberId ?? row.original.memberId
              return id ? <CopyableText value={id} /> : '—'
            },
          } satisfies ColumnDef<ApiKeyRecord>,
        ]
      : []),
    {
      accessorKey: 'role',
      header: '角色',
      cell: ({ row }) => (
        <StatusBadge domain='keyRole' value={row.original.role} />
      ),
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
      accessorKey: 'spendLimitAtoms',
      header: '消费上限',
      cell: ({ row }) =>
        row.original.spendLimitAtoms ? (
          <span>
            <Amount
              atoms={row.original.spendLimitAtoms}
              currency={workspace.billingAccount?.currency}
            />{' '}
            / {statusLabel('spendWindow', row.original.spendLimitWindow)}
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
      cell: ({ row: { original } }) => {
        if (original.revokedAt) return null
        const actions = [
          {
            label: '查看消费',
            onSelect: () => setSpending(original),
          },
        ]
        if (canEdit) {
          actions.push({
            label: orgRole === 'FINANCE' ? '修改消费上限' : '编辑',
            onSelect: () => setEditing(original),
          })
        }
        if (canManageLifecycle) {
          actions.push({
            label: '轮换密钥',
            onSelect: () => setConfirming({ kind: 'rotate', item: original }),
          })
        }
        if (canResetSpend) {
          actions.push({
            label: '重置已用额度',
            onSelect: () => setConfirming({ kind: 'reset', item: original }),
          })
        }
        if (canManageLifecycle) {
          actions.push({
            label: '吊销',
            onSelect: () => setConfirming({ kind: 'revoke', item: original }),
          })
        }
        return (
          <RowActions
            actions={actions.map((a) =>
              a.label === '吊销' ? { ...a, destructive: true } : a
            )}
          />
        )
      },
    },
  ]

  return (
    <PageLayout
      title='API Keys'
      description='签发、限额、限流、归因标签、轮换与吊销推理 API Key。支持模型白名单、操作限制与 CIDR 访问控制。'
      actions={
        canCreate ? (
          <Button disabled={!accountId} onClick={() => setCreating(true)}>
            <Plus /> 创建 API Key
          </Button>
        ) : undefined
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

      <div className='flex flex-wrap items-center gap-2'>
        <Input
          placeholder='搜索密钥名称或前缀…'
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className='max-w-xs'
        />
        {canFilterMember && orgId && (
          <MemberFilterPicker
            orgId={orgId}
            value={memberFilter}
            onChange={(next) => {
              setMemberFilter(next)
              setPage(1)
            }}
          />
        )}
      </div>

      <QueryContent query={query}>
        {({ items, total }) => (
          <div className='space-y-3'>
            <DataGrid
              rows={items}
              columns={columns}
              getRowId={(item) => item.id}
              emptyText='暂无 API Key，点击右上角创建一个吧。'
            />
            <Pager
              page={page}
              pageSize={pageSize}
              hasNext={
                total !== undefined
                  ? page * pageSize < total
                  : items.length >= pageSize
              }
              total={total}
              onChange={(patch) => {
                if (patch.pageSize !== undefined) {
                  setPageSize(Number(patch.pageSize))
                  setPage(1)
                } else {
                  setPage(patch.page !== undefined ? Number(patch.page) : 1)
                }
              }}
            />
          </div>
        )}
      </QueryContent>

      {creating && accountId && (
        <KeyDialog
          accountId={accountId}
          orgId={orgId}
          enterpriseManaged={isEnterprise}
          orgRole={orgRole}
          onCreated={(created) =>
            setRevealedSecret({ name: created.name, key: created.key })
          }
          onClose={() => setCreating(false)}
        />
      )}
      {editing && accountId && (
        <KeyDialog
          accountId={accountId}
          orgId={orgId}
          enterpriseManaged={isEnterprise}
          existing={editing}
          orgRole={orgRole}
          onClose={() => setEditing(null)}
        />
      )}
      {spending && accountId && (
        <KeySpendSheet
          accountId={accountId}
          item={spending}
          fallbackCurrency={workspace.billingAccount?.currency}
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
