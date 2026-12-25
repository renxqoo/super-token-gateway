import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { cn } from '@gateway/console-ui/lib/utils'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Label } from '@gateway/console-ui/ui/label'
import { Switch } from '@gateway/console-ui/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react'

const INVARIANT_META: Readonly<
  Record<string, { label: string; formula: string }>
> = {
  I1: {
    label: '钱包现金余额与账本流水守恒',
    formula: 'SUM(ledger_entries.cash_delta) == wallet.cash_balance',
  },
  I2: {
    label: '赠金批次余量与账本发放/消耗守恒',
    formula: 'SUM(wallet_grants.remaining) == SUM(ledger_entries.grant_delta)',
  },
  I3: {
    label: '周期订阅额度与重置/扣减流水守恒',
    formula: 'sub.remaining_atoms == allowance_atoms - SUM(sub_usage)',
  },
  I4: {
    label: '调用账单结算与退款流水守恒',
    formula:
      'SUM(charges.billed - charges.refunded) == SUM(usage_ledger) && dup_req == 0',
  },
  I5: {
    label: '账本边界与非负约束核验',
    formula:
      'grants.remaining >= 0 && sub.remaining >= 0 && refunded <= billed',
  },
  I6: {
    label: 'PostgreSQL 账本与 Redis 实时配额缓存一致',
    formula: 'redis.quota_available(org) == pg_wallet.available_balance',
  },
}

