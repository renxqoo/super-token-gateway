import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { orgsApi } from '@/api'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { currencySelectLabel } from '@gateway/console-ui/lib/money'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { DataGrid, RowActions } from '@gateway/console-ui/table'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@gateway/console-ui/ui/tabs'
import { LogOut, Plus, UserPlus } from 'lucide-react'
import { toast } from 'sonner'
import {
  type CreateInvitationResponse,
  type OrgMember,
  type OrgMemberRole,
  type PendingOrgInvitation,
} from '@/api/orgs'
import { useAuthStore } from '@/stores/auth-store'
import { describeError } from '@/lib/api-error'
import { statusLabel } from '@/lib/status'
import { useCurrencies } from '@/hooks/use-currencies'
import { useWorkspace } from '@/hooks/use-workspace'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { AllocationsPanel } from './allocations-panel'
import { BillingProfilePanel } from './billing-profile-panel'
import { InvitationsPanel } from './invitations-panel'
import { MemberUsagePanel } from './member-usage-panel'
import { OrgAuditPanel } from './org-audit-panel'
import { OrgDetailsSection } from './org-details-section'
import { OrgSecurityPanel } from './org-security-panel'
import { OrganizationDialogs, type OrgModalState } from './organization-dialogs'

export function OrganizationPage() {
  const workspace = useWorkspace()
  return <OrganizationContent key={workspace.orgId ?? 'none'} />
}

