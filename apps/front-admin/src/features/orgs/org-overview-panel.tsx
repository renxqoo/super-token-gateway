import { useQuery } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { type AdminOrg } from '@/api/ops'
import { formatDateTime } from '@/lib/datetime'
import { formatFiatCents } from '@/lib/money'
import { useCurrencies } from '@/hooks/use-currencies'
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
import { StatCard } from '@/components/display/stat-card'
import { QueryContent } from '@/components/page/query-content'
import { OrgInvitationsAlertsSection } from './org-invitations-alerts-section'
import { OrgWalletGrantsSection } from './org-wallet-grants-section'

export function OrgOverviewPanel({ org }: { org: AdminOrg }) {
  const { registry } = useCurrencies()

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
      }) => (
        <div className='space-y-5'>
          <div className='grid gap-3 sm:grid-cols-3'>
            <StatCard
              label='组织可用余额'
              value={
                <Amount
                  atoms={budget_summary.wallet_available_atoms}
                  currency={budget_summary.currency}
                  registry={registry}
                />
              }
              hint={
                budget_summary.frozen_debt
                  ? '欠费冻结中'
                  : `现金 ${budget_summary.currency}`
              }
            />
            <StatCard
              label='成员总计 / 已暂停'
              value={`${member_counts.total} / ${member_counts.suspended}`}
              hint={`有效配额 ${budget_summary.active_allocation_count} 人`}
            />
            <StatCard
              label='已分配成员额度'
              value={
                <Amount
                  atoms={budget_summary.total_allocated_atoms}
                  currency={budget_summary.currency}
                  registry={registry}
                />
              }
              hint={
                budget_summary.overallocated
                  ? '超配预警（剩余配额>余额）'
                  : '预算充足'
              }
            />
          </div>

          <div className='space-y-2'>
            <h4 className='text-sm font-medium'>企业基础配置</h4>
            <DetailList
              items={[
                { label: '组织名称', value: organization.name },
                { label: 'Slug', value: organization.slug },
                {
                  label: '专属客户组 (customer_group_id)',
                  value: organization.customer_group_id ? (
                    <Badge variant='outline' className='font-mono'>
                      {organization.customer_group_id}
                    </Badge>
                  ) : (
                    '未分组'
                  ),
                },
                { label: '结算币种', value: organization.settlement_currency },
                ...(organization.referred_by_org_id
                  ? [
                      {
                        label: '推荐来源组织',
                        value: (
                          <span className='inline-flex flex-wrap items-center gap-1.5 text-xs'>
                            <span className='font-medium'>
                              {organization.referred_by_org_name ?? '未知组织'}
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
                  label: '最大并发',
                  value: String(organization.max_concurrency),
                },
                {
                  label: '创建时间',
                  value: formatDateTime(organization.created_at),
                },
              ]}
            />
          </div>

          <div className='space-y-2'>
            <h4 className='text-sm font-medium'>企业开票资料</h4>
            {billing_profile ? (
              <DetailList
                items={[
                  { label: '开票抬头', value: billing_profile.legal_name },
                  {
                    label: '税号 / Tax ID',
                    value: billing_profile.tax_id ?? '—',
                  },
                  {
                    label: '账单邮箱',
                    value: billing_profile.billing_email ?? '—',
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
              <p className='rounded-md border border-dashed p-3 text-xs text-muted-foreground'>
                该组织尚未配置企业开票资料。
              </p>
            )}
          </div>

          <div className='space-y-2'>
            <h4 className='text-sm font-medium'>组织路由偏好</h4>
            {routing_preferences ? (
              <DetailList
                items={[
                  {
                    label: '默认路由排序',
                    value: routing_preferences.default_provider_sort,
                  },
                  {
                    label: '仅 ZDR 零留存上游',
                    value: routing_preferences.zdr_only ? '已开启' : '未开启',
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
              <p className='rounded-md border border-dashed p-3 text-xs text-muted-foreground'>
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

  const usageQuery = useQuery({
    queryKey: ['admin-org-member-usage', org.id],
    queryFn: () => opsApi.getOrgMemberUsage(org.id),
  })

  const invoicesQuery = useQuery({
    queryKey: ['admin-org-invoices', org.id],
    queryFn: () => opsApi.listInvoices({ organization_id: org.id, limit: 50 }),
  })

  return (
    <div className='space-y-6'>
      <div className='space-y-2'>
        <h4 className='text-sm font-medium'>近 30 天成员用量分摊</h4>
        <QueryContent query={usageQuery}>
          {(report) =>
            report.items.length === 0 ? (
              <p className='rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground'>
                暂无成员用量数据。
              </p>
            ) : (
              <div className='overflow-x-auto rounded-md border'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>成员</TableHead>
                      <TableHead className='text-right'>请求 / 失败</TableHead>
                      <TableHead className='text-right'>
                        Tokens (入/出)
                      </TableHead>
                      <TableHead className='text-right'>净消费</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {report.items.map((item) => (
                      <TableRow key={item.user_id}>
                        <TableCell className='text-xs'>
                          <div className='font-medium'>
                            {item.user_name || item.user_email}
                          </div>
                          <div className='font-mono text-muted-foreground'>
                            {item.user_email}
                          </div>
                        </TableCell>
                        <TableCell className='text-right font-mono text-xs'>
                          {Number(item.request_count).toLocaleString()} /{' '}
                          {Number(item.error_count).toLocaleString()}
                        </TableCell>
                        <TableCell className='text-right font-mono text-xs'>
                          {Number(item.input_tokens).toLocaleString()} /{' '}
                          {Number(item.output_tokens).toLocaleString()}
                        </TableCell>
                        <TableCell className='text-right font-mono text-xs font-medium'>
                          <Amount
                            atoms={item.net_cost_atoms}
                            currency={report.currency}
                            registry={registry}
                          />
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

      <div className='space-y-2'>
        <h4 className='text-sm font-medium'>组织发票记录</h4>
        <QueryContent query={invoicesQuery}>
          {({ items }) =>
            items.length === 0 ? (
              <p className='rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground'>
                该组织暂无已开具发票。
              </p>
            ) : (
              <div className='overflow-x-auto rounded-md border'>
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
                        <TableCell className='font-mono text-xs'>
                          {inv.invoice_number}
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              inv.status === 'ISSUED' ? 'secondary' : 'outline'
                            }
                          >
                            {inv.status}
                          </Badge>
                        </TableCell>
                        <TableCell className='text-right font-mono text-xs'>
                          {formatFiatCents(
                            inv.amount_cents,
                            inv.currency,
                            registry
                          )}
                        </TableCell>
                        <TableCell className='text-xs text-muted-foreground'>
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
