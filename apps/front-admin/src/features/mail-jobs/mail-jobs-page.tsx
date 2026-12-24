import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { opsApi } from '@/api'
import {
  AlertTriangle,
  Eye,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { type AdminMailJobRecord } from '@/api/ops'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailSheet } from '@/components/display/detail-sheet'
import { JsonView } from '@/components/display/json-view'
import { StatCard } from '@/components/display/stat-card'
import { DataTableCard } from '@/components/page/data-table-card'
import {
  FilterToolbar,
  type QuickViewItem,
} from '@/components/page/filter-toolbar'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import {
  filterMailJobs,
  formatMailJobError,
  MAIL_JOB_CATEGORY_LABELS,
  MAIL_JOB_CATEGORY_ORDER,
  MAIL_JOB_CATEGORY_SUBTITLES,
  MAIL_JOB_STATUS_LABELS,
  resolveMailJobCategory,
  resolveMailJobTemplateQuery,
  type MailJobBusinessCategory,
  type MailJobCategoryFilter,
  type MailJobStatusFilter,
} from './mail-job-helpers'

function MailJobStatusPill({
  status,
}: {
  status: AdminMailJobRecord['status']
}) {
  const styleClass =
    status === 'SENT'
      ? 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]'
      : status === 'FAILED'
        ? 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
        : 'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning)]'
  const dotClass =
    status === 'SENT'
      ? 'bg-[var(--status-success)]'
      : status === 'FAILED'
        ? 'bg-[var(--status-danger)]'
        : 'bg-[var(--status-warning)]'

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11.5px] font-semibold whitespace-nowrap',
        styleClass
      )}
    >
      <span
        aria-hidden='true'
        className={cn('size-1.5 shrink-0 rounded-full', dotClass)}
      />
      {MAIL_JOB_STATUS_LABELS[status]}
    </span>
  )
}