function OrganizationContent() {
  const workspace = useWorkspace()
  const { settlementCurrencies, byCode } = useCurrencies()
  const orgId = workspace.orgId
  const userId = useAuthStore((state) => state.session?.user.id)
  const queryClient = useQueryClient()

  const [modal, setModal] = useState<OrgModalState>(null)
  const [currencyLockedMessage, setCurrencyLockedMessage] = useState<
    string | null
  >(null)
  const [inviteResult, setInviteResult] =
    useState<CreateInvitationResponse | null>(null)

  const currencyOptions = useMemo(
    () =>
      settlementCurrencies.map((item) => ({
        value: item.code,
        label: currencySelectLabel(item),
      })),
    [settlementCurrencies]
  )

  const orgQuery = useQuery({
    queryKey: ['client-org', orgId],
    queryFn: () => orgsApi.getOrg(orgId!),
    enabled: Boolean(orgId),
  })

  const pendingInvitesQuery = useQuery({
    queryKey: ['client-pending-invitations'],
    queryFn: () => orgsApi.getPendingInvitations(),
    retry: false,
  })

  const acceptPendingMutation = useMutation({
    mutationFn: (inv: PendingOrgInvitation) =>
      orgsApi.acceptInvitationById(inv.id),
    onSuccess: async ({ data }, inv) => {
      toast.success(`已成功加入组织「${inv.organization_name}」`)
      void queryClient.invalidateQueries({
        queryKey: ['client-pending-invitations'],
      })
      if (data.organization_id) {
        workspace.setOrg(data.organization_id)
      }
      await queryClient.refetchQueries({ queryKey: ['client-orgs'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const orgKind =
    orgQuery.data?.organization.kind ?? workspace.org?.kind ?? 'TEAM'
  const isTeamOrg = orgKind === 'TEAM'

  const membersQuery = useQuery({
    queryKey: ['client-org-members', orgId],
    queryFn: () => orgsApi.listMembers(orgId!),
    enabled: Boolean(orgId) && isTeamOrg && workspace.isOrgAdmin,
  })

  const activeOwnerCount = useMemo(
    () =>
      (membersQuery.data?.items ?? []).filter(
        (member) => member.role === 'OWNER' && !member.suspended
      ).length,
    [membersQuery.data]
  )
  const isCurrencyLocked = Boolean(
    orgQuery.data?.currency_locked || currencyLockedMessage
  )
  const isSoleOwner =
    isTeamOrg &&
    workspace.isOrgOwner &&
    (!membersQuery.isSuccess || activeOwnerCount <= 1)
  const canLeaveOrg = isTeamOrg && !isSoleOwner && Boolean(orgId && userId)
  const canSelfOnboard = workspace.onboardingMode !== 'ADMIN_ONLY'
  const hasExistingOrg = workspace.hasOwnedTeamOrg || isTeamOrg
  const onboardingLabel =
    workspace.onboardingMode === 'AUTO'
      ? hasExistingOrg
        ? '新建组织'
        : '开通组织账户'
      : hasExistingOrg
        ? '申请新组织'
        : '申请开通组织'

  const memberUpdateMutation = useMutation({
    mutationFn: ({
      targetUserId,
      role,
      suspended,
    }: {
      targetUserId: string
      role?: OrgMemberRole
      suspended?: boolean
    }) =>
      orgsApi.updateMember(orgId!, targetUserId, {
        ...(role !== undefined ? { role } : {}),
        ...(suspended !== undefined ? { suspended } : {}),
      }),
    onSuccess: (_res, vars) => {
      if (vars.suspended !== undefined && vars.role === undefined) {
        toast.success(vars.suspended ? '成员已暂停访问' : '成员已恢复访问')
      } else {
        toast.success('成员角色已更新')
      }
      void queryClient.invalidateQueries({ queryKey: ['client-org-members'] })
      void queryClient.invalidateQueries({
        queryKey: ['client-org-member-usage'],
      })
      void queryClient.invalidateQueries({
        queryKey: ['client-org-allocations'],
      })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const updateMember = memberUpdateMutation.mutate

  const memberCols = useMemo<ColumnDef<OrgMember>[]>(
    () => [
      {
        accessorKey: 'name',
        header: '成员名称',
        cell: ({ row }) => row.original.name || '—',
      },
      {
        accessorKey: 'email',
        header: '邮箱',
        cell: ({ row }) => row.original.email || '—',
      },
      {
        accessorKey: 'role',
        header: '角色',
        cell: ({ row }) => (
          <StatusBadge domain='orgRole' value={row.original.role} />
        ),
      },
      {
        id: 'status',
        header: '状态',
        cell: ({ row }) => (
          <StatusBadge
            domain='memberSuspended'
            value={Boolean(row.original.suspended)}
          />
        ),
      },
      {
        accessorKey: 'created_at',
        header: '加入时间',
        cell: ({ row }) => formatDateTime(row.original.created_at),
      },
      {
        id: 'actions',
        cell: ({ row: { original } }) => {
          if (!isTeamOrg) return null
          const isSelf = original.user_id === userId
          const isSuspended = Boolean(original.suspended)
          const canManageTarget =
            workspace.isOrgOwner ||
            (workspace.isOrgAdmin && original.role !== 'OWNER')
          const actions: {
            label: string
            destructive?: boolean
            onSelect: () => void
          }[] = []
          if (workspace.isOrgOwner && !isSelf) {
            for (const nextRole of ['OWNER', 'ADMIN', 'MEMBER'] as const) {
              if (nextRole !== original.role) {
                actions.push({
                  label: `设为${statusLabel('orgRole', nextRole)}`,
                  onSelect: () =>
                    updateMember({
                      targetUserId: original.user_id,
                      role: nextRole,
                    }),
                })
              }
            }
          }
          if (!isSelf && canManageTarget) {
            actions.push({
              label: isSuspended ? '恢复成员访问' : '暂停成员访问',
              destructive: !isSuspended,
              onSelect: () =>
                updateMember({
                  targetUserId: original.user_id,
                  suspended: !isSuspended,
                }),
            })
          }
          if (isSelf ? isTeamOrg && !isSoleOwner : canManageTarget) {
            actions.push({
              label: isSelf ? '退出组织' : '移除成员',
              destructive: true,
              onSelect: () =>
                setModal({ kind: 'remove-member', member: original }),
            })
          }
          return actions.length > 0 ? <RowActions actions={actions} /> : null
        },
      },
    ],
    [
      isTeamOrg,
      userId,
      workspace.isOrgOwner,
      workspace.isOrgAdmin,
      isSoleOwner,
      updateMember,
    ]
  )

  return (
    <PageLayout
      title={isTeamOrg ? '组织与团队' : '个人账户设置'}
      description={
        isTeamOrg
          ? '管理当前组织信息、团队成员权限、成员子配额、批量邀请与用量分摊，或创建新的独立结算团队组织。'
          : '管理当前个人账户信息、结算币种、开票资料、安全限流与操作审计日志，或开通独立的组织账户。'
      }
      actions={
        <div className='flex flex-wrap gap-2'>
          <Button
            variant='outline'
            onClick={() => setModal({ kind: 'accept-invite' })}
          >
            接受组织邀请
          </Button>
          {canSelfOnboard && (
            <Button
              variant={hasExistingOrg ? 'outline' : 'default'}
              onClick={() => setModal({ kind: 'create-org' })}
            >
              <Plus /> {onboardingLabel}
            </Button>
          )}
          {canLeaveOrg && (
            <Button
              variant='destructive'
              onClick={() => setModal({ kind: 'leave-org' })}
            >
              <LogOut className='size-4' /> 退出组织
            </Button>
          )}
        </div>
      }
    >
      <OrgDetailsSection
        orgQuery={orgQuery}
        isTeamOrg={isTeamOrg}
        isOrgAdmin={workspace.isOrgAdmin}
        isTeamMember={workspace.isTeamMember}
        isCurrencyLocked={isCurrencyLocked}
        isSoleOwner={isSoleOwner}
        canSelfOnboard={canSelfOnboard}
        onboardingLabel={onboardingLabel}
        currencyLockedMessage={currencyLockedMessage}
        currenciesByCode={byCode}
        pendingInvites={pendingInvitesQuery.data?.items ?? []}
        acceptingPending={acceptPendingMutation.isPending}
        inviteResult={inviteResult}
        onSwitchCurrency={() => setModal({ kind: 'switch-currency' })}
        onRename={() => setModal({ kind: 'rename' })}
        onCreateOrg={() => setModal({ kind: 'create-org' })}
        onAcceptPending={(inv) => acceptPendingMutation.mutate(inv)}
        onDismissInviteResult={() => setInviteResult(null)}
      />

      <Tabs
        key={`${orgId ?? 'none'}:${orgKind}:${workspace.isTeamMember ? 'member' : 'admin'}`}
        defaultValue={
          workspace.isTeamMember
            ? 'allocations'
            : isTeamOrg
              ? 'members'
              : workspace.isOrgAdmin
                ? 'billing-profile'
                : 'security'
        }
        className='gap-4'
      >
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <TabsList className='h-auto flex-wrap'>
            {isTeamOrg && workspace.isOrgAdmin && (
              <TabsTrigger value='members'>团队成员</TabsTrigger>
            )}
            {isTeamOrg && workspace.isOrgAdmin && (
              <TabsTrigger value='invitations'>邀请记录</TabsTrigger>
            )}
            {isTeamOrg && (
              <TabsTrigger value='allocations'>成员配额</TabsTrigger>
            )}
            {isTeamOrg && (
              <TabsTrigger value='member-usage'>成员用量分摊</TabsTrigger>
            )}
            {workspace.isOrgAdmin && (
              <TabsTrigger value='billing-profile'>开票资料</TabsTrigger>
            )}
            <TabsTrigger value='security'>安全与限流配额</TabsTrigger>
            {workspace.isOrgAdmin && (
              <TabsTrigger value='audit-logs'>
                {isTeamOrg ? '组织审计日志' : '操作审计日志'}
              </TabsTrigger>
            )}
          </TabsList>
          {isTeamOrg && workspace.isOrgAdmin && orgId && (
            <Button size='sm' onClick={() => setModal({ kind: 'invite' })}>
              <UserPlus /> 邀请成员
            </Button>
          )}
        </div>

        {isTeamOrg && workspace.isOrgAdmin && (
          <TabsContent value='members'>
            <QueryContent query={membersQuery}>
              {({ items }) => (
                <DataGrid
                  rows={items}
                  columns={memberCols}
                  getRowId={(item) => item.user_id}
                  emptyText='暂无组织成员。'
                />
              )}
            </QueryContent>
          </TabsContent>
        )}

        {isTeamOrg && workspace.isOrgAdmin && orgId && (
          <TabsContent value='invitations'>
            <InvitationsPanel
              orgId={orgId}
              isOrgOwner={workspace.isOrgOwner}
              onOpenSingleInvite={() => setModal({ kind: 'invite' })}
              onNewInviteResult={setInviteResult}
            />
          </TabsContent>
        )}

        {isTeamOrg && orgId && (
          <TabsContent value='allocations'>
            <AllocationsPanel
              orgId={orgId}
              currency={workspace.currency}
              currencies={byCode}
              members={membersQuery.data?.items ?? []}
              canManage={workspace.isOrgAdmin}
            />
          </TabsContent>
        )}

        {isTeamOrg && orgId && (
          <TabsContent value='member-usage'>
            <MemberUsagePanel orgId={orgId} />
          </TabsContent>
        )}

        {workspace.isOrgAdmin && (
          <TabsContent value='billing-profile'>
            {orgId && (
              <BillingProfilePanel
                orgId={orgId}
                isPersonal={!isTeamOrg}
                canEdit={workspace.isOrgAdmin}
              />
            )}
          </TabsContent>
        )}

        <TabsContent value='security'>
          {orgId && orgQuery.data && (
            <OrgSecurityPanel
              key={`${orgId}:${(orgQuery.data.organization.allowed_ip_cidrs ?? []).join(',')}:${String(orgQuery.data.organization.enforce_ip_allowlist_on_console)}:${String(orgQuery.data.organization.allow_member_key_creation)}`}
              orgId={orgId}
              organization={orgQuery.data.organization}
              requestIp={orgQuery.data.request_ip}
              canEdit={workspace.isOrgAdmin}
            />
          )}
        </TabsContent>

        {workspace.isOrgAdmin && (
          <TabsContent value='audit-logs'>
            {orgId && <OrgAuditPanel orgId={orgId} isPersonal={!isTeamOrg} />}
          </TabsContent>
        )}
      </Tabs>

      <OrganizationDialogs
        modal={modal}
        onClose={() => setModal(null)}
        orgId={orgId}
        userId={userId}
        organization={orgQuery.data?.organization}
        fallbackOrgName={workspace.org?.name}
        isTeamOrg={isTeamOrg}
        isOrgOwner={workspace.isOrgOwner}
        isCurrencyLocked={isCurrencyLocked}
        canSelfOnboard={canSelfOnboard}
        hasExistingOrg={hasExistingOrg}
        onboardingMode={workspace.onboardingMode}
        currencyOptions={currencyOptions}
        onSelectOrg={(nextOrgId) => workspace.setOrg(nextOrgId)}
        onCurrencyLockedMessage={setCurrencyLockedMessage}
        onInviteResult={setInviteResult}
      />
    </PageLayout>
  )
}
