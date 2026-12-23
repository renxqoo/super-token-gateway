import { useMemo, useState } from 'react'
import { z } from 'zod'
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
import { type OrgMember, type OrgMemberRole } from '@/api/orgs'
import { useAuthStore } from '@/stores/auth-store'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { currencyBadgeLabel, currencySelectLabel } from '@/lib/money'
import { statusLabel } from '@/lib/status'
import { currencyCodeSchema, emailSchema, requiredText } from '@/lib/validation'
import { useCurrencies } from '@/hooks/use-currencies'
import { useWorkspace } from '@/hooks/use-workspace'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { StatusBadge } from '@/components/display/status-badge'
import {
  ConfirmAction,
  FormDialog,
  SelectField,
  TextField,
} from '@/components/form'
import { EnterpriseApplicationDialog } from '@/components/layout/enterprise-application-dialog'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid, RowActions } from '@/components/resource-table'
import { AllocationsPanel } from './allocations-panel'
import { BillingProfilePanel } from './billing-profile-panel'
import { InvitationsPanel } from './invitations-panel'
import { MemberUsagePanel } from './member-usage-panel'
import { OrgAuditPanel } from './org-audit-panel'
import { OrgSecurityPanel } from './org-security-panel'

const renameSchema = z.object({
  name: requiredText('组织名称', 120),
})

const switchCurrencySchema = z.object({
  settlement_currency: currencyCodeSchema,
})

const inviteSchema = z.object({
  email: emailSchema,
  role: z.enum(['OWNER', 'ADMIN', 'MEMBER']),
})

