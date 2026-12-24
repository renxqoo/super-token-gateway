import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { opsApi } from '@/api'
import { AlertTriangle, ArrowUpRight } from 'lucide-react'
import { type AdminOrg } from '@/api/ops'
import { formatDateTime } from '@/lib/datetime'
import { formatCurrencyAtoms, formatFiatCents } from '@/lib/money'
import { cn } from '@/lib/utils'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Amount } from '@/components/display/amount'
import { DetailList } from '@/components/display/detail-list'
import { StatusBadge } from '@/components/display/status-badge'
import { EmptyState } from '@/components/page/empty-state'
import { QueryContent } from '@/components/page/query-content'
import {
  computeAllocationUsage,
  formatBudgetAvailableBreakdown,
  parseAtomsBigInt,
} from './org-balance-helpers'
import { OrgInvitationsAlertsSection } from './org-invitations-alerts-section'
import { OrgWalletGrantsSection } from './org-wallet-grants-section'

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
    queryFn: () => opsApi.getOrgDetail(org.id),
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
          <div className='grid grid-cols-1 items-stretch gap-3.5 sm:grid-cols-3'>
            <div className='token-well flex flex-col justify-between gap-2 p-4'>
              <div className='text-[12px] font-medium text-[var(--text-muted)]'>
                {isTeam ? '组织可用余额' : '账户可用余额'}
              </div>
              <div className='font-mono-tabular text-[22px] leading-tight font-bold tracking-tight text-[var(--text-primary)]'>
                <Amount
                  atoms={budget_summary.wallet_available_atoms}
                  currency={budget_summary.currency}
                  registry={registry}
                />
              </div>
              <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                {formatBudgetAvailableBreakdown(budget_summary, registry)}
              </div>
            </div>

            {isTeam ? (
              <>
                <div className='token-well flex flex-col justify-between gap-2 p-4'>
                  <div className='text-[12px] font-medium text-[var(--text-muted)]'>
                    成员总计 / 已暂停
                  </div>
                  <div className='font-mono-tabular text-[22px] leading-tight font-bold tracking-tight text-[var(--text-primary)]'>
                    {member_counts.total} / {member_counts.suspended}
                  </div>
                  <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                    有效配额 {budget_summary.active_allocation_count} 人
                    {active_api_key_count !== undefined
                      ? ` · 活跃密钥 ${active_api_key_count} 个`
                      : ''}
                    {(org_level_api_key_count ?? 0) > 0
                      ? `（含组织级 ${org_level_api_key_count} 个）`
                      : ''}
                  </div>
                </div>

                <div
                  className={cn(
                    'flex flex-col justify-between gap-2 rounded-xl border p-4',
                    budget_summary.overallocated
                      ? 'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)]'
                  )}
                >
                  <div className='flex items-center justify-between gap-2'>
                    <span
                      className={cn(
                        'text-[12px] font-medium',
                        budget_summary.overallocated
                          ? 'text-[var(--status-warning)]'
                          : 'text-[var(--text-muted)]'
                      )}
                    >
                      已分配成员额度
                    </span>
                    {budget_summary.overallocated && (
                      <Badge
                        variant='warning'
                        className='px-1.5 py-0 text-[11px]'
                      >
                        超配预警
                      </Badge>
                    )}
                  </div>
                  <div className='font-mono-tabular text-[22px] leading-tight font-bold tracking-tight text-[var(--text-primary)]'>
                    <Amount
                      atoms={budget_summary.total_allocated_atoms}
                      currency={budget_summary.currency}
                      registry={registry}
                    />
                  </div>
                  <div
                    className={cn(
                      'text-[11.5px]',
                      budget_summary.overallocated
                        ? 'text-[var(--status-warning)]'
                        : 'text-[var(--text-muted)]'
                    )}
                  >
                    {budget_summary.overallocated
                      ? '剩余配额总和超出可用余额'
                      : '预算余额充足'}
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className='token-well flex flex-col justify-between gap-2 p-4'>
                  <div className='text-[12px] font-medium text-[var(--text-muted)]'>
                    活跃 API Key
                  </div>
                  <div className='font-mono-tabular text-[22px] leading-tight font-bold tracking-tight text-[var(--text-primary)]'>
                    {active_api_key_count ?? 0} 个
                  </div>
                  <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                    最大并发 {organization.max_concurrency}
                  </div>
                </div>

                <div className='token-well flex flex-col justify-between gap-2 p-4'>
                  <div className='text-[12px] font-medium text-[var(--text-muted)]'>
                    近 30 天净消费
                  </div>
                  <div className='font-mono-tabular text-[22px] leading-tight font-bold tracking-tight text-[var(--text-primary)]'>
                    <Amount
                      atoms={usage_30d?.net_cost_atoms ?? '0'}
                      currency={budget_summary.currency}
                      registry={registry}
                    />
                  </div>
                  <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                    {Number(usage_30d?.request_count ?? '0').toLocaleString()}{' '}
                    次请求
                  </div>
                </div>
              </>
            )}
          </div>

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

