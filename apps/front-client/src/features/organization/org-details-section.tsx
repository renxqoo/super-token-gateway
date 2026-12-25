import { type UseQueryResult } from '@tanstack/react-query'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { DetailList } from '@gateway/console-ui/display/detail-list'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import {
  currencyBadgeLabel,
  type CurrencyCatalog,
} from '@gateway/console-ui/lib/money'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { ArrowLeftRight, Lock, Pencil, Plus } from 'lucide-react'
import {
  type CreateInvitationResponse,
  type OrgDetailResponse,
  type PendingOrgInvitation,
} from '@/api/orgs'
import { StatusBadge } from '@/components/display/status-badge'
import { invitationDeliveryText, resolveInviteUrl } from './invitation-format'

type OrgDetailsSectionProps = {
  orgQuery: UseQueryResult<OrgDetailResponse, Error>
  isTeamOrg: boolean
  isOrgAdmin: boolean
  isTeamMember: boolean
  isCurrencyLocked: boolean
  isSoleOwner: boolean
  canSelfOnboard: boolean
  onboardingLabel: string
  currencyLockedMessage: string | null
  currenciesByCode: CurrencyCatalog
  pendingInvites: readonly PendingOrgInvitation[]
  acceptingPending: boolean
  inviteResult: CreateInvitationResponse | null
  onSwitchCurrency: () => void
  onRename: () => void
  onCreateOrg: () => void
  onAcceptPending: (inv: PendingOrgInvitation) => void
  onDismissInviteResult: () => void
}

export function OrgDetailsSection({
  orgQuery,
  isTeamOrg,
  isOrgAdmin,
  isTeamMember,
  isCurrencyLocked,
  isSoleOwner,
  canSelfOnboard,
  onboardingLabel,
  currencyLockedMessage,
  currenciesByCode,
  pendingInvites,
  acceptingPending,
  inviteResult,
  onSwitchCurrency,
  onRename,
  onCreateOrg,
  onAcceptPending,
  onDismissInviteResult,
}: OrgDetailsSectionProps) {
  return (
    <>
      <SectionCard
        title={isTeamOrg ? '当前组织详情' : '当前个人账户详情'}
        actions={
          isOrgAdmin && orgQuery.data ? (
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
                onClick={onSwitchCurrency}
              >
                <ArrowLeftRight /> 切换结算币种
              </Button>
              <Button size='sm' variant='outline' onClick={onRename}>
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
                            currenciesByCode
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
                  ...(!isTeamMember && organization.referral_code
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
              <Button size='sm' variant='outline' onClick={onCreateOrg}>
                <Plus className='size-3.5' /> {onboardingLabel}
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}

      {pendingInvites.length > 0 && (
        <SectionCard
          title='待处理的组织邀请'
          description='以下组织已向您的邮箱发送加入邀请，点击「接受邀请」即可立即加入。'
        >
          <div className='space-y-2.5' data-testid='pending-invitations-list'>
            {pendingInvites.map((inv) => (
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
                  disabled={acceptingPending}
                  onClick={() => onAcceptPending(inv)}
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
              <Button size='sm' variant='ghost' onClick={onDismissInviteResult}>
                关闭
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      )}
    </>
  )
}