export function ConservationTab() {
  const [includeRedis, setIncludeRedis] = useState(true)
  const [violationsExpanded, setViolationsExpanded] = useState(true)

  const query = useQuery({
    queryKey: ['admin-billing-conservation', includeRedis],
    queryFn: () =>
      billingApi.getConservationReport({
        include_redis: includeRedis ? 'true' : 'false',
      }),
  })

  return (
    <div className='space-y-5'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div className='inline-flex h-9 items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3.5 text-[12.5px] text-[var(--text-secondary)]'>
          <Database
            aria-hidden='true'
            className='size-3.5 shrink-0 text-[var(--text-muted)]'
          />
          <span className='font-mono-tabular font-medium'>
            PostgreSQL REPEATABLE READ 快照
          </span>
        </div>

        <div className='flex flex-wrap items-center gap-4'>
          <div className='flex items-center gap-2.5'>
            <Label
              htmlFor='cons-redis'
              className='text-[12.5px] font-medium text-[var(--text-primary)]'
            >
              含 Redis I6 对账
            </Label>
            <Switch
              id='cons-redis'
              checked={includeRedis}
              onCheckedChange={setIncludeRedis}
            />
          </div>

          <Button
            type='button'
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {query.isFetching ? (
              <RefreshCw className='size-4 animate-spin' />
            ) : (
              <ShieldCheck className='size-4' />
            )}
            重新核账
          </Button>
        </div>
      </div>

      <QueryContent query={query}>
        {(report) => (
          <div className='space-y-5'>
            <section
              className={cn(
                'flex flex-wrap items-center justify-between gap-6 rounded-2xl border px-6 py-5 shadow-[var(--shadow-card)]',
                report.ok
                  ? 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]'
                  : 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
              )}
            >
              <div className='flex min-w-0 items-center gap-4'>
                <div
                  className={cn(
                    'flex size-11 shrink-0 items-center justify-center rounded-xl border bg-[var(--bg-surface)]',
                    report.ok
                      ? 'border-[var(--status-success-border)] text-[var(--status-success)]'
                      : 'border-[var(--status-danger-border)] text-[var(--status-danger)]'
                  )}
                >
                  {report.ok ? (
                    <CheckCircle2 aria-hidden='true' className='size-6' />
                  ) : (
                    <ShieldAlert aria-hidden='true' className='size-6' />
                  )}
                </div>
                <div className='min-w-0'>
                  <div className='text-[16px] font-bold tracking-tight'>
                    {report.ok
                      ? `核账通过：${report.invariants_checked} 项不变量全部零偏差`
                      : `核账发现 ${report.violation_count} 项守恒违例`}
                  </div>
                  <div className='mt-1 text-[12.5px] opacity-90'>
                    {report.ok
                      ? '全量账本流水、赠金批次、周期额度与实时配额缓存一致性校验完成，未发现账务漂移。'
                      : '检测到账本与余额快照之间存在偏差，请立即展开下方违例明细核查受影响组织。'}
                  </div>
                </div>
              </div>

              <div className='flex shrink-0 items-center gap-6'>
                <div className='text-right'>
                  <div className='text-[11.5px] font-medium opacity-85'>
                    核验时间
                  </div>
                  <div className='font-mono-tabular mt-0.5 text-[13px] font-semibold whitespace-nowrap'>
                    {formatDateTime(report.checked_at)}
                  </div>
                </div>
                <div
                  aria-hidden='true'
                  className={cn(
                    'h-8 w-px',
                    report.ok
                      ? 'bg-[var(--status-success-border)]'
                      : 'bg-[var(--status-danger-border)]'
                  )}
                />
                <div className='text-right'>
                  <div className='text-[11.5px] font-medium opacity-85'>
                    检查不变量
                  </div>
                  <div className='font-kpi-tabular mt-0.5 text-[20px] leading-tight font-bold'>
                    {report.invariants_checked}
                  </div>
                </div>
                <div
                  aria-hidden='true'
                  className={cn(
                    'h-8 w-px',
                    report.ok
                      ? 'bg-[var(--status-success-border)]'
                      : 'bg-[var(--status-danger-border)]'
                  )}
                />
                <div className='text-right'>
                  <div className='text-[11.5px] font-medium opacity-85'>
                    违例数
                  </div>
                  <div className='font-kpi-tabular mt-0.5 text-[20px] leading-tight font-bold'>
                    {report.violation_count}
                  </div>
                </div>
              </div>
            </section>

            <DataTableCard
              countLabel={`共 ${report.invariants.length} 项核心守恒不变量 · ${
                report.include_redis
                  ? `已启用 Redis I6 对账 · 在途预占 ${report.metrics.i6_redis_holds_count} 笔`
                  : '仅 PostgreSQL 核验'
              }`}
            >
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className='w-20'>编号</TableHead>
                    <TableHead>守恒不变量</TableHead>
                    <TableHead>核验公式说明</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead className='w-32 text-right'>偏差值</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.invariants.map((item) => {
                    const meta = INVARIANT_META[item.id]
                    return (
                      <TableRow key={item.id}>
                        <TableCell>
                          <span
                            className={cn(
                              'font-mono-tabular inline-flex rounded-md border px-2 py-0.5 text-[12px] font-bold',
                              item.ok
                                ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand-on-soft)]'
                                : 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
                            )}
                          >
                            {item.id}
                          </span>
                        </TableCell>
                        <TableCell>
                          <div className='font-semibold text-[var(--text-primary)]'>
                            {meta?.label ?? item.name}
                          </div>
                          {meta && (
                            <div className='mt-0.5 text-[11.5px] text-[var(--text-muted)]'>
                              {item.name}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className='font-mono-tabular text-[12px] text-[var(--text-secondary)]'>
                          {meta?.formula ?? '—'}
                        </TableCell>
                        <TableCell>
                          <Badge variant={item.ok ? 'success' : 'destructive'}>
                            <span
                              aria-hidden='true'
                              className={cn(
                                'size-1.5 shrink-0 rounded-full',
                                item.ok
                                  ? 'bg-[var(--status-success)]'
                                  : 'bg-[var(--status-danger)]'
                              )}
                            />
                            {item.ok ? '通过（0 偏差）' : '存在偏差'}
                          </Badge>
                        </TableCell>
                        <TableCell
                          className={cn(
                            'font-mono-tabular text-right text-[13px] font-semibold whitespace-nowrap',
                            item.ok
                              ? 'text-[var(--status-success)]'
                              : 'text-[var(--status-danger)]'
                          )}
                        >
                          {item.value}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </DataTableCard>

            {report.violations.length > 0 && (
              <div className='overflow-hidden rounded-xl border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)]'>
                <button
                  type='button'
                  aria-expanded={violationsExpanded}
                  onClick={() => setViolationsExpanded((prev) => !prev)}
                  className='flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-[13px] font-semibold text-[var(--status-danger)] transition-colors hover:bg-black/5'
                >
                  <span className='flex items-center gap-2'>
                    <ShieldAlert
                      aria-hidden='true'
                      className='size-4 shrink-0'
                    />
                    <span>违例明细（{report.violations.length} 条）</span>
                  </span>
                  {violationsExpanded ? (
                    <ChevronUp aria-hidden='true' className='size-4 shrink-0' />
                  ) : (
                    <ChevronDown
                      aria-hidden='true'
                      className='size-4 shrink-0'
                    />
                  )}
                </button>
                {violationsExpanded && (
                  <div className='border-t border-[var(--status-danger-border)] bg-[var(--bg-code)] px-4 py-3 text-[12px] text-slate-100'>
                    <ul className='font-mono-tabular list-disc space-y-1 ps-4'>
                      {report.violations.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </QueryContent>
    </div>
  )
}
