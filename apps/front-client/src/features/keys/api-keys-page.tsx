import { useMemo, useState } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { enterpriseApi, keysApi, marketplaceApi, orgsApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { KeyRound, Plus } from 'lucide-react'
import {
  type ApiKeyRecord,
  type CreateApiKeyResponse,
  type SpendLimitWindow,
} from '@/api/keys'
import { type OrgMember } from '@/api/orgs'
import { useAuthStore } from '@/stores/auth-store'
import {
  formatDateTime,
  isoToLocalInput,
  localInputToIso,
} from '@/lib/datetime'
import {
  atomsToDecimal,
  currencyBadgeLabel,
  currencyDecimalsFor,
  currencyUnitLabel,
  decimalToAtoms,
  isValidCurrencyAmount,
  resolveCurrencyMetadata,
  type CurrencyCatalog,
} from '@/lib/money'
import { statusLabel } from '@/lib/status'
import { formatTagList, parseTagList } from '@/lib/tags'
import { optionalDateTime, requiredText } from '@/lib/validation'
import { useCurrencies } from '@/hooks/use-currencies'
import { useWorkspace } from '@/hooks/use-workspace'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'
import { TagList } from '@/components/display/tag-list'
import {
  ConfirmAction,
  FormDialog,
  MultiSelectField,
  SelectField,
  TagInputField,
  TextField,
} from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { DataGrid, RowActions } from '@/components/resource-table'

const optionalPosInt = (max: number) =>
  z
    .string()
    .trim()
    .refine(
      (val) =>
        val === '' ||
        (/^[1-9][0-9]*$/.test(val) &&
          Number.isSafeInteger(Number(val)) &&
          Number(val) <= max),
      { error: `请输入 1–${max.toLocaleString()} 的正整数或留空` }
    )

const UNBOUND_MEMBER = '__NONE__'

function createKeySchema(
  currency: SettlementCurrency,
  currencies?: CurrencyCatalog
) {
  const decimals = currencyDecimalsFor(currency, currencies)
  return z.object({
    name: requiredText('密钥名称', 120),
    member_user_id: z.string(),
    tags_text: z.string().superRefine((raw, ctx) => {
      const parsed = parseTagList(raw)
      if (parsed.length > 32) {
        ctx.addIssue({ code: 'custom', message: '最多配置 32 个标签' })
      }
      if (parsed.some((tag) => tag.length > 64)) {
        ctx.addIssue({
          code: 'custom',
          message: '单个标签长度不能超过 64 个字符',
        })
      }
    }),
    allowed_models: z.array(z.string().trim().min(1).max(150)).max(200),
    rpm_limit: optionalPosInt(1_000_000),
    tpm_limit: optionalPosInt(9_007_199_254_740_991),
    max_concurrency: optionalPosInt(100_000),
    spend_limit_decimal: z
      .string()
      .trim()
      .refine(
        (value) =>
          value === '' ||
          isValidCurrencyAmount(
            value,
            currency,
            { allowZero: true },
            currencies
          ),
        { error: `消费上限必须是非负数字（最多 ${decimals} 位小数）` }
      ),
    spend_limit_window: z.enum(['DAILY', 'MONTHLY', 'LIFETIME']),
    expires_at: optionalDateTime,
  })
}

function KeyDialog({
  orgId,
  currency,
  currencies,
  modelOptions,
  memberOptions,
  existing,
  onCreated,
  onClose,
}: {
  orgId: string
  currency: SettlementCurrency
  currencies?: CurrencyCatalog
  modelOptions: { value: string; label: string }[]
  memberOptions: { value: string; label: string }[]
  existing?: ApiKeyRecord
  onCreated?: (created: CreateApiKeyResponse) => void
  onClose: () => void
}) {
  const schema = useMemo(
    () => createKeySchema(currency, currencies),
    [currency, currencies]
  )
  const currencyMeta = resolveCurrencyMetadata(currency, currencies)
  const expiryInput = isoToLocalInput(existing?.expires_at ?? undefined)

  return (
    <FormDialog
      title={existing ? '编辑 API Key' : '创建 API Key'}
      description={
        existing
          ? '更新允许模型、绑定成员子配额、标签、RPM/TPM、最大并发、消费限额或过期时间。'
          : '完整密钥（sk_live_...）仅在创建后展示一次，请立即复制妥善保存。'
      }
      wide
      schema={schema}
      defaultValues={{
        name: existing?.name ?? '',
        member_user_id: existing?.member_user_id ?? UNBOUND_MEMBER,
        tags_text: formatTagList(existing?.tags),
        allowed_models: existing?.allowed_models ?? [],
        rpm_limit: existing?.rpm_limit ? String(existing.rpm_limit) : '',
        tpm_limit: existing?.tpm_limit ? String(existing.tpm_limit) : '',
        max_concurrency: existing?.max_concurrency
          ? String(existing.max_concurrency)
          : '',
        spend_limit_decimal: existing?.spend_limit_atoms
          ? atomsToDecimal(existing.spend_limit_atoms, currency, currencies)
          : '',
        spend_limit_window:
          (existing?.spend_limit_window as SpendLimitWindow | null) ??
          'MONTHLY',
        expires_at: expiryInput,
      }}
      submitText={existing ? '保存修改' : '创建密钥'}
      successText={existing ? 'API Key 已更新' : 'API Key 已创建'}
      refresh={['client-api-keys']}
      onSubmit={(values) => {
        const spendAtoms = values.spend_limit_decimal
          ? decimalToAtoms(
              values.spend_limit_decimal,
              currency,
              { allowZero: true },
              currencies
            )
          : null
        const spendWindow =
          spendAtoms !== null ? values.spend_limit_window : null
        const allowedModels =
          values.allowed_models.length > 0
            ? [...new Set(values.allowed_models)]
            : null
        const memberUserId =
          values.member_user_id && values.member_user_id !== UNBOUND_MEMBER
            ? values.member_user_id
            : null
        const tags = parseTagList(values.tags_text)
        const rpmLimit = values.rpm_limit ? Number(values.rpm_limit) : null
        const tpmLimit = values.tpm_limit ? Number(values.tpm_limit) : null
        const maxConcurrency = values.max_concurrency
          ? Number(values.max_concurrency)
          : null

        if (existing) {
          return keysApi.update(orgId, existing.id, {
            name: values.name,
            member_user_id: memberUserId,
            tags,
            allowed_models: allowedModels,
            rpm_limit: rpmLimit,
            tpm_limit: tpmLimit,
            max_concurrency: maxConcurrency,
            spend_limit_atoms: spendAtoms,
            spend_limit_window: spendWindow,
            ...(values.expires_at !== localInputToIso(expiryInput)
              ? { expires_at: values.expires_at ?? null }
              : {}),
          })
        }
        return keysApi.create(orgId, {
          name: values.name,
          member_user_id: memberUserId,
          tags,
          allowed_models: allowedModels,
          rpm_limit: rpmLimit,
          tpm_limit: tpmLimit,
          max_concurrency: maxConcurrency,
          spend_limit_atoms: spendAtoms,
          spend_limit_window: spendWindow,
          ...(values.expires_at ? { expires_at: values.expires_at } : {}),
        })
      }}
      onDone={({ data }) => {
        if (!existing && 'secret_key' in data) {
          onCreated?.(data as CreateApiKeyResponse)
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
            placeholder='例如：Production Backend'
          />
          <SelectField
            control={control}
            name='member_user_id'
            label='绑定成员子配额（选填）'
            description='绑定后该密钥的推理消费将同步计入该成员的企业子预算配额。'
            options={memberOptions}
          />
          <div className='full'>
            <TagInputField
              control={control}
              name='tags_text'
              label='标签（选填，逗号分隔）'
              placeholder='例如：prod, backend, team-a'
              description='标签将自动透传至请求日志，便于按业务线或环境检索排障。'
            />
          </div>
          <TextField
            control={control}
            name='spend_limit_decimal'
            label={`消费上限（${currencyUnitLabel(currency, currencies)}，留空不限）`}
            placeholder={currencyMeta.kind === 'VIRTUAL' ? '1000' : '50.00'}
          />
          <SelectField
            control={control}
            name='spend_limit_window'
            label='限额周期'
            options={[
              { value: 'DAILY', label: '按天（DAILY）' },
              { value: 'MONTHLY', label: '按月（MONTHLY）' },
              { value: 'LIFETIME', label: '总计（LIFETIME）' },
            ]}
          />
          <TextField
            control={control}
            name='rpm_limit'
            label='RPM 限制（留空不限）'
            placeholder='600'
          />
          <TextField
            control={control}
            name='tpm_limit'
            label='TPM 限制（留空不限）'
            placeholder='1000000'
          />
          <TextField
            control={control}
            name='max_concurrency'
            label='最大并发数（留空继承组织）'
            placeholder='20'
          />
          <TextField
            control={control}
            name='expires_at'
            label='过期时间（选填）'
            type='datetime-local'
          />
          <div className='full'>
            <MultiSelectField
              control={control}
              name='allowed_models'
              label='允许模型白名单（留空允许全部模型）'
              options={modelOptions}
              allowCustom
            />
          </div>
        </>
      )}
    </FormDialog>
  )
}

function SecretRevealDialog({
  created,
  onClose,
}: {
  created: CreateApiKeyResponse
  onClose: () => void
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle className='flex items-center gap-2'>
            <KeyRound className='size-4 text-primary' />
            保存你的新 API Key
          </DialogTitle>
          <DialogDescription>
            密钥「{created.api_key.name}
            」已创建。完整明文密钥仅在此处展示一次，关闭后将无法再次查看。
          </DialogDescription>
        </DialogHeader>
        <Alert>
          <AlertTitle>请立即复制并安全保存</AlertTitle>
          <AlertDescription className='mt-2'>
            <CopyableText
              value={created.secret_key}
              className='max-w-full font-mono text-xs break-all'
            />
          </AlertDescription>
        </Alert>
        <DialogFooter>
          <Button onClick={onClose}>我已安全保存</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ApiKeysPage() {
  const workspace = useWorkspace()
  return <ApiKeysContent key={workspace.orgId ?? 'none'} />
}

function ApiKeysContent() {
  const workspace = useWorkspace()
  const { byCode } = useCurrencies()
  const orgId = workspace.orgId
  const userId = useAuthStore((state) => state.session?.user.id)
  const [search, setSearch] = useState('')
  const [showRevoked, setShowRevoked] = useState(false)
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<ApiKeyRecord | null>(null)
  const [revoking, setRevoking] = useState<ApiKeyRecord | null>(null)
  const [revealed, setRevealed] = useState<CreateApiKeyResponse | null>(null)

  const query = useQuery({
    queryKey: ['client-api-keys', orgId],
    queryFn: () => keysApi.list(orgId!),
    enabled: Boolean(orgId),
  })

  const needsMemberAllocationCheck =
    Boolean(orgId) && workspace.org?.kind === 'TEAM' && !workspace.isOrgAdmin
  const memberAllocQuery = useQuery({
    queryKey: ['client-self-allocation-check', orgId],
    queryFn: () =>
      enterpriseApi.listAllocations(orgId!, { include_revoked: 'false' }),
    enabled: needsMemberAllocationCheck,
  })
  const activeSelfAllocation = useMemo(() => {
    const items = memberAllocQuery.data?.items ?? []
    const refMs = memberAllocQuery.dataUpdatedAt
    return (
      items.find(
        (item) =>
          !item.revoked_at &&
          (!item.expires_at ||
            refMs <= 0 ||
            Date.parse(item.expires_at) > refMs)
      ) ?? null
    )
  }, [memberAllocQuery.data, memberAllocQuery.dataUpdatedAt])

  const modelsQuery = useQuery({
    queryKey: ['client-models'],
    queryFn: () => marketplaceApi.listModels(),
  })

  const membersQuery = useQuery({
    queryKey: ['client-org-members', orgId],
    queryFn: () => orgsApi.listMembers(orgId!),
    enabled: Boolean(orgId),
  })

  const membersById = useMemo(
    () =>
      new Map<string, OrgMember>(
        (membersQuery.data?.items ?? []).map((member) => [
          member.user_id,
          member,
        ])
      ),
    [membersQuery.data]
  )

  const memberOptions = useMemo(() => {
    const items = membersQuery.data?.items ?? []
    const selectable = workspace.isOrgAdmin
      ? items
      : items.filter((member) => member.user_id === userId)
    return [
      { value: UNBOUND_MEMBER, label: '不绑定成员' },
      ...selectable.map((member) => ({
        value: member.user_id,
        label: member.name
          ? `${member.name}${member.email ? ` (${member.email})` : ''}`
          : member.email || member.user_id,
      })),
    ]
  }, [membersQuery.data, workspace.isOrgAdmin, userId])

  const modelOptions = useMemo(
    () =>
      (modelsQuery.data?.items ?? []).map((item) => ({
        value: item.public_id,
        label: `${item.display_name || item.public_id} (${item.public_id})`,
      })),
    [modelsQuery.data]
  )

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase()
    return (query.data?.items ?? []).filter((item) => {
      if (!showRevoked && !item.enabled) return false
      if (
        term &&
        !item.name.toLowerCase().includes(term) &&
        !item.key_prefix.toLowerCase().includes(term) &&
        !(item.tags ?? []).some((tag) => tag.toLowerCase().includes(term))
      ) {
        return false
      }
      return true
    })
  }, [query.data, search, showRevoked])

  const canModifyKey = (record: ApiKeyRecord) =>
    record.enabled &&
    (workspace.isOrgAdmin || record.created_by_user_id === userId)

  const columns: ColumnDef<ApiKeyRecord>[] = [
    { accessorKey: 'name', header: '名称' },
    {
      accessorKey: 'key_prefix',
      header: '密钥前缀',
      cell: ({ row }) => (
        <CopyableText value={row.original.key_prefix} className='font-mono' />
      ),
    },
    {
      id: 'member_user_id',
      header: '绑定成员',
      cell: ({ row }) => {
        const boundId = row.original.member_user_id
        if (!boundId) {
          return <span className='text-xs text-muted-foreground'>未绑定</span>
        }
        const member = membersById.get(boundId)
        const label = member?.name || member?.email || `${boundId.slice(0, 8)}…`
        return (
          <Badge variant='secondary' className='text-xs'>
            {label}
          </Badge>
        )
      },
    },
    {
      id: 'tags',
      header: '标签',
      cell: ({ row }) => <TagList values={row.original.tags} />,
    },
    {
      id: 'allowed_models',
      header: '允许模型',
      cell: ({ row }) =>
        row.original.allowed_models &&
        row.original.allowed_models.length > 0 ? (
          <div className='flex flex-wrap gap-1'>
            {row.original.allowed_models.slice(0, 3).map((model) => (
              <Badge
                key={model}
                variant='outline'
                className='font-mono text-[10px]'
              >
                {model}
              </Badge>
            ))}
            {row.original.allowed_models.length > 3 && (
              <Badge variant='secondary' className='text-[10px]'>
                +{row.original.allowed_models.length - 3}
              </Badge>
            )}
          </div>
        ) : (
          <span className='text-xs text-muted-foreground'>全部模型</span>
        ),
    },
    {
      id: 'limits',
      header: 'RPM / TPM / 并发',
      cell: ({ row }) => {
        const { rpm_limit, tpm_limit, max_concurrency } = row.original
        if (!rpm_limit && !tpm_limit && !max_concurrency) {
          return <span className='text-xs text-muted-foreground'>默认</span>
        }
        return (
          <span className='font-mono text-xs'>
            {rpm_limit ?? '—'} / {tpm_limit ?? '—'} / {max_concurrency ?? '—'}
          </span>
        )
      },
    },
    {
      id: 'spend_limit',
      header: '周期消费 / 上限',
      cell: ({ row }) => {
        if (!row.original.spend_limit_atoms) {
          return <span className='text-xs text-muted-foreground'>不限</span>
        }
        const limitBig = BigInt(row.original.spend_limit_atoms)
        const spentBig = BigInt(row.original.current_spend_atoms ?? '0')
        const pct =
          limitBig > 0n
            ? Math.min(100, Number((spentBig * 10000n) / limitBig) / 100)
            : 0
        const barClass =
          pct >= 100
            ? 'bg-destructive'
            : pct >= 80
              ? 'bg-amber-500'
              : 'bg-emerald-500'
        return (
          <div className='space-y-1 text-xs'>
            <div className='font-mono tabular-nums'>
              <Amount
                atoms={row.original.current_spend_atoms ?? '0'}
                currency={workspace.currency}
              />{' '}
              /{' '}
              <Amount
                atoms={row.original.spend_limit_atoms}
                currency={workspace.currency}
              />
              {row.original.spend_limit_window && (
                <span className='text-muted-foreground'>
                  {' '}
                  ({statusLabel('spendWindow', row.original.spend_limit_window)}
                  {row.original.current_spend_window_key
                    ? ` · ${row.original.current_spend_window_key}`
                    : ''}
                  )
                </span>
              )}
            </div>
            <div className='h-1.5 w-32 overflow-hidden rounded-full bg-muted'>
              <div
                className={`h-full rounded-full ${barClass}`}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        )
      },
    },
    {
      accessorKey: 'enabled',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='enabled' value={row.original.enabled} />
      ),
    },
    {
      accessorKey: 'last_used_at',
      header: '最近调用',
      cell: ({ row }) => formatDateTime(row.original.last_used_at),
    },
    {
      accessorKey: 'expires_at',
      header: '过期时间',
      cell: ({ row }) => formatDateTime(row.original.expires_at),
    },
    {
      id: 'actions',
      cell: ({ row: { original } }) => {
        if (!canModifyKey(original)) return null
        return (
          <RowActions
            actions={[
              {
                label: '编辑',
                onSelect: () => setEditing(original),
              },
              {
                label: '吊销',
                destructive: true,
                onSelect: () => setRevoking(original),
              },
            ]}
          />
        )
      },
    },
  ]

  return (
    <PageLayout
      title='API Keys'
      description={
        <span className='inline-flex flex-wrap items-center gap-2'>
          <span>
            为当前组织签发、配置限流与消费限额、或吊销推理 API
            Key。密钥吊销后立即生效且不可恢复。
          </span>
          <Badge variant='outline' className='font-mono text-xs'>
            {currencyBadgeLabel(workspace.currency, byCode)}
          </Badge>
        </span>
      }
      actions={
        <Button disabled={!orgId} onClick={() => setCreating(true)}>
          <Plus /> 创建 API Key
        </Button>
      }
    >
      {needsMemberAllocationCheck &&
        memberAllocQuery.isSuccess &&
        (!activeSelfAllocation ||
          BigInt(activeSelfAllocation.remaining_atoms) <= 0n) && (
          <Alert variant='destructive'>
            <AlertTitle>当前账号尚未获得可用的企业成员子配额</AlertTitle>
            <AlertDescription className='text-xs'>
              在团队组织中，普通成员创建的 API Key
              会自动绑定个人成员配额。当前你的有效剩余配额为
              0，调用模型时将返回配额不足（402），请联系组织管理员在「组织与团队
              → 成员配额」中为你分配额度。
            </AlertDescription>
          </Alert>
        )}

      <div className='flex flex-wrap items-center justify-between gap-3'>
        <Input
          placeholder='按密钥名称或前缀搜索…'
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className='max-w-xs'
        />
        <div className='flex items-center gap-2'>
          <Switch
            id='show-revoked-keys'
            checked={showRevoked}
            onCheckedChange={setShowRevoked}
          />
          <Label htmlFor='show-revoked-keys' className='text-xs'>
            显示已吊销密钥
          </Label>
        </div>
      </div>

      <QueryContent query={query}>
        {() => (
          <DataGrid
            rows={filtered}
            columns={columns}
            getRowId={(item) => item.id}
            emptyText='暂无 API Key，点击右上角创建一个新的密钥。'
          />
        )}
      </QueryContent>

      {creating && orgId && (
        <KeyDialog
          orgId={orgId}
          currency={workspace.currency}
          currencies={byCode}
          modelOptions={modelOptions}
          memberOptions={memberOptions}
          onCreated={(created) => setRevealed(created)}
          onClose={() => setCreating(false)}
        />
      )}
      {editing && orgId && (
        <KeyDialog
          orgId={orgId}
          currency={workspace.currency}
          currencies={byCode}
          modelOptions={modelOptions}
          memberOptions={memberOptions}
          existing={editing}
          onClose={() => setEditing(null)}
        />
      )}
      {revealed && (
        <SecretRevealDialog
          created={revealed}
          onClose={() => setRevealed(null)}
        />
      )}
      {revoking && orgId && (
        <ConfirmAction
          title='吊销 API Key'
          description={`吊销后「${revoking.name}」（${revoking.key_prefix}）将立即失效且无法重新启用。`}
          confirmText='确认吊销'
          destructive
          successText='API Key 已吊销'
          refresh={['client-api-keys']}
          onConfirm={() => keysApi.revoke(orgId, revoking.id)}
          onClose={() => setRevoking(null)}
        />
      )}
    </PageLayout>
  )
}
