import { Link } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { type AdminMemberQuota } from '@/api/parity'
import {
  type PlatformUser,
  type UserBillingAccount,
  type UserOrganization,
} from '@/api/users'
import { billingUnitLabel } from '@/lib/money'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid } from '@/components/resource-table'
import { AccountMemberAllocations } from '@/features/billing/account-member-allocations'
import { optionLabel, organizationRoleOptions } from '@/features/shared/options'

const linkClassName = 'font-medium text-primary underline underline-offset-4'

function BillingAccountLink({ account }: { account: UserBillingAccount }) {
  return (
    <Link
      to='/billing-accounts/$accountId'
      params={{ accountId: account.id }}
      className={linkClassName}
    >
      {account.name}
    </Link>
  )
}

const personalColumns: ColumnDef<UserBillingAccount>[] = [
  {
    id: 'name',
    header: '计费账户',
    cell: ({ row }) => <BillingAccountLink account={row.original} />,
  },
  {
    id: 'id',
    header: '账户 ID',
    cell: ({ row }) => <CopyableText value={row.original.id} />,
  },
  {
    id: 'currency',
    header: '计费单位',
    cell: ({ row }) => billingUnitLabel(row.original.currency),
  },
  {
    id: 'wallet',
    header: '可用余额',
    cell: ({ row }) => (
      <Amount atoms={row.original.wallet?.available_atoms} compact />
    ),
  },
  {
    id: 'status',
    header: '状态',
    cell: ({ row }) => (
      <StatusBadge domain='enabled' value={row.original.enabled} />
    ),
  },
]

export function UserPersonalAccounts({
  organizations,
}: {
  organizations: UserOrganization[]
}) {
  const accounts = organizations.flatMap((org) => org.billing_accounts)
  return (
    <SectionCard title='个人计费账户'>
      <DataGrid
        rows={accounts}
        columns={personalColumns}
        getRowId={(account) => account.id}
        emptyText='暂无个人计费账户'
      />
    </SectionCard>
  )
}

type EnterpriseAccountRow = {
  organization: UserOrganization
  enterpriseName: string
  membership: UserOrganization['memberships'][number]
  account: UserBillingAccount | null
}

function enterpriseAccountRows(organizations: UserOrganization[]) {
  const names = new Map<string, number>()
  for (const { name } of organizations)
    names.set(name, (names.get(name) ?? 0) + 1)
  return organizations.flatMap((organization) => {
    const { name, slug, billing_accounts } = organization
    const enterpriseName =
      (names.get(name) ?? 0) > 1 ? `${name}（${slug}）` : name
    const accounts = billing_accounts.length ? billing_accounts : [null]
    return organization.memberships.flatMap((membership) =>
      accounts.map((account) => ({
        organization,
        enterpriseName,
        membership,
        account,
      }))
    )
  })
}

function enterpriseRowId({ membership, account }: EnterpriseAccountRow) {
  return `${membership.member_id}:${account?.id ?? ''}`
}

function MemberQuotaHistory({ row }: { row: EnterpriseAccountRow }) {
  const { account, enterpriseName, membership } = row
  if (!account?.enterprise_managed) return '—'
  const former = membership.status === 'FORMER'
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          size='sm'
          variant='outline'
          aria-label={
            former ? `额度明细 · 历史资格 ${membership.member_id}` : undefined
          }
        >
          额度明细
        </Button>
      </DialogTrigger>
      <DialogContent className='max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-5xl'>
        <DialogHeader>
          <DialogTitle>额度明细</DialogTitle>
          <DialogDescription>
            {enterpriseName} · {account.name}
            {former && (
              <span className='block break-all'>
                历史资格 {membership.member_id}
              </span>
            )}
          </DialogDescription>
        </DialogHeader>
        <AccountMemberAllocations
          accountId={account.id}
          memberId={membership.member_id}
        />
      </DialogContent>
    </Dialog>
  )
}

function enterpriseQuotaStatus(
  { account, membership, organization }: EnterpriseAccountRow,
  user: Pick<PlatformUser, 'status' | 'is_platform_admin'>
): { label: string; variant?: 'secondary' | 'destructive' } {
  if (membership.status === 'SYNCING') return { label: '成员同步中' }
  if (membership.status === 'REMOVAL_PENDING') return { label: '成员移除中' }
  if (user.status === 'SUSPENDED')
    return { label: '用户已停用', variant: 'destructive' }
  if (user.is_platform_admin) return { label: '平台管理员不可使用' }
  if (organization.status === 'SUSPENDED')
    return { label: '企业已停用', variant: 'destructive' }
  if (!account) return { label: '暂无计费账户' }
  if (!account.enabled) return { label: '账户已停用', variant: 'destructive' }
  if (!account.enterprise_managed) return { label: '未托管' }
  if (account.member_quota?.status === 'UNASSIGNED')
    return { label: '未分配额度' }
  if (account.member_quota?.status !== 'ASSIGNED')
    return { label: '额度暂不可用' }
  return account.member_quota.available_atoms === '0'
    ? { label: '可用额度为零' }
    : { label: '有可用额度', variant: 'secondary' }
}

