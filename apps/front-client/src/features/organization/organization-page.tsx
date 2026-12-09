import { useEffect, useState } from 'react'
import { z } from 'zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { enterpriseApi, orgsApi } from '@/api'
import { SERVICE_POINTS } from '@gateway/kernel'
import { Plus, Users } from 'lucide-react'
import { toast } from 'sonner'
import {
  type EnterpriseApplication,
  type MemberAllocation,
} from '@/api/enterprise'
import {
  type OrgAuditLog,
  type OrgInvitation,
  type OrgMember,
  type OrgRole,
} from '@/api/orgs'
import { useAuthStore } from '@/stores/auth-store'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { createIntentSubmitter } from '@/lib/intent-id'
import { billingUnitLabel, decimalToAtoms } from '@/lib/money'
import { statusLabel } from '@/lib/status'
import {
  amount,
  currencySchema,
  emailSchema,
  optionalDateTime,
  reasonSchema,
  requiredText,
  uuidSchema,
} from '@/lib/validation'
import { useWorkspace } from '@/hooks/use-workspace'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { StatusBadge } from '@/components/display/status-badge'
import {
  ApiForm,
  ConfirmAction,
  FormDialog,
  ReasonDialog,
  SelectField,
  TextField,
  TextareaField,
} from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid, Pager, RowActions } from '@/components/resource-table'
import { MemberSelectField } from './member-select'
import { BatchAllocationDialog, BatchInviteDialog } from './org-batch-dialogs'

const renameSchema = z.object({ name: requiredText('组织名称', 120) })

const inviteSchema = z.object({
  email: emailSchema,
  role: z.enum(['ADMIN', 'FINANCE', 'DEVELOPER', 'VIEWER']),
})

const applicationSchema = z.object({
  name: requiredText('企业名称', 120),
  billing_currency: currencySchema,
  purpose: requiredText('申请用途', 500),
})

const grantSchema = z.object({
  member_id: uuidSchema,
  amount_decimal: amount('分配金额'),
  expires_at: optionalDateTime,
  reason: reasonSchema,
})

const billingUnitOptions = [
  { value: 'USD', label: '美元（USD）' },
  { value: 'CNY', label: '人民币（CNY）' },
  { value: 'EUR', label: '欧元（EUR）' },
  { value: SERVICE_POINTS, label: '积分（POINTS · 预付制）' },
]

function roundIsoToMinute(iso?: string) {
  if (!iso) return null
  const date = new Date(iso)
  date.setUTCSeconds(0, 0)
  return date.toISOString().replace('.000Z', 'Z')
}

function assignableRolesFor(callerRole: OrgRole): Exclude<OrgRole, 'OWNER'>[] {
  if (callerRole === 'OWNER') {
    return ['DEVELOPER', 'FINANCE', 'ADMIN', 'VIEWER']
  }
  if (callerRole === 'ADMIN') {
    return ['DEVELOPER', 'VIEWER']
  }
  return []
}

function canManageMemberRow(
  callerRole: OrgRole,
  target: OrgMember,
  currentUserId?: string
) {
  if (currentUserId && target.user_id === currentUserId) return false
  if (callerRole === 'OWNER') return target.role !== 'OWNER'
  if (callerRole === 'ADMIN') {
    return target.role === 'DEVELOPER' || target.role === 'VIEWER'
  }
  return false
}

export function OrganizationPage() {
  const workspace = useWorkspace()
  return (
    <OrganizationContent
      key={`${workspace.orgId ?? ''}:${workspace.billingAccountId ?? ''}`}
    />
  )
}