export function OrgUsageAndInvoicesPanel({ org }: { org: AdminOrg }) {
  const { registry } = useCurrencies()
  const isTeam = org.kind === 'TEAM'

  const detailQuery = useQuery({
    queryKey: ['admin-org-detail', org.id],
    queryFn: () => opsApi.getOrgDetail(org.id),
    enabled: !isTeam,
  })

  const usageQuery = useQuery({
    queryKey: ['admin-org-member-usage', org.id],
    queryFn: () => opsApi.getOrgMemberUsage(org.id),
    enabled: isTeam,
  })

  const invoicesQuery = useQuery({
    queryKey: ['admin-org-invoices', org.id],
    queryFn: () => opsApi.listInvoices({ organization_id: org.id, limit: 50 }),
  })

  return (
    <div className='space-y-6'>
      {isTeam ? (
        <div className='space-y-2.5'>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <h4 className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
              近 30 天成员用量分摊
            </h4>
            {parseAtomsBigInt(usageQuery.data?.totals.gateway_rejected_count) >
              0n && (
              <Badge
                variant='warning'
                className='font-mono-tabular text-[11px]'
              >
                网关拦截合计{' '}
                {Number(
                  usageQuery.data?.totals.gateway_rejected_count ?? '0'
                ).toLocaleString()}
              </Badge>
            )}
          </div>
          <QueryContent query={usageQuery}>
            {(report) => {
              const totalOverspent = parseAtomsBigInt(
                report.budget_summary?.total_allocation_overspent_atoms
              )
              const hasOverspent =
                Boolean(report.budget_summary?.has_overspent_member) ||
                totalOverspent > 0n
              return report.items.length === 0 ? (
                <EmptyState
                  title='暂无成员用量数据'
                  description='近 30 天内该组织尚无成员推理消费记录。'
                />
              ) : (
                <div className='space-y-3'>
                  {hasOverspent && (
                    <Alert variant='destructive'>
                      <AlertTriangle className='size-4' />
                      <AlertTitle>存在成员子配额超支</AlertTitle>
                      <AlertDescription className='text-[12px]'>
                        该组织当前有成员消费超过已分配子配额上限
                        {totalOverspent > 0n
                          ? `（合计已超支 +${formatCurrencyAtoms(
                              totalOverspent,
                              report.currency,
                              { registry }
                            )}）`
                          : ''}
                        。
                      </AlertDescription>
                    </Alert>
                  )}
                  <div className='token-card overflow-hidden'>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>成员</TableHead>
                          <TableHead className='text-right'>
                            请求 / 失败
                          </TableHead>
                          <TableHead className='text-right'>
                            Tokens (入/出)
                          </TableHead>
                          <TableHead className='text-right'>
                            净消费 / 配额状态
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {report.items.map((item) => {
                          const rejectedCount = Number(
                            item.gateway_rejected_count ?? '0'
                          )
                          const allocUsage = item.allocated_atoms
                            ? computeAllocationUsage({
                                allocatedAtoms: item.allocated_atoms,
                                spentAtoms: item.allocation_spent_atoms,
                                overspentAtoms: item.allocation_overspent_atoms,
                              })
                            : null
                          return (
                            <TableRow key={item.user_id}>
                              <TableCell>
                                <div className='font-semibold text-[var(--text-primary)]'>
                                  {item.user_name || item.user_email}
                                </div>
                                <div className='font-mono-tabular mt-0.5 text-[11.5px] text-[var(--text-muted)]'>
                                  {item.user_email}
                                </div>
                              </TableCell>
                              <TableCell className='font-mono-tabular text-right text-[12px] whitespace-nowrap'>
                                <div className='inline-flex items-center justify-end gap-1.5'>
                                  <span>
                                    {Number(
                                      item.request_count
                                    ).toLocaleString()}{' '}
                                    /{' '}
                                    {Number(item.error_count).toLocaleString()}
                                  </span>
                                  {rejectedCount > 0 && (
                                    <Badge
                                      variant='warning'
                                      className='font-mono-tabular px-1.5 py-0 text-[10.5px]'
                                    >
                                      +{rejectedCount.toLocaleString()} 拦截
                                    </Badge>
                                  )}
                                </div>
                              </TableCell>
                              <TableCell className='font-mono-tabular text-right text-[12px] whitespace-nowrap text-[var(--text-secondary)]'>
                                {Number(item.input_tokens).toLocaleString()} /{' '}
                                {Number(item.output_tokens).toLocaleString()}
                              </TableCell>
                              <TableCell className='text-right whitespace-nowrap'>
                                <div className='font-semibold'>
                                  <Amount
                                    atoms={item.net_cost_atoms}
                                    currency={report.currency}
                                    registry={registry}
                                  />
                                </div>
                                {allocUsage && (
                                  <div className='mt-0.5 flex justify-end'>
                                    {allocUsage.isOverspent ? (
                                      <Badge
                                        variant='destructive'
                                        className='font-mono-tabular px-1.5 py-0 text-[10.5px]'
                                      >
                                        已超支 +
                                        {formatCurrencyAtoms(
                                          allocUsage.overspentAtoms,
                                          report.currency,
                                          { registry }
                                        )}{' '}
                                        ({allocUsage.percent.toFixed(1)}%)
                                      </Badge>
                                    ) : (
                                      <span className='font-mono-tabular text-[11px] text-[var(--text-muted)]'>
                                        余{' '}
                                        <Amount
                                          atoms={
                                            item.allocation_remaining_atoms ??
                                            '0'
                                          }
                                          currency={report.currency}
                                          registry={registry}
                                        />
                                      </span>
                                    )}
                                  </div>
                                )}
                              </TableCell>
                            </TableRow>
                          )
                        })}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              )
            }}
          </QueryContent>
        </div>
      ) : (
        <div className='space-y-2.5'>
          <h4 className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
            近 30 天账户用量汇总
          </h4>
          <QueryContent query={detailQuery}>
            {({ budget_summary, active_api_key_count, usage_30d }) => {
              const reqCount = Number(usage_30d?.request_count ?? '0')
              const errCount = Number(usage_30d?.error_count ?? '0')
              const inputTokens = Number(usage_30d?.input_tokens ?? '0')
              const outputTokens = Number(usage_30d?.output_tokens ?? '0')
              const refunded = BigInt(usage_30d?.refunded_atoms ?? '0')
              return (
                <div className='grid grid-cols-1 gap-3.5 sm:grid-cols-2'>
                  <div className='token-well flex flex-col justify-between gap-1.5 p-4'>
                    <div className='text-[12px] font-medium text-[var(--text-muted)]'>
                      近 30 天净消费
                    </div>
                    <div className='font-mono-tabular text-[20px] leading-tight font-bold text-[var(--text-primary)]'>
                      <Amount
                        atoms={usage_30d?.net_cost_atoms ?? '0'}
                        currency={budget_summary.currency}
                        registry={registry}
                      />
                    </div>
                    <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                      {refunded > 0n ? (
                        <span>
                          累计退款{' '}
                          <Amount
                            atoms={usage_30d?.refunded_atoms ?? '0'}
                            currency={budget_summary.currency}
                            registry={registry}
                          />
                        </span>
                      ) : (
                        '含该账户下全部 API Key 调用'
                      )}
                    </div>
                  </div>

                  <div className='token-well flex flex-col justify-between gap-1.5 p-4'>
                    <div className='text-[12px] font-medium text-[var(--text-muted)]'>
                      请求总数 / 失败
                    </div>
                    <div className='font-mono-tabular text-[20px] leading-tight font-bold text-[var(--text-primary)]'>
                      {reqCount.toLocaleString()} / {errCount.toLocaleString()}
                    </div>
                    <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                      活跃 API Key：{active_api_key_count ?? 0} 个
                    </div>
                  </div>

                  <div className='token-well flex flex-col justify-between gap-1.5 p-4'>
                    <div className='text-[12px] font-medium text-[var(--text-muted)]'>
                      输入 Tokens
                    </div>
                    <div className='font-mono-tabular text-[18px] leading-tight font-bold text-[var(--text-primary)]'>
                      {inputTokens.toLocaleString()}
                    </div>
                  </div>

                  <div className='token-well flex flex-col justify-between gap-1.5 p-4'>
                    <div className='text-[12px] font-medium text-[var(--text-muted)]'>
                      输出 Tokens
                    </div>
                    <div className='font-mono-tabular text-[18px] leading-tight font-bold text-[var(--text-primary)]'>
                      {outputTokens.toLocaleString()}
                    </div>
                  </div>
                </div>
              )
            }}
          </QueryContent>
        </div>
      )}

      <div className='space-y-2.5'>
        <h4 className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
          {isTeam ? '组织发票记录' : '账户发票记录'}
        </h4>
        <QueryContent query={invoicesQuery}>
          {({ items }) =>
            items.length === 0 ? (
              <EmptyState
                title='暂无已开具发票'
                description='客户完成充值订单并开具发票后将在此展示。'
              />
            ) : (
              <div className='token-card overflow-hidden'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>发票号</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead className='text-right'>金额</TableHead>
                      <TableHead>开具时间</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((inv) => (
                      <TableRow key={inv.id}>
                        <TableCell className='font-mono-tabular text-[12.5px] font-medium'>
                          {inv.invoice_number}
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              inv.status === 'ISSUED' ? 'success' : 'secondary'
                            }
                          >
                            {inv.status === 'ISSUED' ? '已开具' : '已作废'}
                          </Badge>
                        </TableCell>
                        <TableCell className='font-mono-tabular text-right text-[12.5px] font-semibold whitespace-nowrap'>
                          {formatFiatCents(
                            inv.amount_cents,
                            inv.currency,
                            registry
                          )}
                        </TableCell>
                        <TableCell className='font-mono-tabular text-[12px] whitespace-nowrap text-[var(--text-muted)]'>
                          {formatDateTime(inv.issued_at)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )
          }
        </QueryContent>
      </div>
    </div>
  )
}
