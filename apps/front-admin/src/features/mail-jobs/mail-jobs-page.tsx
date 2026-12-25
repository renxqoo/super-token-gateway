import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { opsApi } from '@/api'
import { StatCard } from '@gateway/console-ui/display/stat-card'
import { cn } from '@gateway/console-ui/lib/utils'
import {
  FilterToolbar,
  type QuickViewItem,
} from '@gateway/console-ui/page/filter-toolbar'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { RefreshCw, Search, Settings, X } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminMailJobRecord } from '@/api/ops'
import { describeError } from '@/lib/api-error'
import { PageLayout } from '@/components/page/page-layout'
import { MailJobDetailSheet } from './mail-job-detail-sheet'
import {
  filterMailJobs,
  MAIL_JOB_CATEGORY_LABELS,
  MAIL_JOB_CATEGORY_ORDER,
  resolveMailJobTemplateQuery,
  type MailJobCategoryFilter,
  type MailJobStatusFilter,
} from './mail-job-helpers'
import { MailJobsTable } from './mail-jobs-table'

export function MailJobsPage() {
  const queryClient = useQueryClient()
  const [statusFilter, setStatusFilter] = useState<MailJobStatusFilter>('ALL')
  const [categoryFilter, setCategoryFilter] =
    useState<MailJobCategoryFilter>('ALL')
  const [keyword, setKeyword] = useState('')
  const [inspecting, setInspecting] = useState<AdminMailJobRecord | null>(null)
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null)

  const templateQuery = resolveMailJobTemplateQuery(categoryFilter)

  const jobsQuery = useQuery({
    queryKey: ['admin-mail-jobs', statusFilter, templateQuery ?? 'ALL'],
    queryFn: () =>
      opsApi.listMailJobs({
        limit: templateQuery ? 200 : 100,
        ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}),
        ...(templateQuery ? { template: templateQuery } : {}),
      }),
  })

  const retryMutation = useMutation({
    mutationFn: (jobId: string) => opsApi.retryMailJob(jobId),
    onMutate: (jobId) => {
      setRetryingJobId(jobId)
    },
    onSuccess: ({ data }) => {
      toast.success('邮件任务已重新加入待投递队列')
      if (inspecting?.id === data.mail_job.id) {
        setInspecting(data.mail_job)
      }
      void queryClient.invalidateQueries({ queryKey: ['admin-mail-jobs'] })
    },
    onError: (err) => toast.error(describeError(err).message),
    onSettled: () => {
      setRetryingJobId(null)
    },
  })

  const stats = useMemo(() => {
    const items = jobsQuery.data?.items ?? []
    let sent = 0
    let pending = 0
    let failed = 0
    for (const job of items) {
      if (job.status === 'SENT') sent += 1
      else if (job.status === 'PENDING') pending += 1
      else if (job.status === 'FAILED') failed += 1
    }
    const total = items.length
    const rate = total > 0 ? Math.round((sent / total) * 100) : 0
    return { total, sent, pending, failed, rate }
  }, [jobsQuery.data?.items])

  const hasFilters = Boolean(
    statusFilter !== 'ALL' || categoryFilter !== 'ALL' || keyword.trim()
  )

  const quickViews: QuickViewItem[] = [
    {
      key: 'ALL',
      label: '全部记录',
      count: stats.total > 0 ? stats.total : undefined,
      tone: 'brand',
      active: statusFilter === 'ALL',
      onClick: () => setStatusFilter('ALL'),
    },
    {
      key: 'FAILED',
      label: '发送失败',
      count: stats.failed > 0 ? stats.failed : undefined,
      tone: 'danger',
      active: statusFilter === 'FAILED',
      onClick: () => setStatusFilter('FAILED'),
    },
    {
      key: 'PENDING',
      label: '排队中',
      count: stats.pending > 0 ? stats.pending : undefined,
      tone: 'warning',
      active: statusFilter === 'PENDING',
      onClick: () => setStatusFilter('PENDING'),
    },
    {
      key: 'SENT',
      label: '已发送',
      count: stats.sent > 0 ? stats.sent : undefined,
      tone: 'success',
      active: statusFilter === 'SENT',
      onClick: () => setStatusFilter('SENT'),
    },
  ]

  return (
    <PageLayout
      title='邮件投递日志'
      description='追踪账号激活、密码重置、组织团队邀请、邮箱验证与余额告警的异步邮件投递记录，支持排查失败原因并一键重试。'
      actions={
        <div className='flex items-center gap-2'>
          <Button
            type='button'
            size='sm'
            variant='outline'
            onClick={() => void jobsQuery.refetch()}
            disabled={jobsQuery.isFetching}
          >
            <RefreshCw
              className={cn('size-3.5', jobsQuery.isFetching && 'animate-spin')}
            />{' '}
            刷新
          </Button>
          <Button asChild size='sm' variant='outline'>
            <Link to='/settings/mail'>
              <Settings className='size-3.5' /> SMTP 邮件配置
            </Link>
          </Button>
        </div>
      }
    >
      <div className='grid grid-cols-2 gap-4 lg:grid-cols-4'>
        <StatCard
          label='当前视图任务'
          value={stats.total.toLocaleString()}
          badge='异步队列'
          badgeTone='brand'
          hint='覆盖 5 类业务触达邮件'
        />
        <StatCard
          label='投递成功'
          value={stats.sent.toLocaleString()}
          badge={`${stats.rate}%`}
          badgeTone={
            stats.total === 0
              ? 'neutral'
              : stats.rate >= 95
                ? 'success'
                : stats.rate >= 50
                  ? 'warning'
                  : 'danger'
          }
          hint='已完成 SMTP 外发'
        />
        <StatCard
          label='排队中队列'
          value={stats.pending.toLocaleString()}
          badge='排队中'
          badgeTone={stats.pending > 0 ? 'warning' : 'neutral'}
          hint='等待 Worker 消费投递'
        />
        <StatCard
          label='发送失败'
          value={stats.failed.toLocaleString()}
          badge={stats.failed > 0 ? '需排查' : '正常'}
          badgeTone={stats.failed > 0 ? 'danger' : 'success'}
          hint='支持修复后单笔一键重试'
        />
      </div>

      <FilterToolbar
        quickViews={quickViews}
        rightSlot={
          hasFilters ? (
            <Button
              type='button'
              size='sm'
              variant='ghost'
              onClick={() => {
                setStatusFilter('ALL')
                setCategoryFilter('ALL')
                setKeyword('')
              }}
            >
              <X className='size-3.5' /> 清空筛选
            </Button>
          ) : undefined
        }
      >
        <Select
          value={categoryFilter}
          onValueChange={(value) =>
            setCategoryFilter(value as MailJobCategoryFilter)
          }
        >
          <SelectTrigger
            aria-label='筛选业务类型'
            className='h-9 w-44 bg-[var(--bg-surface)] text-[12.5px]'
          >
            <SelectValue placeholder='业务类型' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='ALL'>全部业务类型</SelectItem>
            {MAIL_JOB_CATEGORY_ORDER.map((category) => (
              <SelectItem key={category} value={category}>
                {MAIL_JOB_CATEGORY_LABELS[category]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className='relative w-80 max-w-full'>
          <Search
            aria-hidden='true'
            className='pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--text-muted)]'
          />
          <Input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder='按收件人邮箱、主题或错误信息筛选…'
            aria-label='按收件人邮箱、主题或错误信息筛选'
            className='h-9 bg-[var(--bg-surface)] pl-8 text-[12.5px]'
          />
        </div>
      </FilterToolbar>

      <QueryContent query={jobsQuery}>
        {({ items }) => (
          <MailJobsTable
            items={filterMailJobs(items, categoryFilter, keyword)}
            inspectingId={inspecting?.id ?? null}
            isRetrying={retryMutation.isPending}
            retryingJobId={retryingJobId}
            onInspect={setInspecting}
            onRetry={(jobId) => retryMutation.mutate(jobId)}
          />
        )}
      </QueryContent>

      <MailJobDetailSheet
        job={inspecting}
        isRetrying={retryMutation.isPending}
        retryingJobId={retryingJobId}
        onClose={() => setInspecting(null)}
        onRetry={(jobId) => retryMutation.mutate(jobId)}
      />
    </PageLayout>
  )
}