function OrganizationContent() {
  const workspace = useWorkspace()
  const orgId = workspace.orgId
  const accountId = workspace.billingAccountId
  const userId = useAuthStore((state) => state.session?.user.id)
  const userEmail = useAuthStore((state) => state.session?.user.email)
  const queryClient = useQueryClient()
  const callerRole: OrgRole = workspace.org?.role ?? 'VIEWER'
  const isAdmin = callerRole === 'OWNER' || callerRole === 'ADMIN'
  const canReadAudit = ['OWNER', 'ADMIN', 'FINANCE'].includes(callerRole)
  const canManageAllocations = ['OWNER', 'FINANCE'].includes(callerRole)
  const isEnterprise = workspace.org?.kind === 'ENTERPRISE'
  const allowedRoles = assignableRolesFor(callerRole)

  const [memberSearch, setMemberSearch] = useState('')
  const [debouncedMemberSearch, setDebouncedMemberSearch] = useState('')
  const [memberRoleFilter, setMemberRoleFilter] = useState('ALL')
  const [memberPage, setMemberPage] = useState(1)
  const [memberPageSize, setMemberPageSize] = useState(20)

  const [inviteSearch, setInviteSearch] = useState('')
  const [debouncedInviteSearch, setDebouncedInviteSearch] = useState('')
  const [inviteStatusFilter, setInviteStatusFilter] = useState('PENDING')
  const [invitePage, setInvitePage] = useState(1)
  const [invitePageSize, setInvitePageSize] = useState(20)

  const [allocSearch, setAllocSearch] = useState('')
  const [debouncedAllocSearch, setDebouncedAllocSearch] = useState('')
  const [allocPage, setAllocPage] = useState(1)
  const [allocPageSize, setAllocPageSize] = useState(20)

  const [auditAction, setAuditAction] = useState('')
  const [debouncedAuditAction, setDebouncedAuditAction] = useState('')
  const [auditPage, setAuditPage] = useState(1)
  const [auditPageSize, setAuditPageSize] = useState(20)

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedMemberSearch(memberSearch.trim())
      setMemberPage(1)
    }, 200)
    return () => window.clearTimeout(timer)
  }, [memberSearch])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedInviteSearch(inviteSearch.trim())
      setInvitePage(1)
    }, 200)
    return () => window.clearTimeout(timer)
  }, [inviteSearch])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedAllocSearch(allocSearch.trim())
      setAllocPage(1)
    }, 200)
    return () => window.clearTimeout(timer)
  }, [allocSearch])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedAuditAction(auditAction.trim())
      setAuditPage(1)
    }, 200)
    return () => window.clearTimeout(timer)
  }, [auditAction])

  const [inviting, setInviting] = useState(false)
  const [batchInviting, setBatchInviting] = useState(false)
  const [inviteSecret, setInviteSecret] = useState<string | null>(null)
  const [removingMember, setRemovingMember] = useState<OrgMember | null>(null)
  const [revokingInvite, setRevokingInvite] = useState<OrgInvitation | null>(
    null
  )
  const [applying, setApplying] = useState(false)
  const [selectedAppId, setSelectedAppId] = useState<string | null>(null)
  const [withdrawing, setWithdrawing] = useState<EnterpriseApplication | null>(
    null
  )
  const [granting, setGranting] = useState(false)
  const [batchGranting, setBatchGranting] = useState(false)
  const [revokingAlloc, setRevokingAlloc] = useState<MemberAllocation | null>(
    null
  )
  const [pendingOpId, setPendingOpId] = useState<string | null>(null)
  const [{ submit: submitIntent, confirm: confirmIntent }] = useState(() =>
    createIntentSubmitter(sessionStorage)
  )

  const orgQuery = useQuery({
    queryKey: ['client-org', orgId],
    queryFn: () => orgsApi.getOrg(orgId!),
    enabled: Boolean(orgId),
  })
  const membersQuery = useQuery({
    queryKey: [
      'client-org-members',
      orgId,
      debouncedMemberSearch,
      memberRoleFilter,
      memberPage,
      memberPageSize,
    ],
    queryFn: () =>
      orgsApi.listMembers(orgId!, {
        limit: memberPageSize,
        offset: (memberPage - 1) * memberPageSize,
        ...(debouncedMemberSearch ? { search: debouncedMemberSearch } : {}),
        ...(memberRoleFilter !== 'ALL' ? { role: memberRoleFilter } : {}),
      }),
    enabled: Boolean(orgId),
  })
  const invitesQuery = useQuery({
    queryKey: [
      'client-org-invites',
      orgId,
      debouncedInviteSearch,
      inviteStatusFilter,
      invitePage,
      invitePageSize,
    ],
    queryFn: () =>
      orgsApi.listInvitations(orgId!, {
        limit: invitePageSize,
        offset: (invitePage - 1) * invitePageSize,
        ...(debouncedInviteSearch ? { search: debouncedInviteSearch } : {}),
        ...(inviteStatusFilter !== 'ALL' ? { status: inviteStatusFilter } : {}),
      }),
    enabled: Boolean(orgId && isAdmin),
  })
  const appsQuery = useQuery({
    queryKey: ['client-enterprise-apps'],
    queryFn: () => enterpriseApi.listApplications({ limit: 50, offset: 0 }),
  })
  const appDetailQuery = useQuery({
    queryKey: ['client-enterprise-app', selectedAppId],
    queryFn: () => enterpriseApi.getApplication(selectedAppId!),
    enabled: Boolean(selectedAppId),
  })
  const allocsQuery = useQuery({
    queryKey: [
      'client-allocations',
      accountId,
      debouncedAllocSearch,
      allocPage,
      allocPageSize,
    ],
    queryFn: () =>
      enterpriseApi.listAllocations(accountId!, {
        limit: allocPageSize,
        offset: (allocPage - 1) * allocPageSize,
        ...(debouncedAllocSearch ? { search: debouncedAllocSearch } : {}),
      }),
    enabled: Boolean(accountId && workspace.billingAccount?.enterpriseManaged),
  })
  const pendingOpQuery = useQuery({
    queryKey: ['client-alloc-op', accountId, pendingOpId],
    queryFn: async () => {
      const receipt = await enterpriseApi.getAllocationOperation(
        accountId!,
        pendingOpId!
      )
      if (receipt.status === 'APPLIED') confirmIntent(pendingOpId!)
      return receipt
    },
    enabled: Boolean(accountId && pendingOpId),
    refetchInterval: (q) => {
      const st = (q.state.data as { status?: string } | undefined)?.status
      if (st === 'APPLIED' || st === 'FAILED' || st === 'REJECTED') {
        void queryClient.invalidateQueries({ queryKey: ['client-allocations'] })
        void queryClient.invalidateQueries({ queryKey: ['client-wallet'] })
        return false
      }
      return 3000
    },
  })
  const auditQuery = useQuery({
    queryKey: [
      'client-org-audit',
      orgId,
      debouncedAuditAction,
      auditPage,
      auditPageSize,
    ],
    queryFn: () =>
      orgsApi.listAuditLogs(orgId!, {
        limit: auditPageSize,
        offset: (auditPage - 1) * auditPageSize,
        ...(debouncedAuditAction ? { action: debouncedAuditAction } : {}),
      }),
    enabled: Boolean(orgId && canReadAudit),
  })

  const roleMutation = useMutation({
    mutationFn: ({ memberId, role }: { memberId: string; role: OrgRole }) =>
      orgsApi.updateMemberRole(orgId!, memberId, { role }),
    onSuccess: () => {
      toast.success('成员角色已更新')
      void queryClient.invalidateQueries({ queryKey: ['client-org-members'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const resendMutation = useMutation({
    mutationFn: (invitationId: string) =>
      orgsApi.resendInvitation(orgId!, invitationId),
    onSuccess: ({ data }) => {
      toast.success('邀请已重发')
      const tok = data.invitation_token ?? data.token
      if (tok) setInviteSecret(tok)
      void queryClient.invalidateQueries({ queryKey: ['client-org-invites'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const memberCols: ColumnDef<OrgMember>[] = [
    { accessorKey: 'display_name', header: '成员名称' },
    { accessorKey: 'email', header: '邮箱' },
    {
      accessorKey: 'role',
      header: '角色',
      cell: ({ row }) => (
        <StatusBadge domain='orgRole' value={row.original.role} />
      ),
    },
    {
      accessorKey: 'membership_active',
      header: '状态',
      cell: ({ row }) => (
        <Badge
          variant={row.original.membership_active ? 'secondary' : 'destructive'}
        >
          {row.original.membership_active ? '正常' : '同步中/未激活'}
        </Badge>
      ),
    },
    {
      accessorKey: 'joined_at',
      header: '加入时间',
      cell: ({ row }) => formatDateTime(row.original.joined_at),
    },
    {
      id: 'actions',
      cell: ({ row: { original } }) => {
        if (!canManageMemberRow(callerRole, original, userId)) return null
        const roleActions = allowedRoles
          .filter((role) => role !== original.role)
          .map((role) => ({
            label: `设为${statusLabel('orgRole', role)}`,
            onSelect: () =>
              roleMutation.mutate({
                memberId: original.member_id,
                role,
              }),
          }))
        return (
          <RowActions
            actions={[
              ...roleActions,
              {
                label: '移除成员',
                destructive: true,
                onSelect: () => setRemovingMember(original),
              },
            ]}
          />
        )
      },
    },
  ]

  const inviteCols: ColumnDef<OrgInvitation>[] = [
    { accessorKey: 'email', header: '受邀邮箱' },
    {
      accessorKey: 'role',
      header: '角色',
      cell: ({ row }) => (
        <StatusBadge domain='orgRole' value={row.original.role} />
      ),
    },
    {
      accessorKey: 'status',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='invitation' value={row.original.status} />
      ),
    },
    {
      accessorKey: 'delivery_status',
      header: '邮件投递',
      cell: ({ row }) => (
        <StatusBadge domain='delivery' value={row.original.delivery_status} />
      ),
    },
    {
      accessorKey: 'expires_at',
      header: '过期时间',
      cell: ({ row }) => formatDateTime(row.original.expires_at),
    },
    {
      id: 'actions',
      cell: ({ row: { original } }) => {
        const canActOnRole =
          callerRole === 'OWNER' ||
          (original.role !== 'ADMIN' && original.role !== 'FINANCE')
        if (
          !canActOnRole ||
          (original.status !== 'PENDING' && original.status !== 'EXPIRED')
        ) {
          return null
        }
        return (
          <RowActions
            actions={[
              {
                label: '重发邀请',
                onSelect: () => resendMutation.mutate(original.id),
              },
              ...(original.status === 'PENDING'
                ? [
                    {
                      label: '撤销邀请',
                      destructive: true,
                      onSelect: () => setRevokingInvite(original),
                    },
                  ]
                : []),
            ]}
          />
        )
      },
    },
  ]

  const memberNameMap = new Map(
    (membersQuery.data?.items ?? []).map((m) => [
      m.member_id,
      `${m.display_name} (${m.email})`,
    ])
  )
  const allocCurrency =
    allocsQuery.data?.currency ?? workspace.billingAccount?.currency

  const allocCols: ColumnDef<MemberAllocation>[] = [
    {
      accessorKey: 'member_id',
      header: '成员',
      cell: ({ row }) => {
        if (row.original.member_display_name || row.original.member_email) {
          return (
            <div className='min-w-0'>
              <div className='truncate font-medium'>
                {row.original.member_display_name ?? row.original.member_email}
              </div>
              {row.original.member_display_name &&
                row.original.member_email && (
                  <div className='truncate text-xs text-muted-foreground'>
                    {row.original.member_email}
                  </div>
                )}
            </div>
          )
        }
        const label = memberNameMap.get(row.original.member_id)
        return label ? (
          <span>{label}</span>
        ) : (
          <CopyableText value={row.original.member_id} />
        )
      },
    },
    {
      id: 'amount_atoms',
      header: '发放额度',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.amount_atoms ?? row.original.granted_atoms ?? '0'}
          currency={row.original.currency ?? allocCurrency}
        />
      ),
    },
    {
      accessorKey: 'available_atoms',
      header: '剩余可用',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.available_atoms}
          currency={row.original.currency ?? allocCurrency}
        />
      ),
    },
    {
      accessorKey: 'spent_atoms',
      header: '已消费',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.spent_atoms}
          currency={row.original.currency ?? allocCurrency}
        />
      ),
    },
    {
      id: 'status',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge
          domain='allocation'
          value={row.original.status ?? row.original.state ?? 'ACTIVE'}
        />
      ),
    },
    {
      accessorKey: 'expires_at',
      header: '过期时间',
      cell: ({ row }) => formatDateTime(row.original.expires_at),
    },
    {
      id: 'actions',
      cell: ({ row: { original } }) => {
        const st = original.status ?? original.state ?? 'ACTIVE'
        const isFinanceSelf =
          callerRole === 'FINANCE' &&
          Boolean(userEmail) &&
          original.member_email?.toLowerCase() === userEmail?.toLowerCase()
        const canRevoke =
          canManageAllocations &&
          !isFinanceSelf &&
          st === 'ACTIVE' &&
          original.available_atoms !== '0'
        return canRevoke ? (
          <Button
            size='sm'
            variant='outline'
            onClick={() => setRevokingAlloc(original)}
          >
            收回额度
          </Button>
        ) : null
      },
    },
  ]

  const appCols: ColumnDef<EnterpriseApplication>[] = [
    {
      accessorKey: 'name',
      header: '申请企业名',
      cell: ({ row }) => (
        <Button
          variant='link'
          className='h-auto p-0 font-medium'
          onClick={() => setSelectedAppId(row.original.id)}
        >
          {row.original.name}
        </Button>
      ),
    },
    {
      accessorKey: 'billing_currency',
      header: '计费单位',
      cell: ({ row }) => billingUnitLabel(row.original.billing_currency),
    },
    {
      accessorKey: 'status',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='application' value={row.original.status} />
      ),
    },
    {
      accessorKey: 'created_at',
      header: '申请时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      id: 'actions',
      cell: ({ row: { original } }) =>
        original.status === 'PENDING' ? (
          <Button
            size='sm'
            variant='outline'
            onClick={() => setWithdrawing(original)}
          >
            撤回申请
          </Button>
        ) : null,
    },
  ]

  const auditCols: ColumnDef<OrgAuditLog>[] = [
    {
      accessorKey: 'created_at',
      header: '时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      accessorKey: 'actor_email',
      header: '操作人',
      cell: ({ row }) => row.original.actor_email ?? '—',
    },
    { accessorKey: 'action', header: '动作' },
    { accessorKey: 'target_type', header: '目标类型' },
    {
      accessorKey: 'target_id',
      header: '目标 ID',
      cell: ({ row }) => <CopyableText value={row.original.target_id} />,
    },
  ]

  const defaultGrantMemberId =
    (membersQuery.data?.items ?? []).find(
      (member) => !(callerRole === 'FINANCE' && member.user_id === userId)
    )?.member_id ?? ''

  return (
    <PageLayout
      title='组织与企业管理'
      description='管理工作空间成员、邀请、企业成员额度分配、企业开通申请及组织审计日志。'
    >
      <SectionCard title='当前组织信息'>
        <QueryContent query={orgQuery}>
          {(org) => (
            <div className='space-y-4'>
              <DetailList
                items={[
                  { label: '组织名称', value: org.name },
                  { label: '类型', value: statusLabel('orgKind', org.kind) },
                  {
                    label: '状态',
                    value: (
                      <StatusBadge domain='orgStatus' value={org.status} />
                    ),
                  },
                  {
                    label: '我的角色',
                    value: <StatusBadge domain='orgRole' value={org.role} />,
                  },
                ]}
              />
              {isAdmin && (
                <ApiForm
                  key={org.name}
                  schema={renameSchema}
                  defaultValues={{ name: org.name }}
                  submitText='更新组织名称'
                  successText='组织名称已更新'
                  refresh={['client-org', 'client-orgs']}
                  onSubmit={(values) => orgsApi.updateOrg(org.id, values)}
                >
                  {({ control }) => (
                    <div className='full'>
                      <TextField
                        control={control}
                        name='name'
                        label='重命名组织'
                      />
                    </div>
                  )}
                </ApiForm>
              )}
            </div>
          )}
        </QueryContent>
      </SectionCard>

      {inviteSecret && (
        <Alert>
          <AlertTitle>成员邀请链接已生成</AlertTitle>
          <AlertDescription className='flex flex-wrap items-center justify-between gap-2'>
            <CopyableText
              value={`${window.location.origin}/join#invitation=${encodeURIComponent(inviteSecret)}`}
              className='max-w-full font-mono'
            />
            <Button
              size='sm'
              variant='ghost'
              onClick={() => setInviteSecret(null)}
            >
              关闭
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {pendingOpId && (
        <Alert>
          <AlertTitle>额度操作确认中（{pendingOpId.slice(0, 8)}）</AlertTitle>
          <AlertDescription className='flex items-center justify-between gap-2'>
            <span>
              当前查询状态：
              {pendingOpQuery.data
                ? JSON.stringify(pendingOpQuery.data)
                : '轮询中…'}
            </span>
            <Button
              size='sm'
              variant='ghost'
              onClick={() => setPendingOpId(null)}
            >
              关闭追踪
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <Tabs defaultValue='members' className='gap-4'>
        <TabsList className='flex-wrap'>
          <TabsTrigger value='members'>成员与邀请</TabsTrigger>
          {workspace.billingAccount?.enterpriseManaged && (
            <TabsTrigger value='allocations'>成员额度分配</TabsTrigger>
          )}
          <TabsTrigger value='applications'>企业开通申请</TabsTrigger>
          {canReadAudit && (
            <TabsTrigger value='audit'>组织审计日志</TabsTrigger>
          )}
        </TabsList>

        <TabsContent value='members' className='space-y-4'>
          <SectionCard
            title='组织成员'
            actions={
              isAdmin && isEnterprise ? (
                <div className='flex flex-wrap gap-2'>
                  <Button
                    size='sm'
                    variant='outline'
                    onClick={() => setBatchInviting(true)}
                  >
                    <Users /> 批量邀请
                  </Button>
                  <Button size='sm' onClick={() => setInviting(true)}>
                    <Plus /> 邀请成员
                  </Button>
                </div>
              ) : undefined
            }
          >
            <div className='space-y-3'>
              <div className='flex flex-wrap items-center gap-2'>
                <Input
                  placeholder='搜索成员名称或邮箱…'
                  value={memberSearch}
                  onChange={(event) => setMemberSearch(event.target.value)}
                  className='max-w-xs'
                />
                <Select
                  value={memberRoleFilter}
                  onValueChange={(value) => {
                    setMemberRoleFilter(value)
                    setMemberPage(1)
                  }}
                >
                  <SelectTrigger className='w-36'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value='ALL'>全部角色</SelectItem>
                    <SelectItem value='OWNER'>所有者</SelectItem>
                    <SelectItem value='ADMIN'>管理员</SelectItem>
                    <SelectItem value='FINANCE'>财务</SelectItem>
                    <SelectItem value='DEVELOPER'>开发者</SelectItem>
                    <SelectItem value='VIEWER'>只读成员</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <QueryContent query={membersQuery}>
                {({ items, total }) => (
                  <div className='space-y-3'>
                    <DataGrid
                      rows={items}
                      columns={memberCols}
                      getRowId={(m) => m.member_id}
                      emptyText='暂无成员'
                    />
                    <Pager
                      page={memberPage}
                      pageSize={memberPageSize}
                      hasNext={
                        total !== undefined
                          ? memberPage * memberPageSize < total
                          : items.length >= memberPageSize
                      }
                      total={total}
                      onChange={(patch) => {
                        if (patch.pageSize !== undefined) {
                          setMemberPageSize(Number(patch.pageSize))
                          setMemberPage(1)
                        } else {
                          setMemberPage(
                            patch.page !== undefined ? Number(patch.page) : 1
                          )
                        }
                      }}
                    />
                  </div>
                )}
              </QueryContent>
            </div>
          </SectionCard>

          {isAdmin && (
            <SectionCard title='成员邀请记录'>
              <div className='space-y-3'>
                <div className='flex flex-wrap items-center gap-2'>
                  <Input
                    placeholder='搜索受邀邮箱…'
                    value={inviteSearch}
                    onChange={(event) => setInviteSearch(event.target.value)}
                    className='max-w-xs'
                  />
                  <Select
                    value={inviteStatusFilter}
                    onValueChange={(value) => {
                      setInviteStatusFilter(value)
                      setInvitePage(1)
                    }}
                  >
                    <SelectTrigger className='w-36'>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value='PENDING'>待接受</SelectItem>
                      <SelectItem value='ALL'>全部状态</SelectItem>
                      <SelectItem value='ACCEPTED'>已接受</SelectItem>
                      <SelectItem value='REVOKED'>已撤销</SelectItem>
                      <SelectItem value='EXPIRED'>已过期</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <QueryContent query={invitesQuery}>
                  {({ items, total }) => (
                    <div className='space-y-3'>
                      <DataGrid
                        rows={items}
                        columns={inviteCols}
                        getRowId={(i) => i.id}
                        emptyText='暂无邀请记录'
                      />
                      <Pager
                        page={invitePage}
                        pageSize={invitePageSize}
                        hasNext={
                          total !== undefined
                            ? invitePage * invitePageSize < total
                            : items.length >= invitePageSize
                        }
                        total={total}
                        onChange={(patch) => {
                          if (patch.pageSize !== undefined) {
                            setInvitePageSize(Number(patch.pageSize))
                            setInvitePage(1)
                          } else {
                            setInvitePage(
                              patch.page !== undefined ? Number(patch.page) : 1
                            )
                          }
                        }}
                      />
                    </div>
                  )}
                </QueryContent>
              </div>
            </SectionCard>
          )}
        </TabsContent>

        {workspace.billingAccount?.enterpriseManaged && (
          <TabsContent value='allocations'>
            <SectionCard
              title='企业成员额度分配'
              actions={
                canManageAllocations ? (
                  <div className='flex flex-wrap gap-2'>
                    <Button
                      size='sm'
                      variant='outline'
                      onClick={() => setBatchGranting(true)}
                    >
                      <Users /> 批量分配
                    </Button>
                    <Button size='sm' onClick={() => setGranting(true)}>
                      <Plus /> 分配额度
                    </Button>
                  </div>
                ) : undefined
              }
            >
              <div className='space-y-3'>
                {canManageAllocations && (
                  <Input
                    placeholder='搜索成员名称或邮箱…'
                    value={allocSearch}
                    onChange={(event) => setAllocSearch(event.target.value)}
                    className='max-w-xs'
                  />
                )}
                <QueryContent query={allocsQuery}>
                  {({ items, total }) => (
                    <div className='space-y-3'>
                      <DataGrid
                        rows={items}
                        columns={allocCols}
                        getRowId={(a) => a.id}
                        emptyText='暂无成员额度记录'
                      />
                      <Pager
                        page={allocPage}
                        pageSize={allocPageSize}
                        hasNext={
                          total !== undefined
                            ? allocPage * allocPageSize < total
                            : items.length >= allocPageSize
                        }
                        total={total}
                        onChange={(patch) => {
                          if (patch.pageSize !== undefined) {
                            setAllocPageSize(Number(patch.pageSize))
                            setAllocPage(1)
                          } else {
                            setAllocPage(
                              patch.page !== undefined ? Number(patch.page) : 1
                            )
                          }
                        }}
                      />
                    </div>
                  )}
                </QueryContent>
              </div>
            </SectionCard>
          </TabsContent>
        )}

        <TabsContent value='applications' className='space-y-4'>
          <SectionCard
            title='我的企业开通申请'
            actions={
              <Button size='sm' onClick={() => setApplying(true)}>
                <Plus /> 申请开通企业版
              </Button>
            }
          >
            <QueryContent query={appsQuery}>
              {({ items }) => (
                <DataGrid
                  rows={items}
                  columns={appCols}
                  getRowId={(a) => a.id}
                  emptyText='暂无企业开通申请'
                />
              )}
            </QueryContent>
          </SectionCard>
          {selectedAppId && (
            <SectionCard title='申请详情'>
              <QueryContent query={appDetailQuery}>
                {(app) => (
                  <DetailList
                    items={[
                      {
                        label: '申请 ID',
                        value: <CopyableText value={app.id} />,
                      },
                      { label: '企业名称', value: app.name },
                      {
                        label: '计费单位',
                        value: billingUnitLabel(app.billing_currency),
                      },
                      {
                        label: '状态',
                        value: (
                          <StatusBadge
                            domain='application'
                            value={app.status}
                          />
                        ),
                      },
                      { label: '申请用途', value: app.purpose },
                      {
                        label: '审核意见',
                        value: app.decision_reason ?? '—',
                      },
                    ]}
                  />
                )}
              </QueryContent>
            </SectionCard>
          )}
        </TabsContent>

        {canReadAudit && (
          <TabsContent value='audit'>
            <SectionCard title='组织审计日志'>
              <div className='space-y-3'>
                <Input
                  placeholder='按动作过滤（如 org.invitation_create）…'
                  value={auditAction}
                  onChange={(event) => setAuditAction(event.target.value)}
                  className='max-w-xs'
                />
                <QueryContent query={auditQuery}>
                  {({ items, total }) => (
                    <div className='space-y-3'>
                      <DataGrid
                        rows={items}
                        columns={auditCols}
                        getRowId={(a) => a.id}
                        emptyText='暂无审计日志'
                      />
                      <Pager
                        page={auditPage}
                        pageSize={auditPageSize}
                        hasNext={
                          total !== undefined
                            ? auditPage * auditPageSize < total
                            : items.length >= auditPageSize
                        }
                        total={total}
                        onChange={(patch) => {
                          if (patch.pageSize !== undefined) {
                            setAuditPageSize(Number(patch.pageSize))
                            setAuditPage(1)
                          } else {
                            setAuditPage(
                              patch.page !== undefined ? Number(patch.page) : 1
                            )
                          }
                        }}
                      />
                    </div>
                  )}
                </QueryContent>
              </div>
            </SectionCard>
          </TabsContent>
        )}
      </Tabs>

      {inviting && orgId && (
        <FormDialog
          title='邀请企业成员'
          description='输入受邀成员邮箱与角色，创建后会发送邀请邮件或返回邀请链接。'
          schema={inviteSchema}
          defaultValues={{ email: '', role: 'DEVELOPER' }}
          submitText='发送邀请'
          successText='邀请已创建'
          refresh={['client-org-invites']}
          onSubmit={(values) => orgsApi.createInvitation(orgId, values)}
          onDone={({ data }) => {
            const tok = data.invitation_token ?? data.token
            if (tok) setInviteSecret(tok)
          }}
          onClose={() => setInviting(false)}
        >
          {({ control }) => (
            <>
              <TextField
                control={control}
                name='email'
                label='成员邮箱'
                type='email'
              />
              <SelectField
                control={control}
                name='role'
                label='角色'
                options={allowedRoles.map((role) => ({
                  value: role,
                  label: `${statusLabel('orgRole', role)}（${role}）`,
                }))}
              />
            </>
          )}
        </FormDialog>
      )}

      {batchInviting && orgId && (
        <BatchInviteDialog
          orgId={orgId}
          callerRole={callerRole}
          onClose={() => setBatchInviting(false)}
        />
      )}

      {applying && (
        <FormDialog
          title='申请开通企业工作空间'
          description='提交企业名称、计费单位（法币或积分，开通后不可变更）和业务用途，等待平台管理员审批开通。'
          schema={applicationSchema}
          defaultValues={{ name: '', billing_currency: 'USD', purpose: '' }}
          submitText='提交申请'
          successText='企业开通申请已提交'
          refresh={['client-enterprise-apps']}
          onSubmit={(values) =>
            submitIntent([userId, 'application', values], (id) =>
              enterpriseApi.createApplication({ id, ...values })
            )
          }
          onClose={() => setApplying(false)}
        >
          {({ control }) => (
            <>
              <TextField control={control} name='name' label='企业名称' />
              <SelectField
                control={control}
                name='billing_currency'
                label='计费单位'
                options={billingUnitOptions}
              />
              <div className='full'>
                <TextareaField
                  control={control}
                  name='purpose'
                  label='使用场景与说明'
                />
              </div>
            </>
          )}
        </FormDialog>
      )}

      {granting && accountId && orgId && (
        <FormDialog
          title='向成员分配企业额度'
          description='从企业可分配余额中划拨指定额度给团队成员，支持设置分钟级到期时间。'
          schema={grantSchema}
          defaultValues={{
            member_id: defaultGrantMemberId,
            amount_decimal: '10',
            expires_at: '',
            reason: '',
          }}
          submitText='确认分配'
          successText='额度已分配'
          pendingText='分配已提交，正在确认结果'
          refresh={['client-allocations', 'client-wallet']}
          onSubmit={(values) => {
            const payload = {
              member_id: values.member_id,
              amount_atoms: decimalToAtoms(values.amount_decimal),
              expires_at: roundIsoToMinute(values.expires_at),
              reason: values.reason,
            }
            return submitIntent(
              [userId, 'grant', accountId, payload],
              (operation_id) =>
                enterpriseApi.grantAllocation(accountId, {
                  operation_id,
                  ...payload,
                })
            )
          }}
          onDone={({ data, pending }) => {
            if (pending || data.status === 'PENDING_CONFIRMATION') {
              setPendingOpId(data.operation_id)
            }
          }}
          onClose={() => setGranting(false)}
        >
          {({ control }) => (
            <>
              <MemberSelectField
                control={control}
                name='member_id'
                label='目标成员'
                orgId={orgId}
                excludeUserId={callerRole === 'FINANCE' ? userId : undefined}
              />
              <TextField
                control={control}
                name='amount_decimal'
                label='分配金额'
                suffix={
                  allocCurrency ? billingUnitLabel(allocCurrency) : undefined
                }
              />
              <div className='full'>
                <TextField
                  control={control}
                  name='expires_at'
                  label='过期时间（选填，精确到分钟）'
                  type='datetime-local'
                />
              </div>
              <div className='full'>
                <TextareaField control={control} name='reason' label='原因' />
              </div>
            </>
          )}
        </FormDialog>
      )}

      {batchGranting && accountId && orgId && (
        <BatchAllocationDialog
          orgId={orgId}
          accountId={accountId}
          currency={allocCurrency}
          callerRole={callerRole}
          currentUserId={userId}
          onClose={() => setBatchGranting(false)}
        />
      )}

      {revokingAlloc && accountId && (
        <ReasonDialog
          title='收回成员额度'
          description='未使用的可用额度将退回企业可分配池。'
          submitText='确认收回'
          destructive
          successText='额度已收回'
          pendingText='收回已提交，正在确认结果'
          refresh={['client-allocations', 'client-wallet']}
          onSubmit={async (reason) => {
            const res = await submitIntent(
              [userId, 'revoke', accountId, revokingAlloc.id, reason],
              (operation_id) =>
                enterpriseApi.revokeAllocation(accountId, revokingAlloc.id, {
                  operation_id,
                  reason,
                })
            )
            if (res.pending || res.data.status === 'PENDING_CONFIRMATION') {
              setPendingOpId(res.data.operation_id)
            }
            return res
          }}
          onClose={() => setRevokingAlloc(null)}
        />
      )}

      {removingMember && orgId && (
        <ConfirmAction
          title='移除组织成员'
          description={`确认将 ${removingMember.display_name}（${removingMember.email}）移出组织吗？`}
          confirmText='确认移除'
          destructive
          successText='成员已移除'
          refresh={['client-org-members']}
          onConfirm={() =>
            orgsApi.removeMember(orgId, removingMember.member_id)
          }
          onClose={() => setRemovingMember(null)}
        />
      )}

      {revokingInvite && orgId && (
        <ConfirmAction
          title='撤销成员邀请'
          description={`确认撤销发往 ${revokingInvite.email} 的邀请吗？`}
          confirmText='确认撤销'
          destructive
          successText='邀请已撤销'
          refresh={['client-org-invites']}
          onConfirm={() => orgsApi.revokeInvitation(orgId, revokingInvite.id)}
          onClose={() => setRevokingInvite(null)}
        />
      )}

      {withdrawing && (
        <ConfirmAction
          title='撤回企业开通申请'
          description={`确认撤回「${withdrawing.name}」的开通申请吗？`}
          confirmText='确认撤回'
          destructive
          successText='申请已撤回'
          refresh={['client-enterprise-apps']}
          onConfirm={() => enterpriseApi.withdrawApplication(withdrawing.id)}
          onClose={() => setWithdrawing(null)}
        />
      )}
    </PageLayout>
  )
}