const enterpriseIdentityColumns: ColumnDef<EnterpriseAccountRow>[] = [
  {
    id: 'enterprise',
    header: '企业',
    cell: ({ row }) => (
      <Link
        to='/organizations/$orgId'
        params={{ orgId: row.original.organization.id }}
        className={linkClassName}
      >
        {row.original.enterpriseName}
      </Link>
    ),
  },
  {
    id: 'account',
    header: '计费账户',
    cell: ({ row }) =>
      row.original.account ? (
        <div>
          <BillingAccountLink account={row.original.account} />
          <div className='text-xs text-muted-foreground'>
            {billingUnitLabel(row.original.account.currency)}
          </div>
        </div>
      ) : (
        '—'
      ),
  },
]

const detailsColumn: ColumnDef<EnterpriseAccountRow> = {
  id: 'actions',
  header: '操作',
  cell: ({ row }) => <MemberQuotaHistory row={row.original} />,
}

function quotaColumn(
  field: keyof AdminMemberQuota,
  title: string
): ColumnDef<EnterpriseAccountRow> {
  return {
    id: field,
    header: title,
    cell: ({ row }) => {
      const { account } = row.original
      const quota = account?.member_quota
      return (
        <Amount
          atoms={quota?.status === 'ASSIGNED' ? quota[field] : null}
          currency={account?.currency}
          compact
        />
      )
    },
  }
}

const formerColumns: ColumnDef<EnterpriseAccountRow>[] = [
  ...enterpriseIdentityColumns,
  {
    id: 'member',
    header: '历史资格 ID',
    cell: ({ row }) => (
      <CopyableText value={row.original.membership.member_id} />
    ),
  },
  detailsColumn,
]

export function UserEnterpriseAccounts({
  organizations,
  preferredOrgId,
  user,
}: {
  organizations: UserOrganization[]
  preferredOrgId?: string
  user: Pick<PlatformUser, 'status' | 'is_platform_admin'>
}) {
  const sorted = [...organizations].sort(
    (a, b) => Number(b.id === preferredOrgId) - Number(a.id === preferredOrgId)
  )
  const rows = enterpriseAccountRows(sorted)
  const current = rows.filter(
    ({ membership }) => membership.status !== 'FORMER'
  )
  const former = rows.filter(({ membership }) => membership.status === 'FORMER')
  const showHistory =
    former.some(({ organization }) => organization.id === preferredOrgId) &&
    !current.some(({ organization }) => organization.id === preferredOrgId)
  const currentColumns: ColumnDef<EnterpriseAccountRow>[] = [
    ...enterpriseIdentityColumns,
    {
      id: 'role',
      header: '成员角色',
      cell: ({ row }) =>
        row.original.membership.role
          ? optionLabel(organizationRoleOptions, row.original.membership.role)
          : '—',
    },
    {
      id: 'status',
      header: '状态',
      cell: ({ row }) => {
        const { label, variant = 'outline' } = enterpriseQuotaStatus(
          row.original,
          user
        )
        return <Badge variant={variant}>{label}</Badge>
      },
    },
    quotaColumn('available_atoms', '当前可用额度'),
    quotaColumn('spent_atoms', '已用额度'),
    quotaColumn('total_granted_atoms', '累计发放额度'),
    detailsColumn,
  ]

  return (
    <SectionCard
      title='企业成员账户'
      description={
        current.length ? '累计发放额度包含已收回和已过期的发放。' : undefined
      }
    >
      <DataGrid
        rows={current}
        columns={currentColumns}
        getRowId={enterpriseRowId}
        emptyText='暂无当前企业成员记录'
      />
      {former.length > 0 && (
        <details open={showHistory} className='space-y-3'>
          <summary className='cursor-pointer text-sm font-medium'>
            历史资格
          </summary>
          <DataGrid
            rows={former}
            columns={formerColumns}
            getRowId={enterpriseRowId}
          />
        </details>
      )}
    </SectionCard>
  )
}