const acceptInviteSchema = z.object({
  token: z.string().trim().min(16, '请填写有效的邀请令牌').max(256),
})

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
  const [inviteToken, setInviteToken] = useState<string | null>(null)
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
  const membersQuery = useQuery({
    queryKey: ['client-org-members', orgId],
    queryFn: () => orgsApi.listMembers(orgId!),
    enabled: Boolean(orgId) && workspace.isOrgAdmin,
  })

  const orgKind =
    orgQuery.data?.organization.kind ?? workspace.org?.kind ?? 'TEAM'
  const isTeamOrg = orgKind === 'TEAM'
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
        const canRemove =
          isSelf ||
          workspace.isOrgOwner ||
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
      title='组织与团队'
      description='管理当前组织信息、团队成员权限、成员子配额、批量邀请与用量分摊，或创建新的独立结算团队组织。'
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
          {workspace.isTeamMember && orgId && userId && (
            <Button variant='destructive' onClick={() => setLeavingOrg(true)}>
              <LogOut className='size-4' /> 退出组织
            </Button>
          )}
        </div>
      }
    >
      <SectionCard
        title='当前组织详情'
        actions={
          workspace.isOrgAdmin && orgQuery.data ? (
            <div className='flex flex-wrap gap-2'>
              <Button
                size='sm'
                variant='outline'
                onClick={() => setSwitchingCurrency(true)}
              >
                <ArrowLeftRight /> 切换结算币种
              </Button>
              <Button
                size='sm'
                variant='outline'
                onClick={() => setRenaming(true)}
              >
                <Pencil /> 重命名组织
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
            <DetailList
              items={[
                { label: '组织名称', value: organization.name },
                {
                  label: '组织 Slug',
                  value: <CopyableText value={organization.slug} />,
                },
                {
                  label: '组织类型',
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
                      <span className='inline-flex items-center gap-1 text-xs text-muted-foreground'>
                        {currencyLockedMessage ? (
                          <>
                            <Lock className='size-3' /> 已有账务活动，已锁定
                          </>
                        ) : (
                          '零账务流水前可切换'
                        )}
                      </span>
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
                {
                  label: '我的角色',
                  value: <StatusBadge domain='orgRole' value={role} />,
                },
                ...(!workspace.isTeamMember
                  ? [
                      {
                        label: '组织推荐码',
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

      {inviteToken && (
        <Alert>
          <AlertTitle>邀请链接已生成（7 天内有效，已入队邮件通知）</AlertTitle>
          <AlertDescription className='mt-2 flex flex-wrap items-center justify-between gap-2'>
            <CopyableText
              value={`${window.location.origin}/join?token=${encodeURIComponent(inviteToken)}`}
              className='max-w-full font-mono text-xs break-all'
            />
            <Button
              size='sm'
              variant='ghost'
              onClick={() => setInviteToken(null)}
            >
              关闭
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <Tabs
        defaultValue={workspace.isTeamMember ? 'allocations' : 'members'}
        className='gap-4'
      >
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <TabsList className='h-auto flex-wrap'>
            {workspace.isOrgAdmin && (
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
              <TabsTrigger value='audit-logs'>组织审计日志</TabsTrigger>
            )}
          </TabsList>
          {isTeamOrg && workspace.isOrgAdmin && orgId && (
            <Button size='sm' onClick={() => setInviting(true)}>
              <UserPlus /> 邀请成员
            </Button>
          )}
        </div>

        {workspace.isOrgAdmin && (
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
              onNewInviteToken={setInviteToken}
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
                canEdit={workspace.isOrgAdmin}
              />
            )}
          </TabsContent>
        )}

        <TabsContent value='security'>
          {orgId && orgQuery.data && (
            <OrgSecurityPanel
              key={`${orgId}:${(orgQuery.data.organization.allowed_ip_cidrs ?? []).join(',')}:${String(orgQuery.data.organization.enforce_ip_allowlist_on_console)}`}
              orgId={orgId}
              organization={orgQuery.data.organization}
              requestIp={orgQuery.data.request_ip}
              canEdit={workspace.isOrgAdmin}
            />
          )}
        </TabsContent>

        {workspace.isOrgAdmin && (
          <TabsContent value='audit-logs'>
            {orgId && <OrgAuditPanel orgId={orgId} />}
          </TabsContent>
        )}
      </Tabs>

      {creatingOrg && canSelfOnboard && (
        <EnterpriseApplicationDialog
          mode={workspace.onboardingMode}
          isAdditional={hasExistingOrg}
          onCreated={(org) => workspace.setOrg(org.id)}
          onClose={() => setCreatingOrg(false)}
        />
      )}

      {leavingOrg && orgId && userId && (
        <ConfirmAction
          title='退出组织'
          description={`确认退出组织「${orgQuery.data?.organization.name ?? workspace.org?.name ?? ''}」吗？你在该组织下创建的 API Key 与未消耗的组织子配额将被立即吊销，你的个人账户与余额不受任何影响。`}
          confirmText='确认退出'
          destructive
          successText='已退出组织'
          refresh={['client-orgs']}
          onConfirm={() => orgsApi.removeMember(orgId, userId)}
          onClose={() => setLeavingOrg(false)}
        />
      )}

      {renaming && orgId && orgQuery.data && (
        <FormDialog
          title='重命名组织'
          description='修改当前组织的显示名称。'
          schema={renameSchema}
          defaultValues={{ name: orgQuery.data.organization.name }}
          submitText='保存名称'
          successText='组织名称已更新'
          refresh={['client-org', 'client-orgs']}
          onSubmit={({ name }) => orgsApi.updateOrg(orgId, { name })}
          onClose={() => setRenaming(false)}
        >
          {({ control }) => (
            <div className='full'>
              <TextField control={control} name='name' label='组织名称' />
            </div>
          )}
        </FormDialog>
      )}

      {switchingCurrency && orgId && orgQuery.data && (
        <FormDialog
          title='切换结算币种'
          description='仅在当前组织尚未产生充值、消费、赠金或订阅流水（零流水）时支持切换结算币种；产生首笔账务活动后将永久锁定。'
          schema={switchCurrencySchema}
          defaultValues={{
            settlement_currency: orgQuery.data.organization.settlement_currency,
          }}
          submitText='确认切换'
          successText='结算币种已更新'
          refresh={[
            'client-org',
            'client-orgs',
            'client-wallet',
            'client-models',
            'client-plans',
          ]}
          onSubmit={async ({ settlement_currency }) => {
            try {
              const result = await orgsApi.updateOrg(orgId, {
                settlement_currency,
              })
              setCurrencyLockedMessage(null)
              return result
            } catch (err) {
              const info = describeError(err)
              if (info.code === 'currency_locked' || info.status === 409) {
                setCurrencyLockedMessage(info.message)
              }
              throw err
            }
          }}
          onClose={() => setSwitchingCurrency(false)}
        >
          {({ control }) => (
            <div className='full'>
              <SelectField
                control={control}
                name='settlement_currency'
                label='目标结算币种'
                description='切换后钱包与账单将立即按新币种结算。'
                options={currencyOptions}
              />
            </div>
          )}
        </FormDialog>
      )}

      {inviting && orgId && (
        <FormDialog
          title='邀请成员加入组织'
          description='生成邀请令牌并自动入队邮件通知，受邀者需使用匹配邮箱登录并接受邀请。'
          schema={inviteSchema}
          defaultValues={{ email: '', role: 'MEMBER' }}
          submitText='生成邀请'
          successText='邀请已创建'
          refresh={['client-org-invites']}
          onSubmit={(values) => orgsApi.createInvitation(orgId, values)}
          onDone={({ data }) => setInviteToken(data.token)}
          onClose={() => setInviting(false)}
        >
          {({ control }) => (
            <>
              <div className='full'>
                <TextField
                  control={control}
                  name='email'
                  label='受邀邮箱'
                  type='email'
                />
              </div>
              <div className='full'>
                <SelectField
                  control={control}
                  name='role'
                  label='成员角色'
                  options={
                    workspace.isOrgOwner
                      ? [
                          { value: 'MEMBER', label: '成员（MEMBER）' },
                          { value: 'ADMIN', label: '管理员（ADMIN）' },
                          { value: 'OWNER', label: '所有者（OWNER）' },
                        ]
                      : [
                          { value: 'MEMBER', label: '成员（MEMBER）' },
                          { value: 'ADMIN', label: '管理员（ADMIN）' },
                        ]
                  }
                />
              </div>
            </>
          )}
        </FormDialog>
      )}

      {accepting && (
        <FormDialog
          title='接受组织邀请'
          description='粘贴收到的邀请令牌即可加入对应组织。'
          schema={acceptInviteSchema}
          defaultValues={{ token: '' }}
          submitText='接受邀请'
          successText='已成功加入组织'
          refresh={['client-orgs']}
          onSubmit={({ token }) => orgsApi.acceptInvitation(token)}
          onDone={({ data }) => workspace.setOrg(data.organization_id)}
          onClose={() => setAccepting(false)}
        >
          {({ control }) => (
            <div className='full'>
              <TextField
                control={control}
                name='token'
                label='邀请令牌'
                placeholder='粘贴邀请令牌…'
              />
            </div>
          )}
        </FormDialog>
      )}

      {removingMember && orgId && (
        <ConfirmAction
          title={
            removingMember.user_id === userId ? '退出组织' : '移除组织成员'
          }
          description={`确认将 ${removingMember.name || removingMember.email || removingMember.user_id} 移出当前组织吗？该成员绑定的 API Key 与未消耗子配额将被立即吊销。`}
          confirmText='确认移除'
          destructive
          successText='成员已移除'
          refresh={[
            'client-org-members',
            'client-orgs',
            'client-org-allocations',
            'client-org-member-usage',
          ]}
          onConfirm={() => orgsApi.removeMember(orgId, removingMember.user_id)}
          onClose={() => setRemovingMember(null)}
        />
      )}
    </PageLayout>
  )
}
