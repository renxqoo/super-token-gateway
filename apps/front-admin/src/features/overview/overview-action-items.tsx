import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { opsApi } from '@/api'
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  ClipboardCheck,
  HeartPulse,
  ListChecks,
  ShieldAlert,
} from 'lucide-react'
import { formatCurrencyAtoms } from '@/lib/money'
import { useCurrencies } from '@/hooks/use-currencies'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { SectionCard } from '@/components/page/section-card'

const CHANNEL_ISSUE_LABELS: Record<string, string> = {
  auto_disabled: '自动熔断停用',
  runtime_draining: '运行时摘流中',
  runtime_disabled: '运行时停用',
  all_keys_cooled: '全部密钥冷却中',
}

export function OverviewActionItems() {
  const { registry } = useCurrencies()
  const query = useQuery({
    queryKey: ['admin-action-items'],
    queryFn: () => opsApi.getActionItems(),
    retry: false,
  })

  const data = query.data
  if (!data || data.total_count === 0) return null

  return (
    <SectionCard
      title='待办事项与告警'
      description={`当前共有 ${data.total_count} 项需要关注的运维或风控事项。`}
      actions={
        <Badge variant='destructive' className='gap-1'>
          <AlertTriangle className='size-3' />
          {data.total_count} 项待处理
        </Badge>
      }
    >
      <div className='grid gap-3 md:grid-cols-2 xl:grid-cols-4'>
        {data.counts.unhealthy_channels > 0 && (
          <div className='flex flex-col justify-between gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 p-3'>
            <div className='space-y-1.5'>
              <div className='flex items-center justify-between gap-2'>
                <span className='flex items-center gap-1.5 text-sm font-medium'>
                  <HeartPulse className='size-4 text-amber-600' />
                  异常渠道
                </span>
                <Badge variant='destructive'>
                  {data.counts.unhealthy_channels}
                </Badge>
              </div>
              <div className='space-y-1 text-xs text-muted-foreground'>
                {data.unhealthy_channels.slice(0, 3).map((ch) => (
                  <div
                    key={ch.channel_id}
                    className='flex items-center justify-between gap-2'
                  >
                    <span className='truncate font-medium text-foreground'>
                      {ch.channel_name}
                    </span>
                    <span className='shrink-0'>
                      {CHANNEL_ISSUE_LABELS[ch.issue] ?? ch.issue}
                    </span>
                  </div>
                ))}
              </div>
            </div>
            <Button
              variant='outline'
              size='sm'
              className='w-full justify-between'
              asChild
            >
              <Link to='/channel-health'>
                前往渠道健康看板
                <ArrowRight className='size-3.5' />
              </Link>
            </Button>
          </div>
        )}

        {data.counts.manual_review_async_tasks > 0 && (
          <div className='flex flex-col justify-between gap-2 rounded-md border border-sky-500/30 bg-sky-500/5 p-3'>
            <div className='space-y-1.5'>
              <div className='flex items-center justify-between gap-2'>
                <span className='flex items-center gap-1.5 text-sm font-medium'>
                  <ListChecks className='size-4 text-sky-600' />
                  待复核异步任务
                </span>
                <Badge variant='secondary'>
                  {data.counts.manual_review_async_tasks}
                </Badge>
              </div>
              <div className='space-y-1 text-xs text-muted-foreground'>
                {data.manual_review_async_tasks.slice(0, 3).map((task) => (
                  <div
                    key={task.id}
                    className='flex items-center justify-between gap-2'
                  >
                    <span className='truncate font-mono text-foreground'>
                      {task.model_public_id}
                    </span>
                    <span className='shrink-0'>
                      {task.organization_name ?? task.operation}
                    </span>
                  </div>
                ))}
              </div>
            </div>
            <Button
              variant='outline'
              size='sm'
              className='w-full justify-between'
              asChild
            >
              <Link to='/async-tasks'>
                前往异步任务复核
                <ArrowRight className='size-3.5' />
              </Link>
            </Button>
          </div>
        )}

        {data.counts.open_usage_monitor_findings > 0 && (
          <div className='flex flex-col justify-between gap-2 rounded-md border border-red-500/30 bg-red-500/5 p-3'>
            <div className='space-y-1.5'>
              <div className='flex items-center justify-between gap-2'>
                <span className='flex items-center gap-1.5 text-sm font-medium'>
                  <ShieldAlert className='size-4 text-red-600' />
                  异常用量告警
                </span>
                <Badge variant='destructive'>
                  {data.counts.open_usage_monitor_findings}
                </Badge>
              </div>
              <div className='space-y-1 text-xs text-muted-foreground'>
                {data.open_usage_monitor_findings.slice(0, 3).map((finding) => (
                  <div
                    key={finding.id}
                    className='flex items-center justify-between gap-2'
                  >
                    <span className='truncate font-medium text-foreground'>
                      {finding.organization_name ?? finding.organization_id}
                    </span>
                    <span className='shrink-0 font-mono'>
                      {finding.rule_code}
                    </span>
                  </div>
                ))}
              </div>
            </div>
            <Button
              variant='outline'
              size='sm'
              className='w-full justify-between'
              asChild
            >
              <Link to='/usage-monitor'>
                前往异常用量监控
                <ArrowRight className='size-3.5' />
              </Link>
            </Button>
          </div>
        )}

        {(data.counts.pending_enterprise_applications ?? 0) > 0 && (
          <div className='flex flex-col justify-between gap-2 rounded-md border border-indigo-500/30 bg-indigo-500/5 p-3'>
            <div className='space-y-1.5'>
              <div className='flex items-center justify-between gap-2'>
                <span className='flex items-center gap-1.5 text-sm font-medium'>
                  <ClipboardCheck className='size-4 text-indigo-600' />
                  待审批组织申请
                </span>
                <Badge variant='secondary'>
                  {data.counts.pending_enterprise_applications}
                </Badge>
              </div>
              <div className='space-y-1 text-xs text-muted-foreground'>
                {(data.pending_enterprise_applications ?? [])
                  .slice(0, 3)
                  .map((app) => (
                    <div
                      key={app.id}
                      className='flex items-center justify-between gap-2'
                    >
                      <span className='truncate font-medium text-foreground'>
                        {app.company_name}
                      </span>
                      <span className='shrink-0 font-mono'>
                        {app.settlement_currency}
                      </span>
                    </div>
                  ))}
              </div>
            </div>
            <Button
              variant='outline'
              size='sm'
              className='w-full justify-between'
              asChild
            >
              <Link to='/enterprise-applications'>
                前往组织申请审批
                <ArrowRight className='size-3.5' />
              </Link>
            </Button>
          </div>
        )}

        {data.counts.frozen_debt_organizations > 0 && (
          <div className='flex flex-col justify-between gap-2 rounded-md border border-red-500/30 bg-red-500/5 p-3'>
            <div className='space-y-1.5'>
              <div className='flex items-center justify-between gap-2'>
                <span className='flex items-center gap-1.5 text-sm font-medium'>
                  <Building2 className='size-4 text-red-600' />
                  欠费冻结组织
                </span>
                <Badge variant='destructive'>
                  {data.counts.frozen_debt_organizations}
                </Badge>
              </div>
              <div className='space-y-1 text-xs text-muted-foreground'>
                {data.frozen_debt_organizations.slice(0, 3).map((org) => (
                  <div
                    key={org.organization_id}
                    className='flex items-center justify-between gap-2'
                  >
                    <span className='truncate font-medium text-foreground'>
                      {org.organization_name}
                    </span>
                    <span className='shrink-0 font-mono text-destructive'>
                      -
                      {formatCurrencyAtoms(org.debt_atoms, org.currency, {
                        registry,
                      })}
                    </span>
                  </div>
                ))}
              </div>
            </div>
            <Button
              variant='outline'
              size='sm'
              className='w-full justify-between'
              asChild
            >
              <Link to='/orgs'>
                前往组织钱包处理
                <ArrowRight className='size-3.5' />
              </Link>
            </Button>
          </div>
        )}
      </div>
    </SectionCard>
  )
}
