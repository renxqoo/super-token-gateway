import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { opsApi } from '@/api'
import { ArrowRight } from 'lucide-react'
import { useTodoDrawer } from '@/context/todo-drawer-context'

type OverviewActionItemsProps = {
  unconvertedCurrencies?: readonly string[]
}

export function OverviewActionItems({
  unconvertedCurrencies = [],
}: OverviewActionItemsProps) {
  const { openTodoDrawer } = useTodoDrawer()
  const query = useQuery({
    queryKey: ['admin-action-items'],
    queryFn: () => opsApi.getActionItems(),
    retry: false,
  })

  const data = query.data
  const totalCount = data?.total_count ?? 0
  if (totalCount === 0 && unconvertedCurrencies.length === 0) return null

  return (
    <section
      aria-label='待处理事项摘要'
      className='flex min-h-[44px] flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-4 py-2'
    >
      <div className='flex flex-wrap items-center gap-2 text-[12.5px]'>
        {totalCount > 0 && (
          <span className='font-semibold whitespace-nowrap text-[var(--text-primary)]'>
            待处理 {totalCount} 项：
          </span>
        )}
        {data && data.counts.unhealthy_channels > 0 && (
          <Link
            to='/channel-health'
            className='inline-flex items-center gap-1.5 rounded-full border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-2.5 py-0.5 text-[12px] font-medium whitespace-nowrap text-[var(--status-danger)] transition-opacity hover:opacity-85'
          >
            <span className='size-1.5 rounded-full bg-[var(--status-danger)]' />
            <span>异常渠道 {data.counts.unhealthy_channels}</span>
          </Link>
        )}
        {data && data.counts.manual_review_async_tasks > 0 && (
          <Link
            to='/async-tasks'
            className='inline-flex items-center gap-1.5 rounded-full border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-2.5 py-0.5 text-[12px] font-medium whitespace-nowrap text-[var(--status-warning)] transition-opacity hover:opacity-85'
          >
            <span className='size-1.5 rounded-full bg-[var(--status-warning)]' />
            <span>待复核异步任务 {data.counts.manual_review_async_tasks}</span>
          </Link>
        )}
        {data && data.counts.open_usage_monitor_findings > 0 && (
          <Link
            to='/usage-monitor'
            className='inline-flex items-center gap-1.5 rounded-full border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-2.5 py-0.5 text-[12px] font-medium whitespace-nowrap text-[var(--status-danger)] transition-opacity hover:opacity-85'
          >
            <span className='size-1.5 rounded-full bg-[var(--status-danger)]' />
            <span>异常用量告警 {data.counts.open_usage_monitor_findings}</span>
          </Link>
        )}
        {data && (data.counts.pending_enterprise_applications ?? 0) > 0 && (
          <Link
            to='/enterprise-applications'
            className='inline-flex items-center gap-1.5 rounded-full border border-[var(--brand-border)] bg-[var(--brand-soft)] px-2.5 py-0.5 text-[12px] font-medium whitespace-nowrap text-[var(--brand-on-soft)] transition-opacity hover:opacity-85'
          >
            <span className='size-1.5 rounded-full bg-[var(--brand-primary)]' />
            <span>
              待审批组织申请 {data.counts.pending_enterprise_applications}
            </span>
          </Link>
        )}
        {data && data.counts.frozen_debt_organizations > 0 && (
          <Link
            to='/orgs'
            className='inline-flex items-center gap-1.5 rounded-full border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-2.5 py-0.5 text-[12px] font-medium whitespace-nowrap text-[var(--status-danger)] transition-opacity hover:opacity-85'
          >
            <span className='size-1.5 rounded-full bg-[var(--status-danger)]' />
            <span>欠费冻结组织 {data.counts.frozen_debt_organizations}</span>
          </Link>
        )}
        {unconvertedCurrencies.length > 0 && (
          <Link
            to='/currencies'
            className='border-s border-[var(--border-subtle)] ps-2.5 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
          >
            FX 提示：{unconvertedCurrencies.join('、')} 汇率未配置
          </Link>
        )}
      </div>

      {totalCount > 0 && (
        <button
          type='button'
          onClick={openTodoDrawer}
          className='inline-flex shrink-0 items-center gap-1 text-[12.5px] font-semibold text-[var(--brand-text)] hover:underline'
        >
          <span>展开待办抽屉</span>
          <ArrowRight className='size-3.5' />
        </button>
      )}
    </section>
  )
}
