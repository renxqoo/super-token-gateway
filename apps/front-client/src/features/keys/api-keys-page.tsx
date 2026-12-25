import { createContext, useContext, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { enterpriseApi, keysApi, marketplaceApi, orgsApi } from '@/api'
import { ConfirmAction } from '@gateway/console-ui/form'
import { currencyBadgeLabel } from '@gateway/console-ui/lib/money'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { DataGrid, RowActions } from '@gateway/console-ui/table'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import { Switch } from '@gateway/console-ui/ui/switch'
import { Lock, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { type ApiKeyRecord, type CreateApiKeyResponse } from '@/api/keys'
import { type OrgMember } from '@/api/orgs'
import { useAuthStore } from '@/stores/auth-store'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'
import { useWorkspace } from '@/hooks/use-workspace'
import { PageLayout } from '@/components/page/page-layout'
import { buildApiKeyColumns, isKeyRevoked } from './api-keys-columns'
import { KeyDialog } from './key-dialog'
import { SecretRevealDialog } from './secret-reveal-dialog'

const UNBOUND_MEMBER = '__NONE__'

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
    queryKey: ['client-models', workspace.currency],
    queryFn: () => marketplaceApi.listModels({ currency: workspace.currency }),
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

  const columns = useMemo(
    () =>
      buildApiKeyColumns({
        isPersonal: workspace.isPersonal,
        isTeamMember: workspace.isTeamMember,
        currency: workspace.currency,
        membersById,
        userId,
        userName,
        userEmail,
        renderActions: (record) => <ApiKeyActionsCell record={record} />,
      }),
    [
      workspace.isPersonal,
      workspace.isTeamMember,
      workspace.currency,
      membersById,
      userId,
      userName,
      userEmail,
    ]
  )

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
          refresh={['client-api-keys', 'client-org-rate-limits']}
          onConfirm={() => keysApi.revoke(orgId, revoking.id)}
          onClose={() => setRevoking(null)}
        />
      )}
    </PageLayout>
  )
}
