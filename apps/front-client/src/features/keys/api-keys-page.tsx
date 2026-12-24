import { createContext, useContext, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { enterpriseApi, keysApi, marketplaceApi, orgsApi } from '@/api'
import { Copy, KeyRound, Lock, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { type ApiKeyRecord, type CreateApiKeyResponse } from '@/api/keys'
import { type OrgMember } from '@/api/orgs'
import { useAuthStore } from '@/stores/auth-store'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { currencyBadgeLabel } from '@/lib/money'
import { statusLabel } from '@/lib/status'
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
import { ConfirmAction } from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { DataGrid, RowActions } from '@/components/resource-table'
import { KeyDialog } from './key-dialog'

const UNBOUND_MEMBER = '__NONE__'

function isKeyRevoked(record: ApiKeyRecord) {
  return Boolean(record.revoked_at)
}

type ApiKeyActionsContextValue = {
  isToggling: boolean
  isTeamMember: boolean
  isOrgAdmin: boolean
  userId?: string
  onEdit: (record: ApiKeyRecord) => void
  onToggle: (record: ApiKeyRecord) => void
  onRevoke: (record: ApiKeyRecord) => void
}

const ApiKeyActionsContext = createContext<ApiKeyActionsContextValue | null>(
  null
)

function ApiKeyActionsCell({ record }: { record: ApiKeyRecord }) {
  const ctx = useContext(ApiKeyActionsContext)
  if (!ctx) return null
  const canModify =
    !isKeyRevoked(record) &&
    (ctx.isOrgAdmin || record.created_by_user_id === ctx.userId)
  if (!canModify) return null
  const adminLocked =
    ctx.isTeamMember && !record.enabled && Boolean(record.disabled_by_admin)
  return (
    <RowActions
      actions={[
        {
          label: '编辑',
          onSelect: () => ctx.onEdit(record),
        },
        {
          label: record.enabled ? '禁用' : '启用',
          disabled: ctx.isToggling || adminLocked,
          title: adminLocked
            ? '该密钥已被管理员禁用，请联系组织管理员恢复'
            : undefined,
          onSelect: () => ctx.onToggle(record),
        },
        {
          label: '吊销',
          destructive: true,
          onSelect: () => ctx.onRevoke(record),
        },
      ]}
    />
  )
}

function SecretRevealDialog({
  created,
  onClose,
}: {
  created: CreateApiKeyResponse
  onClose: () => void
}) {
  const secretKey = created.secret_key
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className='overflow-hidden sm:max-w-lg'>
        <DialogHeader className='min-w-0'>
          <DialogTitle className='flex items-center gap-2'>
            <KeyRound className='size-4 shrink-0 text-primary' />
            保存你的新 API Key
          </DialogTitle>
          <DialogDescription className='break-words'>
            密钥「{created.api_key.name}
            」已创建。完整明文密钥仅在此处展示一次，关闭后将无法再次查看。
          </DialogDescription>
        </DialogHeader>
        <Alert className='min-w-0 overflow-hidden'>
          <AlertTitle>请立即复制并安全保存</AlertTitle>
          <AlertDescription className='mt-2 min-w-0'>
            <div className='flex w-full min-w-0 items-start gap-2 rounded-md border bg-muted/40 px-2.5 py-2'>
              <code className='min-w-0 flex-1 font-mono text-xs break-all select-all'>
                {secretKey}
              </code>
              <Button
                type='button'
                size='icon'
                variant='ghost'
                className='size-6 shrink-0'
                aria-label={`复制 ${secretKey}`}
                onClick={() => {
                  void navigator.clipboard
                    .writeText(secretKey)
                    .then(() => toast.success('密钥已复制'))
                    .catch(() => toast.error('复制失败，请手动选择文本复制'))
                }}
              >
                <Copy className='size-3.5' />
              </Button>
            </div>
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
  const queryClient = useQueryClient()
  const orgId = workspace.orgId
  const userId = useAuthStore((state) => state.session?.user.id)
  const userName = useAuthStore((state) => state.session?.user.name)
  const userEmail = useAuthStore((state) => state.session?.user.email)
  const [search, setSearch] = useState('')
  const [showRevoked, setShowRevoked] = useState(false)
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<ApiKeyRecord | null>(null)
  const [revoking, setRevoking] = useState<ApiKeyRecord | null>(null)
  const [revealed, setRevealed] = useState<CreateApiKeyResponse | null>(null)

  const toggleEnabledMutation = useMutation({
    mutationFn: ({ key, enabled }: { key: ApiKeyRecord; enabled: boolean }) =>
      keysApi.update(orgId!, key.id, { enabled }),
    onSuccess: (_res, vars) => {
      toast.success(
        vars.enabled
          ? `密钥「${vars.key.name}」已启用`
          : `密钥「${vars.key.name}」已禁用`
      )
      void queryClient.invalidateQueries({
        queryKey: ['client-api-keys', orgId],
      })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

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
    enabled: Boolean(orgId) && workspace.isOrgAdmin,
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
      {
        value: UNBOUND_MEMBER,
        label: '不绑定成员（组织公共密钥，不计入成员子配额）',
      },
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

  const memberKeyCreationBlocked =
    workspace.isTeamMember && workspace.org?.allow_member_key_creation === false

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase()
    return (query.data?.items ?? []).filter((item) => {
      if (!showRevoked && isKeyRevoked(item)) return false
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

  const toggleEnabled = toggleEnabledMutation.mutate
  const toggleEnabledPending = toggleEnabledMutation.isPending

  const actionsContextValue = useMemo<ApiKeyActionsContextValue>(
    () => ({
      isToggling: toggleEnabledPending,
      isTeamMember: workspace.isTeamMember,
      isOrgAdmin: workspace.isOrgAdmin,
      userId,
      onEdit: setEditing,
      onToggle: (record) =>
        toggleEnabled({ key: record, enabled: !record.enabled }),
      onRevoke: setRevoking,
    }),
    [
      toggleEnabledPending,
      workspace.isTeamMember,
      workspace.isOrgAdmin,
      userId,
      toggleEnabled,
    ]
  )

  const columns = useMemo<ColumnDef<ApiKeyRecord>[]>(() => {
    const isLockedByAdmin = (record: ApiKeyRecord) =>
      workspace.isTeamMember &&
      !record.enabled &&
      Boolean(record.disabled_by_admin)

    return [
      { accessorKey: 'name', header: '名称' },
      {
        accessorKey: 'key_prefix',
        header: '密钥前缀',
        cell: ({ row }) => (
          <CopyableText value={row.original.key_prefix} className='font-mono' />
        ),
      },
      ...(workspace.isPersonal
        ? []
        : [
            {
              id: 'member_user_id',
              header: '绑定成员',
              cell: ({ row }) => {
                const boundId = row.original.member_user_id
                if (!boundId) {
                  return (
                    <span className='text-xs text-muted-foreground'>
                      未绑定
                    </span>
                  )
                }
                const member = membersById.get(boundId)
                const selfFallback =
                  boundId === userId ? userName || userEmail || '本人' : null
                const label =
                  member?.name ||
                  member?.email ||
                  selfFallback ||
                  `${boundId.slice(0, 8)}…`
                return (
                  <Badge variant='secondary' className='text-xs'>
                    {label}
                  </Badge>
                )
              },
            } satisfies ColumnDef<ApiKeyRecord>,
          ]),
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
            const totalSpent =
              row.original.total_spend_atoms ?? row.original.current_spend_atoms
            if (totalSpent && BigInt(totalSpent) > 0n) {
              return (
                <div className='text-xs'>
                  <span className='font-mono tabular-nums'>
                    <Amount atoms={totalSpent} currency={workspace.currency} />
                  </span>
                  <span className='text-muted-foreground'> / 不限</span>
                </div>
              )
            }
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
                    (
                    {statusLabel(
                      'spendWindow',
                      row.original.spend_limit_window
                    )}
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
        cell: ({ row }) => {
          const keyStatus = isKeyRevoked(row.original)
            ? 'REVOKED'
            : row.original.enabled
              ? 'ACTIVE'
              : 'DISABLED'
          const adminLocked = isLockedByAdmin(row.original)
          return (
            <div className='space-y-1'>
              <StatusBadge domain='keyStatus' value={keyStatus} />
              {adminLocked && (
                <div className='text-[11px] text-[var(--status-warning)]'>
                  该密钥已被管理员禁用，请联系组织管理员恢复
                </div>
              )}
            </div>
          )
        },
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
        cell: ({ row: { original } }) => (
          <ApiKeyActionsCell record={original} />
        ),
      },
    ]
  }, [
    workspace.isPersonal,
    workspace.isTeamMember,
    workspace.currency,
    membersById,
    userId,
    userName,
    userEmail,
  ])

  return (
    <PageLayout
      title='API Keys'
      description={
        <span className='inline-flex flex-wrap items-center gap-2'>
          <span>
            {workspace.isPersonal
              ? '为当前个人空间签发、配置限流与消费限额、启停或吊销推理 API Key。密钥吊销后立即生效且不可恢复。'
              : '为当前组织签发、配置限流与消费限额、启停或吊销推理 API Key。密钥吊销后立即生效且不可恢复。'}
          </span>
          <Badge variant='outline' className='font-mono text-xs'>
            {currencyBadgeLabel(workspace.currency, byCode)}
          </Badge>
        </span>
      }
      actions={
        <Button
          disabled={!orgId || memberKeyCreationBlocked}
          title={
            memberKeyCreationBlocked
              ? '当前组织策略已禁止普通成员自主创建密钥，请联系组织管理员代建'
              : undefined
          }
          onClick={() => setCreating(true)}
        >
          <Plus /> 创建 API Key
        </Button>
      }
    >
      {memberKeyCreationBlocked && (
        <Alert data-testid='member-key-creation-blocked-alert'>
          <Lock className='size-4' />
          <AlertTitle>当前组织已限制成员自主创建 API Key</AlertTitle>
          <AlertDescription className='text-xs'>
            当前组织策略已禁止普通成员自主创建密钥，请联系组织管理员代建。
          </AlertDescription>
        </Alert>
      )}
      {needsMemberAllocationCheck &&
        memberAllocQuery.isSuccess &&
        (!activeSelfAllocation ||
          BigInt(activeSelfAllocation.remaining_atoms) <= 0n) && (
          <Alert variant='destructive'>
            <AlertTitle>当前账号尚未获得可用的组织成员子配额</AlertTitle>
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
          <ApiKeyActionsContext.Provider value={actionsContextValue}>
            <DataGrid
              rows={filtered}
              columns={columns}
              getRowId={(item) => item.id}
              emptyText='暂无 API Key，点击右上角创建一个新的密钥。'
            />
          </ApiKeyActionsContext.Provider>
        )}
      </QueryContent>

      {creating && orgId && (
        <KeyDialog
          orgId={orgId}
          orgName={workspace.org?.name ?? ''}
          orgKind={workspace.org?.kind ?? 'TEAM'}
          isTeamMember={workspace.isTeamMember}
          myAllocation={workspace.org?.my_allocation ?? null}
          currency={workspace.currency}
          currencies={byCode}
          models={modelsQuery.data?.items ?? []}
          modelOptions={modelOptions}
          memberOptions={memberOptions}
          canEditModelLimits={workspace.isOrgAdmin}
          onCreated={(created) => setRevealed(created)}
          onClose={() => setCreating(false)}
        />
      )}
      {editing && orgId && (
        <KeyDialog
          orgId={orgId}
          orgName={workspace.org?.name ?? ''}
          orgKind={workspace.org?.kind ?? 'TEAM'}
          isTeamMember={workspace.isTeamMember}
          myAllocation={workspace.org?.my_allocation ?? null}
          currency={workspace.currency}
          currencies={byCode}
          models={modelsQuery.data?.items ?? []}
          modelOptions={modelOptions}
          memberOptions={memberOptions}
          canEditModelLimits={workspace.isOrgAdmin}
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
