import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'

export function MailJobsPanel() {
  const queryClient = useQueryClient()
  const [statusFilter, setStatusFilter] = useState<
    'ALL' | 'PENDING' | 'SENT' | 'FAILED'
  >('ALL')

  const jobsQuery = useQuery({
    queryKey: ['admin-mail-jobs', statusFilter],
    queryFn: () =>
      opsApi.listMailJobs({
        limit: 50,
        ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}),
      }),
  })

  const retryMutation = useMutation({
    mutationFn: (jobId: string) => opsApi.retryMailJob(jobId),
    onSuccess: () => {
      toast.success('邮件任务已重新加入待投递队列')
      void queryClient.invalidateQueries({ queryKey: ['admin-mail-jobs'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  return (
    <SectionCard
      title='邮件投递队列（mail_jobs）'
      description='查看组织邀请（ORG_INVITE）与告警通知（ALERT）的邮件投递状态，支持一键重试失败任务。'
      actions={
        <Select
          value={statusFilter}
          onValueChange={(v) =>
            setStatusFilter(v as 'ALL' | 'PENDING' | 'SENT' | 'FAILED')
          }
        >
          <SelectTrigger className='w-36'>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='ALL'>全部状态</SelectItem>
            <SelectItem value='PENDING'>待投递</SelectItem>
            <SelectItem value='SENT'>已发送</SelectItem>
            <SelectItem value='FAILED'>投递失败</SelectItem>
          </SelectContent>
        </Select>
      }
    >
      <QueryContent query={jobsQuery}>
        {({ items }) =>
          items.length === 0 ? (
            <div className='rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground'>
              暂无邮件队列记录。
            </div>
          ) : (
            <div className='overflow-x-auto rounded-md border'>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>模板 / 收件人</TableHead>
                    <TableHead>主题</TableHead>
                    <TableHead>状态 / 重试</TableHead>
                    <TableHead>错误 / 时间</TableHead>
                    <TableHead className='text-right'>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((job) => (
                    <TableRow key={job.id}>
                      <TableCell className='text-xs'>
                        <Badge
                          variant='outline'
                          className='font-mono text-[10px]'
                        >
                          {job.template}
                        </Badge>
                        <div className='mt-1 font-mono'>
                          {job.recipient_email}
                        </div>
                      </TableCell>
                      <TableCell className='max-w-xs truncate text-xs'>
                        {job.subject}
                      </TableCell>
                      <TableCell className='text-xs'>
                        <Badge
                          variant={
                            job.status === 'SENT'
                              ? 'secondary'
                              : job.status === 'FAILED'
                                ? 'destructive'
                                : 'outline'
                          }
                        >
                          {job.status}
                        </Badge>
                        <div className='mt-0.5 text-muted-foreground'>
                          尝试 {job.attempts} 次
                        </div>
                      </TableCell>
                      <TableCell className='max-w-xs text-xs text-muted-foreground'>
                        {job.last_error && (
                          <div className='truncate font-mono text-destructive'>
                            {job.last_error}
                          </div>
                        )}
                        <div>
                          {formatDateTime(job.sent_at ?? job.created_at, true)}
                        </div>
                      </TableCell>
                      <TableCell className='text-right'>
                        {job.status === 'FAILED' && (
                          <Button
                            type='button'
                            size='sm'
                            variant='outline'
                            disabled={retryMutation.isPending}
                            onClick={() => retryMutation.mutate(job.id)}
                          >
                            <RotateCcw className='size-3.5' /> 重试
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )
        }
      </QueryContent>
    </SectionCard>
  )
}
