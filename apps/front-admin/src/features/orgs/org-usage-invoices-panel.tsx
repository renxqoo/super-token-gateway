import { useQuery } from '@tanstack/react-query'
import { invoicesApi, orgsApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import {
  formatCurrencyAtoms,
  formatFiatCents,
} from '@gateway/console-ui/lib/money'
import { EmptyState } from '@gateway/console-ui/page/empty-state'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Badge } from '@gateway/console-ui/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { AlertTriangle } from 'lucide-react'
import { type AdminOrg } from '@/api/orgs'
import { useCurrencies } from '@/hooks/use-currencies'
import { computeAllocationUsage, parseAtomsBigInt } from './org-balance-helpers'

export function OrgUsageAndInvoicesPanel({ org }: { org: AdminOrg }) {
  const { registry } = useCurrencies()
  const isTeam = org.kind === 'TEAM'

  const detailQuery = useQuery({
    queryKey: ['admin-org-detail', org.id],
    queryFn: () => orgsApi.getOrgDetail(org.id),
    enabled: !isTeam,
  })

  const usageQuery = useQuery({
    queryKey: ['admin-org-member-usage', org.id],
    queryFn: () => orgsApi.getOrgMemberUsage(org.id),
    enabled: isTeam,
  })

  const invoicesQuery = useQuery({
    queryKey: ['admin-org-invoices', org.id],
    queryFn: () =>
      invoicesApi.listInvoices({ organization_id: org.id, limit: 50 }),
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
