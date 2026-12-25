import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { orgsApi } from '@/api'
import { DetailList } from '@gateway/console-ui/display/detail-list'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Badge } from '@gateway/console-ui/ui/badge'
import { ArrowUpRight } from 'lucide-react'
import { type AdminOrg } from '@/api/orgs'
import { useCurrencies } from '@/hooks/use-currencies'
import { StatusBadge } from '@/components/display/status-badge'
import { OrgInvitationsAlertsSection } from './org-invitations-alerts-section'
import { OrgKpiStrip } from './org-kpi-strip'
import { OrgWalletGrantsSection } from './org-wallet-grants-section'

export { OrgUsageAndInvoicesPanel } from './org-usage-invoices-panel'

export function OrgOverviewPanel({
  org,
  onNavigateClose,
}: {
  org: AdminOrg
  onNavigateClose?: () => void
}) {
  const { registry } = useCurrencies()
  const isTeam = org.kind === 'TEAM'

  const detailQuery = useQuery({
    queryKey: ['admin-org-detail', org.id],
    queryFn: () => orgsApi.getOrgDetail(org.id),
  })

  return (
    <QueryContent query={detailQuery}>
      {({
        organization,
        budget_summary,
        billing_profile,
        routing_preferences,
        member_counts,
        active_api_key_count,
        org_level_api_key_count,
        usage_30d,
      }) => (
        <div className='space-y-5'>
          <OrgKpiStrip
            isTeam={isTeam}
            organization={organization}
            budgetSummary={budget_summary}
            memberCounts={member_counts}
            activeApiKeyCount={active_api_key_count}
            orgLevelApiKeyCount={org_level_api_key_count}
            usage30d={usage_30d}
            registry={registry}
          />

          <div className='token-card space-y-3 p-4'>
            <h4 className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
              {isTeam ? '组织基础配置' : '账户基础配置'}
            </h4>
            <DetailList
              items={[
                {
                  label: isTeam ? '组织名称' : '账户名称',
                  value: organization.name,
                },
                ...(organization.owner_email
                  ? [
                      {
                        label: isTeam ? '组织负责人' : '归属登录账号',
                        value: (
                          <span className='font-mono-tabular text-[12px] break-all'>
                            {organization.owner_email}
                            {organization.owner_name
                              ? `（${organization.owner_name}）`
                              : ''}
                          </span>
                        ),
                      },
                    ]
                  : []),
                {
                  label: 'Slug',
                  value: (
                    <span className='font-mono-tabular'>
                      {organization.slug}
                    </span>
                  ),
                },
                {
                  label: '专属客户组',
                  value: organization.customer_group_id ? (
                    <Badge variant='brand' className='font-mono-tabular'>
                      {organization.customer_group_id}
                    </Badge>
                  ) : (
                    '未分组'
                  ),
                },
                {
                  label: '结算币种',
                  value: (
                    <StatusBadge
                      domain='currency'
                      value={organization.settlement_currency}
                    />
                  ),
                },
                ...(organization.referred_by_org_id
                  ? [
                      {
                        label: '推荐来源',
                        value: (
                          <span className='inline-flex flex-wrap items-center gap-1.5 text-[12px]'>
                            <span className='font-medium'>
                              {organization.referred_by_org_name ?? '未知账户'}
                            </span>
                            {organization.referred_by_org_slug && (
                              <Badge
                                variant='outline'
                                className='font-mono-tabular'
                              >
                                {organization.referred_by_org_slug}
                              </Badge>
                            )}
                          </span>
                        ),
                      },
                    ]
                  : []),
                {
                  label: '最大并发',
                  value: (
                    <span className='font-mono-tabular'>
                      {organization.max_concurrency}
                    </span>
                  ),
                },
                ...(isTeam
                  ? [
                      {
                        label: '活跃 API Key',
                        value: (
                          <span className='inline-flex flex-wrap items-center gap-2 text-[12px]'>
                            <span className='font-mono-tabular font-medium'>
                              合计 {active_api_key_count ?? 0}{' '}
                              个（组织级未绑定成员：
                              {org_level_api_key_count ?? 0} 个）
                            </span>
                            <Link
                              to='/api-keys'
                              search={{ organization_id: org.id }}
                              onClick={onNavigateClose}
                              className='inline-flex items-center gap-0.5 font-medium text-[var(--brand-text)] hover:underline'
                            >
                              <span>管理密钥</span>
                              <ArrowUpRight className='size-3' />
                            </Link>
                          </span>
                        ),
                      },
                      {
                        label: '成员自主建 Key',
                        value: (
                          <Badge
                            variant={
                              organization.allow_member_key_creation !== false
                                ? 'success'
                                : 'secondary'
                            }
                          >
                            {organization.allow_member_key_creation !== false
                              ? '允许普通成员创建'
                              : '仅管理员可创建'}
                          </Badge>
                        ),
                      },
                    ]
                  : []),
                {
                  label: '创建时间',
                  value: (
                    <span className='font-mono-tabular text-[12px]'>
                      {formatDateTime(organization.created_at)}
                    </span>
                  ),
                },
              ]}
            />
          </div>

          <div className='token-card space-y-3 p-4'>
            <h4 className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
              {isTeam ? '组织开票资料' : '账户开票资料'}
            </h4>
            {billing_profile ? (
              <DetailList
                items={[
                  { label: '开票抬头', value: billing_profile.legal_name },
                  {
                    label: '税号 / Tax ID',
                    value: (
                      <span className='font-mono-tabular'>
                        {billing_profile.tax_id ?? '—'}
                      </span>
                    ),
                  },
                  {
                    label: '账单邮箱',
                    value: (
                      <span className='font-mono-tabular text-[12px]'>
                        {billing_profile.billing_email ?? '—'}
                      </span>
                    ),
                  },
                  {
                    label: '地址',
                    value:
                      [
                        billing_profile.country,
                        billing_profile.city,
                        billing_profile.address_line1,
                      ]
                        .filter(Boolean)
                        .join(' · ') || '—',
                  },
                ]}
              />
            ) : (
              <p className='rounded-lg border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-3.5 text-[12px] text-[var(--text-muted)]'>
                {isTeam
                  ? '该组织尚未配置开票资料。'
                  : '该个人账户尚未配置开票资料。'}
              </p>
            )}
          </div>

          <div className='token-card space-y-3 p-4'>
            <h4 className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
              {isTeam ? '组织路由偏好' : '账户路由偏好'}
            </h4>
            {routing_preferences ? (
              <DetailList
                items={[
                  {
                    label: '默认路由排序',
                    value: (
                      <Badge variant='secondary' className='font-mono-tabular'>
                        {routing_preferences.default_provider_sort}
                      </Badge>
                    ),
                  },
                  {
                    label: '仅 ZDR 零留存上游',
                    value: (
                      <Badge
                        variant={
                          routing_preferences.zdr_only ? 'success' : 'outline'
                        }
                      >
                        {routing_preferences.zdr_only ? '已开启' : '未开启'}
                      </Badge>
                    ),
                  },
                  {
                    label: '允许供应商',
                    value:
                      routing_preferences.allowed_providers.join(', ') ||
                      '不限',
                  },
                  {
                    label: '忽略供应商',
                    value:
                      routing_preferences.ignored_providers.join(', ') || '无',
                  },
                  {
                    label: '兜底模型',
                    value:
                      routing_preferences.fallback_models.join(', ') || '无',
                  },
                ]}
              />
            ) : (
              <p className='rounded-lg border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-3.5 text-[12px] text-[var(--text-muted)]'>
                使用平台默认路由策略。
              </p>
            )}
          </div>

          <OrgWalletGrantsSection org={org} />
          <OrgInvitationsAlertsSection org={org} />
        </div>
      )}
    </QueryContent>
  )
}