function categoryChipClass(category: MailJobBusinessCategory): string {
  switch (category) {
    case 'ACCOUNT_ACTIVATION':
      return 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand-on-soft)]'
    case 'PASSWORD_RESET':
      return 'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning)]'
    case 'ORG_INVITE':
      return 'border-[var(--status-info-border)] bg-[var(--status-info-bg)] text-[var(--status-info)]'
    case 'EMAIL_VERIFY':
      return 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]'
    case 'ALERT':
      return 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
  }
}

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
        {({ items }) => {
          const visibleItems = filterMailJobs(items, categoryFilter, keyword)
          const hasUnconfiguredSmtpError = visibleItems.some(
            (job) => job.last_error === 'smtp_not_configured'
          )

          return (
            <div className='space-y-4'>
              {hasUnconfiguredSmtpError && (
                <div className='flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-4 py-3 text-[13px] text-[var(--status-warning)]'>
                  <div className='flex items-center gap-2.5'>
                    <AlertTriangle
                      aria-hidden='true'
                      className='size-4 shrink-0'
                    />
                    <span className='font-medium'>
                      存在因未启用或未配置 SMTP 导致的投递失败记录。请先完成
                      SMTP 配置后再点击重试。
                    </span>
                  </div>
                  <Button
                    asChild
                    size='sm'
                    variant='outline'
                    className='border-[var(--status-warning-border)] bg-[var(--bg-surface)] text-[var(--text-primary)]'
                  >
                    <Link to='/settings/mail'>前往配置 SMTP</Link>
                  </Button>
                </div>
              )}

              <DataTableCard
                isEmpty={visibleItems.length === 0}
                emptyTitle='暂无匹配的邮件投递记录。'
                emptyDescription='可清空关键词或切换投递状态与业务类型查看全部记录。'
                countLabel={`共 ${visibleItems.length} 条邮件投递记录`}
              >
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>业务类型 / 收件人</TableHead>
                      <TableHead>邮件主题</TableHead>
                      <TableHead>状态 / 重试</TableHead>
                      <TableHead>错误 / 时间</TableHead>
                      <TableHead className='text-right'>操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleItems.map((job) => {
                      const category = resolveMailJobCategory(job)
                      const formattedError = formatMailJobError(job.last_error)
                      const isSelected = inspecting?.id === job.id
                      const isFailed = job.status === 'FAILED'
                      return (
                        <TableRow
                          key={job.id}
                          data-state={isSelected ? 'selected' : undefined}
                          className={cn(
                            isFailed &&
                              !isSelected &&
                              'shadow-[inset_3px_0_0_var(--status-danger)]'
                          )}
                        >
                          <TableCell>
                            <div className='space-y-1'>
                              <span
                                className={cn(
                                  'inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap',
                                  categoryChipClass(category)
                                )}
                              >
                                {MAIL_JOB_CATEGORY_LABELS[category]}
                              </span>
                              <div className='font-mono-tabular text-[12.5px] font-medium text-[var(--text-primary)]'>
                                {job.recipient_email}
                              </div>
                            </div>
                          </TableCell>
                          <TableCell className='max-w-xs'>
                            <div
                              title={job.subject}
                              className='truncate text-[13px] font-medium text-[var(--text-primary)]'
                            >
                              {job.subject}
                            </div>
                            <div className='mt-0.5 text-[11.5px] text-[var(--text-muted)]'>
                              {MAIL_JOB_CATEGORY_SUBTITLES[category]}
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className='space-y-1'>
                              <MailJobStatusPill status={job.status} />
                              <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                                尝试 {job.attempts} 次
                              </div>
                            </div>
                          </TableCell>
                          <TableCell className='max-w-xs'>
                            <div className='space-y-0.5'>
                              {formattedError && (
                                <div
                                  className='font-mono-tabular truncate text-[12px] font-medium text-[var(--status-danger)]'
                                  title={formattedError}
                                >
                                  {formattedError}
                                </div>
                              )}
                              <div className='font-mono-tabular text-[11.5px] whitespace-nowrap text-[var(--text-muted)]'>
                                {formatDateTime(job.sent_at ?? job.created_at)}
                              </div>
                            </div>
                          </TableCell>
                          <TableCell className='w-px text-right whitespace-nowrap'>
                            <div className='inline-flex items-center justify-end gap-1.5'>
                              {isFailed && (
                                <Button
                                  type='button'
                                  size='sm'
                                  variant='outline'
                                  className='border-[var(--brand-border)] text-[var(--brand-text)] hover:bg-[var(--brand-soft)]'
                                  disabled={
                                    retryMutation.isPending &&
                                    retryingJobId === job.id
                                  }
                                  onClick={() => retryMutation.mutate(job.id)}
                                >
                                  <RotateCcw className='size-3.5' /> 重试
                                </Button>
                              )}
                              <Button
                                type='button'
                                size='sm'
                                variant='outline'
                                onClick={() => setInspecting(job)}
                              >
                                <Eye className='size-3.5' /> 详情
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </DataTableCard>
            </div>
          )
        }}
      </QueryContent>

      <DetailSheet
        open={Boolean(inspecting)}
        onClose={() => setInspecting(null)}
        size='md'
        title='邮件投递详情'
        copyableId={inspecting?.id}
        badge={
          inspecting ? (
            <MailJobStatusPill status={inspecting.status} />
          ) : undefined
        }
        description={inspecting?.recipient_email ?? ''}
        footer={
          inspecting?.status === 'FAILED' ? (
            <Button
              type='button'
              disabled={
                retryMutation.isPending && retryingJobId === inspecting.id
              }
              onClick={() => retryMutation.mutate(inspecting.id)}
            >
              <RotateCcw className='size-3.5' /> 重新加入待投递队列
            </Button>
          ) : undefined
        }
      >
        {inspecting && (
          <div className='space-y-5'>
            <section className='token-well divide-y divide-[var(--border-subtle)] overflow-hidden text-[12.5px]'>
              <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
                <span className='shrink-0 text-[var(--text-muted)]'>
                  任务 ID
                </span>
                <CopyableText
                  value={inspecting.id}
                  className='max-w-none font-medium text-[var(--text-primary)]'
                />
              </div>
              <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
                <span className='shrink-0 text-[var(--text-muted)]'>
                  业务类型 / 用途
                </span>
                <div className='flex items-center gap-2'>
                  <span
                    className={cn(
                      'inline-flex items-center rounded-md border px-2 py-0.5 text-[11.5px] font-semibold',
                      categoryChipClass(resolveMailJobCategory(inspecting))
                    )}
                  >
                    {
                      MAIL_JOB_CATEGORY_LABELS[
                        resolveMailJobCategory(inspecting)
                      ]
                    }
                  </span>
                  <span className='text-[12px] text-[var(--text-secondary)]'>
                    {
                      MAIL_JOB_CATEGORY_SUBTITLES[
                        resolveMailJobCategory(inspecting)
                      ]
                    }
                  </span>
                </div>
              </div>
              <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
                <span className='shrink-0 text-[var(--text-muted)]'>
                  收件人
                </span>
                <CopyableText
                  value={inspecting.recipient_email}
                  className='max-w-none font-medium text-[var(--text-primary)]'
                />
              </div>
              <div className='flex items-start justify-between gap-4 px-4 py-2.5'>
                <span className='shrink-0 text-[var(--text-muted)]'>主题</span>
                <span className='text-right font-medium text-[var(--text-primary)]'>
                  {inspecting.subject}
                </span>
              </div>
              <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
                <span className='shrink-0 text-[var(--text-muted)]'>
                  投递状态 / 重试
                </span>
                <div className='flex items-center gap-2'>
                  <MailJobStatusPill status={inspecting.status} />
                  <span className='font-mono-tabular text-[12px] text-[var(--text-secondary)]'>
                    尝试 {inspecting.attempts} 次
                  </span>
                </div>
              </div>
              {inspecting.last_error && (
                <div className='flex items-start justify-between gap-4 px-4 py-2.5'>
                  <span className='shrink-0 text-[var(--text-muted)]'>
                    最后错误
                  </span>
                  <span className='font-mono-tabular text-right text-[12px] font-medium text-[var(--status-danger)]'>
                    {formatMailJobError(inspecting.last_error)}
                  </span>
                </div>
              )}
              <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
                <span className='shrink-0 text-[var(--text-muted)]'>
                  创建时间
                </span>
                <span className='font-mono-tabular text-[12px] font-medium text-[var(--text-primary)]'>
                  {formatDateTime(inspecting.created_at, true)}
                </span>
              </div>
              <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
                <span className='shrink-0 text-[var(--text-muted)]'>
                  下次重试时间
                </span>
                <span className='font-mono-tabular text-[12px] font-medium text-[var(--text-primary)]'>
                  {formatDateTime(inspecting.next_attempt_at, true)}
                </span>
              </div>
              {inspecting.sent_at && (
                <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
                  <span className='shrink-0 text-[var(--text-muted)]'>
                    发送成功时间
                  </span>
                  <span className='font-mono-tabular text-[12px] font-medium text-[var(--text-primary)]'>
                    {formatDateTime(inspecting.sent_at, true)}
                  </span>
                </div>
              )}
            </section>
            <section className='space-y-2'>
              <h3 className='text-[13px] font-semibold text-[var(--text-primary)]'>
                脱敏载荷（敏感 Token 已脱敏）
              </h3>
              <JsonView title='mail_payload' value={inspecting.payload} />
            </section>
          </div>
        )}
      </DetailSheet>
    </PageLayout>
  )
}
