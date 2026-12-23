import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { opsApi } from '@/api'
import { AlertCircle, Eye, RefreshCw, RotateCcw, Settings } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminMailJobRecord } from '@/api/ops'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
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
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { JsonView } from '@/components/display/json-view'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import {
  filterMailJobs,
  formatMailJobError,
  MAIL_JOB_CATEGORY_LABELS,
  MAIL_JOB_CATEGORY_ORDER,
  MAIL_JOB_STATUS_LABELS,
  resolveMailJobCategory,
  resolveMailJobTemplateQuery,
  type MailJobCategoryFilter,
  type MailJobStatusFilter,
} from './mail-job-helpers'

function statusBadgeVariant(
  status: AdminMailJobRecord['status']
): 'secondary' | 'destructive' | 'outline' {
  if (status === 'SENT') return 'secondary'
  if (status === 'FAILED') return 'destructive'
  return 'outline'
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
    onSuccess: () => {
      toast.success('邮件任务已重新加入待投递队列')
      void queryClient.invalidateQueries({ queryKey: ['admin-mail-jobs'] })
    },
    onError: (err) => toast.error(describeError(err).message),
    onSettled: () => {
      setRetryingJobId(null)
    },
  })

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
            <RefreshCw className='size-4' /> 刷新
          </Button>
          <Button asChild size='sm' variant='outline'>
            <Link to='/settings/mail'>
              <Settings className='size-4' /> SMTP 邮件配置
            </Link>
          </Button>
        </div>
      }
    >
      <div className='flex flex-wrap items-center gap-2'>
        <Select
          value={statusFilter}
          onValueChange={(value) =>
            setStatusFilter(value as MailJobStatusFilter)
          }
        >
          <SelectTrigger aria-label='筛选投递状态' className='w-36'>
            <SelectValue placeholder='投递状态' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='ALL'>全部状态</SelectItem>
            <SelectItem value='PENDING'>待投递</SelectItem>
            <SelectItem value='SENT'>已发送</SelectItem>
            <SelectItem value='FAILED'>投递失败</SelectItem>
          </SelectContent>
        </Select>

        <Select
          value={categoryFilter}
          onValueChange={(value) =>
            setCategoryFilter(value as MailJobCategoryFilter)
          }
        >
          <SelectTrigger aria-label='筛选业务类型' className='w-44'>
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

        <Input
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          placeholder='按收件人邮箱、主题或错误信息筛选…'
          className='w-72 text-sm'
        />
      </div>

      <QueryContent query={jobsQuery}>
        {({ items }) => {
          const visibleItems = filterMailJobs(items, categoryFilter, keyword)
          const hasUnconfiguredSmtpError = visibleItems.some(
            (job) => job.last_error === 'smtp_not_configured'
          )

          return (
            <div className='space-y-3'>
              {hasUnconfiguredSmtpError && (
                <Alert>
                  <AlertCircle className='size-4' />
                  <AlertDescription className='flex flex-wrap items-center justify-between gap-2'>
                    <span>
                      存在因未启用或未配置 SMTP 导致的投递失败记录。请先完成
                      SMTP 配置后再点击重试。
                    </span>
                    <Button asChild size='sm' variant='outline'>
                      <Link to='/settings/mail'>前往配置 SMTP</Link>
                    </Button>
                  </AlertDescription>
                </Alert>
              )}

              {visibleItems.length === 0 ? (
                <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
                  暂无匹配的邮件投递记录。
                </div>
              ) : (
                <div className='overflow-x-auto rounded-md border'>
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
                        const formattedError = formatMailJobError(
                          job.last_error
                        )
                        return (
                          <TableRow key={job.id}>
                            <TableCell className='text-xs'>
                              <Badge variant='outline'>
                                {MAIL_JOB_CATEGORY_LABELS[category]}
                              </Badge>
                              <div className='mt-1 font-mono'>
                                {job.recipient_email}
                              </div>
                            </TableCell>
                            <TableCell className='max-w-xs truncate text-xs'>
                              {job.subject}
                            </TableCell>
                            <TableCell className='text-xs'>
                              <Badge variant={statusBadgeVariant(job.status)}>
                                {MAIL_JOB_STATUS_LABELS[job.status]}
                              </Badge>
                              <div className='mt-0.5 text-muted-foreground'>
                                尝试 {job.attempts} 次
                              </div>
                            </TableCell>
                            <TableCell className='max-w-xs text-xs text-muted-foreground'>
                              {formattedError && (
                                <div
                                  className='truncate font-mono text-destructive'
                                  title={formattedError}
                                >
                                  {formattedError}
                                </div>
                              )}
                              <div>
                                {formatDateTime(
                                  job.sent_at ?? job.created_at,
                                  true
                                )}
                              </div>
                            </TableCell>
                            <TableCell className='text-right'>
                              <div className='inline-flex items-center gap-1'>
                                {job.status === 'FAILED' && (
                                  <Button
                                    type='button'
                                    size='sm'
                                    variant='outline'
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
                </div>
              )}
            </div>
          )
        }}
      </QueryContent>

      <DetailSheet
        open={Boolean(inspecting)}
        onClose={() => setInspecting(null)}
        title='邮件投递详情'
        description={inspecting?.recipient_email ?? ''}
      >
        {inspecting && (
          <div className='space-y-4'>
            <DetailList
              items={[
                {
                  label: '任务 ID',
                  value: <CopyableText value={inspecting.id} />,
                },
                {
                  label: '业务类型',
                  value: (
                    <Badge variant='outline'>
                      {
                        MAIL_JOB_CATEGORY_LABELS[
                          resolveMailJobCategory(inspecting)
                        ]
                      }
                    </Badge>
                  ),
                },
                {
                  label: '底层模板',
                  value: (
                    <span className='font-mono text-xs'>
                      {inspecting.template}
                    </span>
                  ),
                },
                {
                  label: '收件人',
                  value: <CopyableText value={inspecting.recipient_email} />,
                },
                {
                  label: '主题',
                  value: inspecting.subject,
                },
                {
                  label: '投递状态',
                  value: (
                    <Badge variant={statusBadgeVariant(inspecting.status)}>
                      {MAIL_JOB_STATUS_LABELS[inspecting.status]}
                    </Badge>
                  ),
                },
                {
                  label: '尝试次数',
                  value: `${inspecting.attempts} 次`,
                },
                {
                  label: '最后错误',
                  value: formatMailJobError(inspecting.last_error) ?? '—',
                },
                {
                  label: '创建时间',
                  value: formatDateTime(inspecting.created_at, true),
                },
                {
                  label: '下次重试时间',
                  value: formatDateTime(inspecting.next_attempt_at, true),
                },
                {
                  label: '发送成功时间',
                  value: inspecting.sent_at
                    ? formatDateTime(inspecting.sent_at, true)
                    : '—',
                },
              ]}
            />
            <div className='space-y-1.5'>
              <h3 className='text-sm font-medium'>
                脱敏载荷（敏感 Token 已脱敏）
              </h3>
              <JsonView value={inspecting.payload} />
            </div>
          </div>
        )}
      </DetailSheet>
    </PageLayout>
  )
}
