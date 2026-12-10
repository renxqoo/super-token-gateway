import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, getRouteApi } from '@tanstack/react-router'
import { usersApi, type UserOrganization } from '@/api/users'
import { useAuthStore } from '@/stores/auth-store'
import { formatDateTime } from '@/lib/datetime'
import { billingUnitLabel } from '@/lib/money'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { AccountMemberAllocations } from '@/features/billing/account-member-allocations'
import { optionLabel, organizationRoleOptions } from '@/features/shared/options'
import { ResetPasswordDialog } from './user-form-dialog'

const route = getRouteApi('/_authenticated/users/$userId')

const membershipLabels = {
  ACTIVE: '当前成员',
  SYNCING: '同步中',
  REMOVAL_PENDING: '移除中',
  FORMER: '已离开',
}

function WorkspaceAccounts({
  title,
  organizations,
}: {
  title: string
  organizations: UserOrganization[]
}) {
  return (
    <SectionCard title={title}>
      {organizations.length === 0 ? (
        <p className='text-sm text-muted-foreground'>暂无个人账户</p>
      ) : (
        <ul className='divide-y'>
          {organizations.flatMap((org) =>
            org.billing_accounts.length === 0
              ? [
                  <li
                    key={org.id}
                    className='py-2 text-sm text-muted-foreground'
                  >
                    {org.name}暂无计费账户
                  </li>,
                ]
              : org.billing_accounts.map((account) => (
                  <li
                    key={account.id}
                    className='flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm'
                  >
                    <Link
                      to='/billing-accounts/$accountId'
                      params={{ accountId: account.id }}
                      className='font-medium text-primary underline underline-offset-4'
                    >
                      {account.name}
                    </Link>
                    <span className='text-muted-foreground'>
                      {billingUnitLabel(account.currency)}
                    </span>
                    <Badge variant='outline'>
                      {account.enabled ? '启用' : '停用'}
                    </Badge>
                  </li>
                ))
          )}
        </ul>
      )}
    </SectionCard>
  )
}

