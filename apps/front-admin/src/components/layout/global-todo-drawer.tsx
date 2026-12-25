import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { opsApi } from '@/api'
import { DetailSheet } from '@gateway/console-ui/display/detail-sheet'
import { formatCurrencyAtoms } from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { ArrowUpRight, CheckCircle2, RefreshCw } from 'lucide-react'
import { type PricingOperation } from '@/api/pricing'
import { operationLabel } from '@/lib/pricing'
import { statusLabel } from '@/lib/status'
import { useTodoDrawer } from '@/context/todo-drawer-context'
import { useCurrencies } from '@/hooks/use-currencies'

type TodoFilterTab = 'all' | 'supply' | 'finance' | 'risk' | 'apps'

const CHANNEL_ISSUE_LABELS: Record<string, string> = {
  auto_disabled: '已熔断',
  runtime_draining: '摘流中',
  runtime_disabled: '已停用',
  all_keys_cooled: '密钥冷却中',
}

export function GlobalTodoDrawer() {
  const { open, setOpen } = useTodoDrawer()
  const { registry } = useCurrencies()
  const queryClient = useQueryClient()
  const [tab, setTab] = useState<TodoFilterTab>('all')

  const query = useQuery({
    queryKey: ['admin-action-items'],
    queryFn: () => opsApi.getActionItems(),
    retry: false,
    enabled: open,
  })

  const data = query.data
  const counts = data?.counts
  const supplyCount = counts?.unhealthy_channels ?? 0
  const financeCount =
    (counts?.manual_review_async_tasks ?? 0) +
    (counts?.frozen_debt_organizations ?? 0)
  const riskCount = counts?.open_usage_monitor_findings ?? 0
  const appsCount = counts?.pending_enterprise_applications ?? 0
  const totalCount = data?.total_count ?? 0

  const showSupply = (tab === 'all' || tab === 'supply') && supplyCount > 0
  const showAsync =
    (tab === 'all' || tab === 'finance') &&
    (counts?.manual_review_async_tasks ?? 0) > 0
  const showRisk = (tab === 'all' || tab === 'risk') && riskCount > 0
  const showFrozen =
    (tab === 'all' || tab === 'finance') &&
    (counts?.frozen_debt_organizations ?? 0) > 0
  const showApps = (tab === 'all' || tab === 'apps') && appsCount > 0

  const tabs: { key: TodoFilterTab; label: string; count: number }[] = [
    { key: 'all', label: '全部', count: totalCount },
    { key: 'supply', label: '供给异常', count: supplyCount },
    { key: 'finance', label: '资金与复核', count: financeCount },
    { key: 'risk', label: '风控告警', count: riskCount },
    { key: 'apps', label: '组织申请', count: appsCount },
  ]

  function closeAndNavigate() {
    setOpen(false)
  }

  const lastSyncedLabel =
    query.dataUpdatedAt > 0
      ? new Date(query.dataUpdatedAt).toLocaleTimeString('zh-CN', {
          hour12: false,
        })
      : null

  return (
    <DetailSheet
      open={open}
      onClose={() => setOpen(false)}
      size='md'
      title='全局待办与异常处置'
      badge={
        totalCount > 0 ? (
          <Badge variant='destructive' className='font-mono-tabular'>
            {totalCount} 项待处理
          </Badge>
        ) : (
          <Badge variant='success'>全部清空</Badge>
        )
      }
      description={
        lastSyncedLabel
          ? `按影响面与资金风险自动排序 · 上次巡检 ${lastSyncedLabel}`
          : '按影响面与资金风险自动聚合平台实时巡检异常，点击即可直达处置。'
      }
      tabs={
        <div
          role='tablist'
          aria-label='待办类型筛选'
          className='no-scrollbar flex items-center gap-5 overflow-x-auto text-[13px]'
        >
          {tabs.map((item) => {
            const active = tab === item.key
            return (
              <button
                key={item.key}
                type='button'
                role='tab'
                aria-selected={active}
                onClick={() => setTab(item.key)}
                className={cn(
                  '-mb-px border-b-2 pb-2.5 whitespace-nowrap transition-colors',
                  active
                    ? 'border-[var(--brand-primary)] font-semibold text-[var(--brand-text)]'
                    : 'border-transparent font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                )}
              >
                {item.label} ({item.count})
              </button>
            )
          })}
        </div>
      }
      footer={
        <div className='flex w-full items-center justify-between gap-2'>
          <span className='font-mono-tabular text-[12px] text-[var(--text-muted)]'>
            实时同步 · 覆盖 5 类平台巡检源
          </span>
          <Button
            type='button'
            size='sm'
            disabled={query.isFetching}
            onClick={() =>
              void queryClient.invalidateQueries({
                queryKey: ['admin-action-items'],
              })
            }
          >
            <RefreshCw
              className={cn('size-3.5', query.isFetching && 'animate-spin')}
            />
            刷新巡检
          </Button>
        </div>
      }
    >
      {totalCount === 0 && !query.isPending && (
        <div className='flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-6 py-12 text-center'>
          <CheckCircle2 className='size-8 text-[var(--status-success)]' />
          <p className='text-[14px] font-semibold text-[var(--text-primary)]'>
            当前无待处理平台异常
          </p>
          <p className='text-[12px] text-[var(--text-muted)]'>
            渠道池、异步任务复核、用量监控、欠费账务与组织审批均处于健康状态。
          </p>
        </div>
      )}

      {showSupply && data && (
        <section className='space-y-2.5'>
          <div className='flex items-center justify-between'>
            <div className='flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]'>
              <span className='size-2 rounded-full bg-[var(--status-danger)]' />
              <span>异常渠道</span>
              <Badge variant='destructive' className='font-mono-tabular'>
                {supplyCount}
              </Badge>
            </div>
            <Link
              to='/channel-health'
              onClick={closeAndNavigate}
              className='btn-nowrap inline-flex items-center gap-0.5 text-[12px] font-medium text-[var(--brand-text)] hover:underline'
            >
              前往渠道健康看板
              <ArrowUpRight className='size-3.5' />
            </Link>
          </div>
          <div className='divide-y divide-[var(--border-subtle)] overflow-hidden rounded-xl border border-[var(--border-subtle)]'>
            {data.unhealthy_channels.map((ch) => (
              <div
                key={ch.channel_id}
                className='flex items-center justify-between gap-3 bg-[var(--bg-surface)] p-3.5'
              >
                <div className='min-w-0 space-y-1'>
                  <div className='flex items-center gap-2'>
                    <span className='truncate text-[13px] font-semibold text-[var(--text-primary)]'>
                      {ch.channel_name}
                    </span>
                    <Badge
                      variant={
                        ch.issue === 'all_keys_cooled'
                          ? 'warning'
                          : 'destructive'
                      }
                    >
                      {CHANNEL_ISSUE_LABELS[ch.issue] ?? ch.issue}
                    </Badge>
                  </div>
                  <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                    {ch.provider_preset} · 健康密钥 {ch.healthy_keys}/
                    {ch.enabled_keys}
                    {ch.cooled_keys > 0 ? ` · 冷却 ${ch.cooled_keys}` : ''}
                  </div>
                </div>
                <Button
                  size='sm'
                  variant='soft'
                  asChild
                  onClick={closeAndNavigate}
                >
                  <Link
                    to='/channel-health'
                    search={{ channel_id: ch.channel_id } as never}
                  >
                    处理
                  </Link>
                </Button>
              </div>
            ))}
          </div>
        </section>
      )}

      {showAsync && data && (
        <section className='space-y-2.5'>
          <div className='flex items-center justify-between'>
            <div className='flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]'>
              <span className='size-2 rounded-full bg-[var(--status-warning)]' />
              <span>待复核异步任务</span>
              <Badge variant='warning' className='font-mono-tabular'>
                {counts?.manual_review_async_tasks}
              </Badge>
            </div>
            <Link
              to='/async-tasks'
              onClick={closeAndNavigate}
              className='btn-nowrap inline-flex items-center gap-0.5 text-[12px] font-medium text-[var(--brand-text)] hover:underline'
            >
              前往人工复核队列
              <ArrowUpRight className='size-3.5' />
            </Link>
          </div>
          <div className='divide-y divide-[var(--border-subtle)] overflow-hidden rounded-xl border border-[var(--border-subtle)]'>
            {data.manual_review_async_tasks.map((task) => (
              <div
                key={task.id}
                className='flex items-center justify-between gap-3 bg-[var(--bg-surface)] p-3.5'
              >
                <div className='min-w-0 space-y-1'>
                  <div className='flex items-center gap-2'>
                    <span className='font-mono-tabular truncate text-[13px] font-semibold text-[var(--text-primary)]'>
                      {task.model_public_id}
                    </span>
                    <Badge variant='warning'>
                      {operationLabel(task.operation as PricingOperation)}
                    </Badge>
                  </div>
                  <div className='font-mono-tabular truncate text-[11.5px] text-[var(--text-muted)]'>
                    {task.public_id} ·{' '}
                    {task.failure_category ??
                      statusLabel('asyncTaskStatus', task.status)}
                  </div>
                </div>
                <Button size='sm' asChild onClick={closeAndNavigate}>
                  <Link to='/async-tasks'>立即复核</Link>
                </Button>
              </div>
            ))}
          </div>
        </section>
      )}

      {showRisk && data && (
        <section className='space-y-2.5'>
          <div className='flex items-center justify-between'>
            <div className='flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]'>
              <span className='size-2 rounded-full bg-[var(--status-danger)]' />
              <span>异常用量告警</span>
              <Badge variant='destructive' className='font-mono-tabular'>
                {riskCount}
              </Badge>
            </div>
            <Link
              to='/usage-monitor'
              onClick={closeAndNavigate}
              className='btn-nowrap inline-flex items-center gap-0.5 text-[12px] font-medium text-[var(--brand-text)] hover:underline'
            >
              前往异常监控
              <ArrowUpRight className='size-3.5' />
            </Link>
          </div>
          <div className='divide-y divide-[var(--border-subtle)] overflow-hidden rounded-xl border border-[var(--border-subtle)]'>
            {data.open_usage_monitor_findings.map((finding) => (
              <div
                key={finding.id}
                className='flex items-center justify-between gap-3 bg-[var(--bg-surface)] p-3.5'
              >
                <div className='min-w-0 space-y-1'>
                  <div className='flex items-center gap-2'>
                    <span className='truncate text-[13px] font-semibold text-[var(--text-primary)]'>
                      {finding.organization_name ?? finding.organization_id}
                    </span>
                    <Badge variant='destructive'>
                      {statusLabel('usageMonitorRule', finding.rule_code)}
                    </Badge>
                  </div>
                  <div className='text-[11.5px] text-[var(--text-muted)]'>
                    等级 {statusLabel('usageMonitorSeverity', finding.severity)}{' '}
                    · 状态 {statusLabel('usageMonitorStatus', finding.status)}
                  </div>
                </div>
                <Button
                  size='sm'
                  variant='outline'
                  className='border-[var(--status-danger-border)] text-[var(--status-danger)] hover:bg-[var(--status-danger-bg)]'
                  asChild
                  onClick={closeAndNavigate}
                >
                  <Link to='/usage-monitor'>进入处置</Link>
                </Button>
              </div>
            ))}
          </div>
        </section>
      )}

      {showFrozen && data && (
        <section className='space-y-2.5'>
          <div className='flex items-center justify-between'>
            <div className='flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]'>
              <span className='size-2 rounded-full bg-[var(--status-danger)]' />
              <span>欠费冻结组织</span>
              <Badge variant='destructive' className='font-mono-tabular'>
                {counts?.frozen_debt_organizations}
              </Badge>
            </div>
            <Link
              to='/orgs'
              onClick={closeAndNavigate}
              className='btn-nowrap inline-flex items-center gap-0.5 text-[12px] font-medium text-[var(--brand-text)] hover:underline'
            >
              前往客户与账户
              <ArrowUpRight className='size-3.5' />
            </Link>
          </div>
          <div className='divide-y divide-[var(--border-subtle)] overflow-hidden rounded-xl border border-[var(--border-subtle)]'>
            {data.frozen_debt_organizations.map((org) => (
              <div
                key={org.organization_id}
                className='flex items-center justify-between gap-3 bg-[var(--bg-surface)] p-3.5'
              >
                <div className='min-w-0 space-y-1'>
                  <div className='flex items-center gap-2'>
                    <span className='truncate text-[13px] font-semibold text-[var(--text-primary)]'>
                      {org.organization_name}
                    </span>
                    <Badge variant='destructive' className='font-mono-tabular'>
                      -
                      {formatCurrencyAtoms(org.debt_atoms, org.currency, {
                        registry,
                      })}
                    </Badge>
                  </div>
                  <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                    {org.slug} · 已自动暂停推理调用
                  </div>
                </div>
                <Button
                  size='sm'
                  variant='soft'
                  asChild
                  onClick={closeAndNavigate}
                >
                  <Link to='/orgs'>钱包调账</Link>
                </Button>
              </div>
            ))}
          </div>
        </section>
      )}

      {showApps && data && (
        <section className='space-y-2.5'>
          <div className='flex items-center justify-between'>
            <div className='flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]'>
              <span className='size-2 rounded-full bg-[var(--brand-primary)]' />
              <span>待审批组织申请</span>
              <Badge variant='brand' className='font-mono-tabular'>
                {appsCount}
              </Badge>
            </div>
            <Link
              to='/enterprise-applications'
              onClick={closeAndNavigate}
              className='btn-nowrap inline-flex items-center gap-0.5 text-[12px] font-medium text-[var(--brand-text)] hover:underline'
            >
              前往组织申请审批
              <ArrowUpRight className='size-3.5' />
            </Link>
          </div>
          <div className='divide-y divide-[var(--border-subtle)] overflow-hidden rounded-xl border border-[var(--border-subtle)]'>
            {(data.pending_enterprise_applications ?? []).map((app) => (
              <div
                key={app.id}
                className='flex items-center justify-between gap-3 bg-[var(--bg-surface)] p-3.5'
              >
                <div className='min-w-0 space-y-1'>
                  <div className='flex items-center gap-2'>
                    <span className='truncate text-[13px] font-semibold text-[var(--text-primary)]'>
                      {app.company_name}
                    </span>
                    <Badge variant='brand' className='font-mono-tabular'>
                      {app.settlement_currency}
                    </Badge>
                  </div>
                  <div className='font-mono-tabular truncate text-[11.5px] text-[var(--text-muted)]'>
                    申请人：{app.applicant_name} ({app.applicant_email})
                  </div>
                </div>
                <Button size='sm' asChild onClick={closeAndNavigate}>
                  <Link to='/enterprise-applications'>去审批</Link>
                </Button>
              </div>
            ))}
          </div>
        </section>
      )}
    </DetailSheet>
  )
}
