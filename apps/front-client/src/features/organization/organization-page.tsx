import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { orgsApi } from '@/api'
import {
  ArrowLeftRight,
  Lock,
  LogOut,
  Pencil,
  Plus,
  UserPlus,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  type CreateInvitationResponse,
  type OrgMember,
  type OrgMemberRole,
  type PendingOrgInvitation,
} from '@/api/orgs'
import { useAuthStore } from '@/stores/auth-store'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { currencyBadgeLabel, currencySelectLabel } from '@/lib/money'
import { statusLabel } from '@/lib/status'
import { useCurrencies } from '@/hooks/use-currencies'
import { useWorkspace } from '@/hooks/use-workspace'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid, RowActions } from '@/components/resource-table'
import { AllocationsPanel } from './allocations-panel'
import { BillingProfilePanel } from './billing-profile-panel'
import { invitationDeliveryText, resolveInviteUrl } from './invitation-format'
import { InvitationsPanel } from './invitations-panel'
import { MemberUsagePanel } from './member-usage-panel'
import { OrgAuditPanel } from './org-audit-panel'
import { OrgSecurityPanel } from './org-security-panel'
import { OrganizationDialogs } from './organization-dialogs'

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

  const [creatingOrg, setCreatingOrg] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [switchingCurrency, setSwitchingCurrency] = useState(false)
  const [currencyLockedMessage, setCurrencyLockedMessage] = useState<
    string | null
  >(null)
  const [inviting, setInviting] = useState(false)
  const [accepting, setAccepting] = useState(false)
  const [inviteResult, setInviteResult] =
    useState<CreateInvitationResponse | null>(null)
  const [removingMember, setRemovingMember] = useState<OrgMember | null>(null)
  const [leavingOrg, setLeavingOrg] = useState(false)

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
    onSuccess: ({ data }, inv) => {
      toast.success(`已成功加入组织「${inv.organization_name}」`)
      void queryClient.invalidateQueries({
        queryKey: ['client-pending-invitations'],
      })
      void queryClient.invalidateQueries({ queryKey: ['client-orgs'] })
      if (data.organization_id) {
        workspace.setOrg(data.organization_id)
      }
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
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const memberCols: ColumnDef<OrgMember>[] = [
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
                  memberUpdateMutation.mutate({
                    targetUserId: original.user_id,
                    role: nextRole,
                  }),
              })
            }
          }
        }
        const canSuspend =
          !isSelf &&
          (workspace.isOrgOwner ||
            (workspace.isOrgAdmin && original.role !== 'OWNER'))
        if (canSuspend) {
          actions.push({
            label: isSuspended ? '恢复成员访问' : '暂停成员访问',
            destructive: !isSuspended,
            onSelect: () =>
              memberUpdateMutation.mutate({
                targetUserId: original.user_id,
                suspended: !isSuspended,
              }),
          })
        }
        const canRemove = isSelf
          ? isTeamOrg && !isSoleOwner
          : workspace.isOrgOwner ||
            (workspace.isOrgAdmin && original.role !== 'OWNER')
        if (canRemove) {
          actions.push({
            label: isSelf ? '退出组织' : '移除成员',
            destructive: true,
            onSelect: () => setRemovingMember(original),
          })
        }
        if (actions.length === 0) return null
        return <RowActions actions={actions} />
      },
    },
  ]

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
          <Button variant='outline' onClick={() => setAccepting(true)}>
            接受组织邀请
          </Button>
          {canSelfOnboard && (
            <Button
              variant={hasExistingOrg ? 'outline' : 'default'}
              onClick={() => setCreatingOrg(true)}
            >
              <Plus /> {onboardingLabel}
            </Button>
          )}
          {canLeaveOrg && (
            <Button variant='destructive' onClick={() => setLeavingOrg(true)}>
              <LogOut className='size-4' /> 退出组织
            </Button>
          )}
        </div>
      }
    >
      <SectionCard
        title={isTeamOrg ? '当前组织详情' : '当前个人账户详情'}
        actions={
          workspace.isOrgAdmin && orgQuery.data ? (
            <div className='flex flex-wrap gap-2'>
              <Button
                size='sm'
                variant='outline'
                disabled={isCurrencyLocked}
                title={
                  isCurrencyLocked
                    ? '已发生资金或计费记录，结算币种已自动锁定不可更改'
                    : undefined
                }
                onClick={() => setSwitchingCurrency(true)}
              >
                <ArrowLeftRight /> 切换结算币种
              </Button>
              <Button
                size='sm'
                variant='outline'
                onClick={() => setRenaming(true)}
              >
                <Pencil /> {isTeamOrg ? '重命名组织' : '重命名账户'}
              </Button>
            </div>
          ) : undefined
        }
      >
        {currencyLockedMessage && (
          <Alert
            variant='destructive'
            className='mb-4'
            data-testid='currency-locked-alert'
          >
            <Lock className='size-4' />
            <AlertTitle>结算币种已锁定</AlertTitle>
            <AlertDescription>{currencyLockedMessage}</AlertDescription>
          </Alert>
        )}
        <QueryContent query={orgQuery}>
          {({ organization, role }) => (
            <>
              <DetailList
                items={[
                  {
                    label: isTeamOrg ? '组织名称' : '账户名称',
                    value: organization.name,
                  },
                  {
                    label: isTeamOrg ? '组织 Slug' : '账户 Slug',
                    value: <CopyableText value={organization.slug} />,
                  },
                  {
                    label: isTeamOrg ? '组织类型' : '账户类型',
                    value: (
                      <StatusBadge domain='orgKind' value={organization.kind} />
                    ),
                  },
                  {
                    label: '结算币种',
                    value: (
                      <span className='inline-flex flex-wrap items-center gap-1.5'>
                        <Badge variant='secondary' className='font-mono'>
                          {currencyBadgeLabel(
                            organization.settlement_currency,
                            byCode
                          )}
                        </Badge>
                        {isCurrencyLocked ? (
                          <>
                            <Badge
                              variant='warning'
                              data-testid='currency-locked-badge'
                              className='gap-1 text-[11px]'
                            >
                              <Lock className='size-3' /> 已锁定
                            </Badge>
                            <span className='text-xs text-[var(--text-muted)]'>
                              已发生资金或计费记录，结算币种已自动锁定不可更改
                            </span>
                          </>
                        ) : (
                          <span className='text-xs text-[var(--text-muted)]'>
                            零账务流水前可切换
                          </span>
                        )}
                      </span>
                    ),
                  },
                  ...(organization.customer_group_id
                    ? [
                        {
                          label: '专属客户组',
                          value: (
                            <Badge variant='outline' className='font-mono'>
                              {organization.customer_group_id}
                            </Badge>
                          ),
                        },
                      ]
                    : []),
                  ...(isTeamOrg
                    ? [
                        {
                          label: '我的角色',
                          value: <StatusBadge domain='orgRole' value={role} />,
                        },
                      ]
                    : []),
                  ...(!workspace.isTeamMember && organization.referral_code
                    ? [
                        {
                          label: isTeamOrg ? '组织推荐码' : '个人推荐码',
                          value: (
                            <CopyableText
                              value={organization.referral_code}
                              className='font-mono'
                            />
                          ),
                        },
                      ]
                    : []),
                  ...(organization.referred_by_org_id
                    ? [
                        {
                          label: '推荐来源组织',
                          value: (
                            <span className='inline-flex flex-wrap items-center gap-1.5 text-xs'>
                              <span className='font-medium'>
                                {organization.referred_by_org_name ??
                                  '已绑定推荐组织'}
                              </span>
                              {organization.referred_by_org_slug && (
                                <Badge variant='outline' className='font-mono'>
                                  {organization.referred_by_org_slug}
                                </Badge>
                              )}
                            </span>
                          ),
                        },
                      ]
                    : []),
                  {
                    label: '最大并发配额',
                    value: String(organization.max_concurrency),
                  },
                  {
                    label: '创建时间',
                    value: formatDateTime(organization.created_at),
                  },
                ]}
              />
              {isSoleOwner && (
                <p
                  data-testid='sole-owner-hint'
                  className='mt-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3 py-2 text-xs text-[var(--text-secondary)]'
                >
                  您是当前组织唯一负责人，需先移交或指定其他负责人后方可退出。
                </p>
              )}
            </>
          )}
        </QueryContent>
      </SectionCard>

      {!isTeamOrg && (
        <Alert>
          <AlertTitle>当前为个人账户</AlertTitle>
          <AlertDescription className='mt-1 flex flex-wrap items-center justify-between gap-2 text-xs'>
            <span>
              个人账户仅限单人使用，不支持邀请团队成员或分配成员子配额。如需多人协作、成员预算控制和按成员成本分摊，请开通独立的组织账户（原有个人账户与余额保持不变）。
            </span>
            {canSelfOnboard && (
              <Button
                size='sm'
                variant='outline'
                onClick={() => setCreatingOrg(true)}
              >
                <Plus className='size-3.5' /> {onboardingLabel}
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}

      {(pendingInvitesQuery.data?.items ?? []).length > 0 && (
        <SectionCard
          title='待处理的组织邀请'
          description='以下组织已向您的邮箱发送加入邀请，点击「接受邀请」即可立即加入。'
        >
          <div className='space-y-2.5' data-testid='pending-invitations-list'>
            {(pendingInvitesQuery.data?.items ?? []).map((inv) => (
              <div
                key={inv.id}
                className='flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-3'
              >
                <div className='min-w-0 space-y-1'>
                  <div className='flex flex-wrap items-center gap-2'>
                    <span className='font-medium'>{inv.organization_name}</span>
                    <Badge variant='outline' className='font-mono text-[11px]'>
                      {inv.organization_slug}
                    </Badge>
                    <StatusBadge domain='orgRole' value={inv.role} />
                  </div>
                  <div className='text-xs text-muted-foreground'>
                    邀请人：
                    {inv.invited_by_name ||
                      inv.invited_by_email ||
                      '组织管理员'}
                    {' · '}有效期至 {formatDateTime(inv.expires_at)}
                  </div>
                </div>
                <Button
                  size='sm'
                  disabled={acceptPendingMutation.isPending}
                  onClick={() => acceptPendingMutation.mutate(inv)}
                >
                  接受邀请
                </Button>
              </div>
            ))}
          </div>
        </SectionCard>
      )}

      {inviteResult && (
        <Alert data-testid='invite-created-alert'>
          <AlertTitle>邀请链接已生成（7 天内有效）</AlertTitle>
          <AlertDescription className='mt-2 space-y-2'>
            <div className='text-xs font-medium text-foreground'>
              {invitationDeliveryText(inviteResult.mail_delivery)}
            </div>
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <CopyableText
                value={resolveInviteUrl(
                  inviteResult.invite_url,
                  inviteResult.token
                )}
                className='max-w-full font-mono text-xs break-all'
              />
              <Button
                size='sm'
                variant='ghost'
                onClick={() => setInviteResult(null)}
              >
                关闭
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      )}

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
            <Button size='sm' onClick={() => setInviting(true)}>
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
              onOpenSingleInvite={() => setInviting(true)}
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
        creatingOrg={creatingOrg}
        leavingOrg={leavingOrg}
        renaming={renaming}
        switchingCurrency={switchingCurrency}
        inviting={inviting}
        accepting={accepting}
        removingMember={removingMember}
        onSelectOrg={(nextOrgId) => workspace.setOrg(nextOrgId)}
        onCurrencyLockedMessage={setCurrencyLockedMessage}
        onInviteResult={setInviteResult}
        onCloseCreatingOrg={() => setCreatingOrg(false)}
        onCloseLeavingOrg={() => setLeavingOrg(false)}
        onCloseRenaming={() => setRenaming(false)}
        onCloseSwitchingCurrency={() => setSwitchingCurrency(false)}
        onCloseInviting={() => setInviting(false)}
        onCloseAccepting={() => setAccepting(false)}
        onCloseRemovingMember={() => setRemovingMember(null)}
      />
    </PageLayout>
  )
}