function EnterpriseMemberAccounts({
  organization,
}: {
  organization: UserOrganization
}) {
  const managedAccounts = organization.billing_accounts.filter(
    (account) => account.enterprise_managed
  )
  const legacyAccounts = organization.billing_accounts.filter(
    (account) => !account.enterprise_managed
  )
  const [accountId, setAccountId] = useState(managedAccounts[0]?.id)
  const [memberId, setMemberId] = useState(
    organization.memberships[0]?.member_id
  )
  const account =
    managedAccounts.find((item) => item.id === accountId) ?? managedAccounts[0]
  const membership =
    organization.memberships.find((item) => item.member_id === memberId) ??
    organization.memberships[0]

  if (!membership) return null

  return (
    <>
      <div className='flex flex-wrap items-center gap-3'>
        <Link
          to='/organizations/$orgId'
          params={{ orgId: organization.id }}
          className='font-medium text-primary underline underline-offset-4'
        >
          {organization.name}
        </Link>
        <Badge variant='outline'>{membershipLabels[membership.status]}</Badge>
        {membership.role && (
          <Badge variant='secondary'>
            {optionLabel(organizationRoleOptions, membership.role)}
          </Badge>
        )}
        {organization.status === 'SUSPENDED' && (
          <Badge variant='destructive'>企业已停用</Badge>
        )}
      </div>
      {organization.memberships.length > 1 && (
        <Select value={membership.member_id} onValueChange={setMemberId}>
          <SelectTrigger aria-label='成员资格'>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {organization.memberships.map((item) => (
              <SelectItem key={item.member_id} value={item.member_id}>
                {item.status === 'FORMER'
                  ? `历史资格 ${item.member_id}`
                  : '当前资格'}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {account ? (
        <>
          {managedAccounts.length > 1 ? (
            <Select value={account.id} onValueChange={setAccountId}>
              <SelectTrigger aria-label='企业计费账户'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {managedAccounts.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name}（{billingUnitLabel(item.currency)}）
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <p className='text-sm text-muted-foreground'>
              <Link
                to='/billing-accounts/$accountId'
                params={{ accountId: account.id }}
                className='font-medium text-primary underline underline-offset-4'
              >
                {account.name}
              </Link>
              （{billingUnitLabel(account.currency)}）
            </p>
          )}
          <AccountMemberAllocations
            key={`${account.id}:${membership.member_id}`}
            accountId={account.id}
            memberId={membership.member_id}
          />
        </>
      ) : (
        <div className='space-y-2'>
          <p className='text-sm text-muted-foreground'>
            该企业暂无托管计费账户
          </p>
          {legacyAccounts.length > 0 && (
            <ul className='divide-y'>
              {legacyAccounts.map((item) => (
                <li
                  key={item.id}
                  className='flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm'
                >
                  <Link
                    to='/billing-accounts/$accountId'
                    params={{ accountId: item.id }}
                    className='font-medium text-primary underline underline-offset-4'
                  >
                    {item.name}
                  </Link>
                  <span className='text-muted-foreground'>
                    {billingUnitLabel(item.currency)}
                  </span>
                  <Badge variant='outline'>
                    {item.enabled ? '启用' : '停用'}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </>
  )
}

export function UserDetailPage() {
  const { userId } = route.useParams()
  const { orgId } = route.useSearch()
  const navigate = route.useNavigate()
  const currentUserId = useAuthStore((state) => state.session?.user.id)
  const [resettingPassword, setResettingPassword] = useState(false)
  const query = useQuery({
    queryKey: ['users', userId, 'detail'],
    queryFn: () => usersApi.detail(userId),
  })
  const user = query.data?.user
  const canResetPassword =
    Boolean(user) &&
    user!.id !== currentUserId &&
    user!.status !== 'PENDING_ACTIVATION'

  return (
    <PageLayout
      title={user ? user.display_name || user.email : '用户详情'}
      actions={
        <>
          {canResetPassword && (
            <Button
              variant='outline'
              onClick={() => setResettingPassword(true)}
            >
              重置密码
            </Button>
          )}
          <Button variant='outline' asChild>
            <Link to='/users'>返回用户列表</Link>
          </Button>
        </>
      }
    >
      <QueryContent query={query}>
        {({ user, organizations }) => {
          const enterprises = organizations.filter(
            (org) => org.kind === 'ENTERPRISE'
          )
          const enterpriseNames = new Map<string, number>()
          for (const org of enterprises) {
            enterpriseNames.set(
              org.name,
              (enterpriseNames.get(org.name) ?? 0) + 1
            )
          }
          const selected =
            enterprises.find((org) => org.id === orgId) ??
            enterprises.find((org) =>
              org.memberships.some((member) => member.status !== 'FORMER')
            ) ??
            enterprises[0]
          return (
            <div className='space-y-5'>
              <SectionCard title='账号概览'>
                <DetailList
                  items={[
                    { label: '邮箱', value: user.email },
                    {
                      label: '用户 ID',
                      value: <CopyableText value={user.id} />,
                    },
                    {
                      label: '平台角色',
                      value: user.is_platform_admin ? '平台管理员' : '客户',
                    },
                    {
                      label: '账号状态',
                      value: <StatusBadge domain='user' value={user.status} />,
                    },
                    {
                      label: '创建时间',
                      value: formatDateTime(user.created_at),
                    },
                    {
                      label: '最近登录',
                      value: user.last_login_at
                        ? formatDateTime(user.last_login_at)
                        : '暂无登录记录',
                    },
                  ]}
                />
              </SectionCard>
              <WorkspaceAccounts
                title='个人账户'
                organizations={organizations.filter(
                  (org) => org.kind === 'PERSONAL'
                )}
              />
              <SectionCard title='企业成员与额度'>
                {selected ? (
                  <>
                    {enterprises.length > 1 && (
                      <Select
                        value={selected.id}
                        onValueChange={(id) =>
                          void navigate({
                            search: { orgId: id },
                            replace: true,
                          })
                        }
                      >
                        <SelectTrigger aria-label='选择企业'>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {enterprises.map((org) => (
                            <SelectItem key={org.id} value={org.id}>
                              {(enterpriseNames.get(org.name) ?? 0) > 1
                                ? `${org.name}（${org.slug}）`
                                : org.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                    <EnterpriseMemberAccounts
                      key={`${user.id}:${selected.id}`}
                      organization={selected}
                    />
                  </>
                ) : (
                  <p className='text-sm text-muted-foreground'>
                    暂无企业成员记录
                  </p>
                )}
              </SectionCard>
            </div>
          )
        }}
      </QueryContent>
      {resettingPassword && user && (
        <ResetPasswordDialog
          user={user}
          onClose={() => setResettingPassword(false)}
        />
      )}
    </PageLayout>
  )
}
