import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { observabilityApi } from '@/api'
import { Eye, Gavel } from 'lucide-react'
import { toast } from 'sonner'
import {
  type AdminAsyncTask,
  type AsyncTaskOperation,
  type AsyncTaskRefundEligibility,
  type AsyncTaskStatus,
} from '@/api/observability'
import { type KeysetCursor } from '@/api/shared'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { uuidSchema } from '@/lib/validation'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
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
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { JsonView } from '@/components/display/json-view'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'

const TASK_STATUSES: readonly AsyncTaskStatus[] = [
  'QUEUED',
  'PROCESSING',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
]

const REFUND_ELIGIBILITIES: readonly AsyncTaskRefundEligibility[] = [
  'MANUAL_REVIEW',
  'PENDING',
  'AUTO_REFUNDED',
  'DENIED_USER_CANCELLED',
  'DENIED_POLICY_OR_CLIENT',
  'DENIED_UPSTREAM_BILLED',
  'DENIED_ABUSE_LIMIT',
  'NOT_APPLICABLE',
]

function ResolveAsyncTaskDialog({
  task,
  onClose,
}: {
  task: AdminAsyncTask
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [action, setAction] = useState<'APPROVE_REFUND' | 'DENY_REFUND'>(
    'APPROVE_REFUND'
  )
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      if (!reason.trim()) throw new Error('请填写人工复核理由')
      return observabilityApi.resolveAsyncTask(task.id, {
        action,
        reason: reason.trim(),
      })
    },
    onSuccess: ({ data }) => {
      toast.success(
        data.action === 'REFUND'
          ? '已批准异步任务退款并入账'
          : '已驳回该异步任务退款申请'
      )
      void queryClient.invalidateQueries({ queryKey: ['admin-async-tasks'] })
      void queryClient.invalidateQueries({ queryKey: ['admin-action-items'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>人工复核异步任务退款</DialogTitle>
          <DialogDescription>
            任务 {task.public_id} · 模型 {task.model_public_id} · 失败分类：
            {task.failure_category ?? '—'}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='space-y-4'
        >
          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className='grid gap-1.5'>
            <Label htmlFor='at-resolve-action'>复核决定</Label>
            <Select
              value={action}
              onValueChange={(value) =>
                setAction(value as 'APPROVE_REFUND' | 'DENY_REFUND')
              }
            >
              <SelectTrigger id='at-resolve-action'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='APPROVE_REFUND'>
                  批准退款（APPROVE_REFUND）
                </SelectItem>
                <SelectItem value='DENY_REFUND'>
                  驳回退款（DENY_REFUND）
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='at-resolve-reason'>复核说明</Label>
            <Input
              id='at-resolve-reason'
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder='例如：核实上游未产出视频且未扣费，批准全额退还'
              required
            />
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button
              type='submit'
              variant={action === 'DENY_REFUND' ? 'destructive' : 'default'}
              disabled={mutation.isPending}
            >
              {mutation.isPending
                ? '提交中…'
                : action === 'APPROVE_REFUND'
                  ? '批准退款'
                  : '驳回退款'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function AsyncTasksPage() {
  const { registry } = useCurrencies()
  const [statusFilter, setStatusFilter] = useState<'all' | AsyncTaskStatus>(
    'all'
  )
  const [eligibilityFilter, setEligibilityFilter] = useState<
    'all' | AsyncTaskRefundEligibility
  >('all')
  const [operationFilter, setOperationFilter] = useState<
    'all' | AsyncTaskOperation
  >('all')
  const [orgFilter, setOrgFilter] = useState('')
  const [cursorStack, setCursorStack] = useState<(KeysetCursor | null)[]>([
    null,
  ])
  const [inspecting, setInspecting] = useState<AdminAsyncTask | null>(null)
  const [resolving, setResolving] = useState<AdminAsyncTask | null>(null)

  const currentCursor = cursorStack[cursorStack.length - 1] ?? null
  const trimmedOrg = orgFilter.trim()
  const orgValid = !trimmedOrg || uuidSchema.safeParse(trimmedOrg).success

  const tasksQuery = useQuery({
    queryKey: [
      'admin-async-tasks',
      statusFilter,
      eligibilityFilter,
      operationFilter,
      trimmedOrg,
      currentCursor,
    ],
    enabled: orgValid,
    queryFn: () =>
      observabilityApi.listAsyncTasks({
        limit: 50,
        ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
        ...(eligibilityFilter !== 'all'
          ? { refund_eligibility: eligibilityFilter }
          : {}),
        ...(operationFilter !== 'all' ? { operation: operationFilter } : {}),
        ...(trimmedOrg ? { organization_id: trimmedOrg } : {}),
        ...(currentCursor
          ? {
              before_created_at: currentCursor.before_created_at,
              before_id: currentCursor.before_id,
            }
          : {}),
      }),
  })

  function resetPagination() {
    setCursorStack([null])
  }

  return (
    <PageLayout
      title='全局异步任务与退款复核'
      description='跟踪视频生成与批处理等异步长任务状态，高亮待人工复核（MANUAL_REVIEW）任务并执行批准退款或驳回。'
      actions={
        <Button
          type='button'
          size='sm'
          variant={
            eligibilityFilter === 'MANUAL_REVIEW' ? 'default' : 'outline'
          }
          onClick={() => {
            setEligibilityFilter((prev) =>
              prev === 'MANUAL_REVIEW' ? 'all' : 'MANUAL_REVIEW'
            )
            resetPagination()
          }}
        >
          仅看待人工复核
        </Button>
      }
    >
      <div className='flex flex-wrap items-center gap-2'>
        <Select
          value={statusFilter}
          onValueChange={(value) => {
            setStatusFilter(value as 'all' | AsyncTaskStatus)
            resetPagination()
          }}
        >
          <SelectTrigger className='w-36'>
            <SelectValue placeholder='任务状态' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部状态</SelectItem>
            {TASK_STATUSES.map((status) => (
              <SelectItem key={status} value={status}>
                {status}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={eligibilityFilter}
          onValueChange={(value) => {
            setEligibilityFilter(value as 'all' | AsyncTaskRefundEligibility)
            resetPagination()
          }}
        >
          <SelectTrigger className='w-48'>
            <SelectValue placeholder='退款资格' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部退款资格</SelectItem>
            {REFUND_ELIGIBILITIES.map((elig) => (
              <SelectItem key={elig} value={elig}>
                {elig}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={operationFilter}
          onValueChange={(value) => {
            setOperationFilter(value as 'all' | AsyncTaskOperation)
            resetPagination()
          }}
        >
          <SelectTrigger className='w-32'>
            <SelectValue placeholder='操作' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部操作</SelectItem>
            <SelectItem value='videos'>videos</SelectItem>
            <SelectItem value='batches'>batches</SelectItem>
          </SelectContent>
        </Select>

        <Input
          value={orgFilter}
          onChange={(event) => {
            setOrgFilter(event.target.value)
            resetPagination()
          }}
          placeholder='按组织 UUID 筛选…'
          className='w-52 font-mono text-xs'
        />
        {!orgValid && (
          <span className='text-xs text-destructive'>
            请输入完整有效的组织 UUID
          </span>
        )}
      </div>

      {!orgValid ? (
        <div className='rounded-lg border border-dashed p-8 text-center text-sm text-destructive'>
          请修正无效的组织 UUID 筛选条件后再查询异步任务。
        </div>
      ) : (
        <QueryContent query={tasksQuery}>
          {({ items, next_cursor }) => (
            <div className='space-y-3'>
              {items.length === 0 ? (
                <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
                  暂无匹配的异步任务记录。
                </div>
              ) : (
                <div className='overflow-x-auto rounded-md border'>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>创建时间 / 任务 ID</TableHead>
                        <TableHead>组织 / 模型</TableHead>
                        <TableHead>任务状态</TableHead>
                        <TableHead>失败分类 / 退款资格</TableHead>
                        <TableHead className='text-right'>关联费用</TableHead>
                        <TableHead className='text-right'>操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {items.map((task) => {
                        const needsReview =
                          task.refund_eligibility === 'MANUAL_REVIEW'
                        return (
                          <TableRow
                            key={task.id}
                            className={
                              needsReview ? 'bg-amber-500/5' : undefined
                            }
                          >
                            <TableCell className='space-y-0.5'>
                              <div className='text-xs whitespace-nowrap text-muted-foreground'>
                                {formatDateTime(task.created_at)}
                              </div>
                              <CopyableText value={task.public_id} />
                            </TableCell>
                            <TableCell className='text-xs'>
                              <div className='font-medium'>
                                {task.organization_name ?? task.organization_id}
                              </div>
                              <div className='font-mono text-muted-foreground'>
                                {task.model_public_id} · {task.operation}
                              </div>
                            </TableCell>
                            <TableCell>
                              <StatusBadge
                                domain='asyncTaskStatus'
                                value={task.status}
                              />
                            </TableCell>
                            <TableCell className='space-y-1'>
                              <div>
                                <StatusBadge
                                  domain='refundEligibility'
                                  value={task.refund_eligibility}
                                />
                              </div>
                              {task.failure_category && (
                                <Badge
                                  variant='outline'
                                  className='font-mono text-[11px]'
                                >
                                  {task.failure_category}
                                </Badge>
                              )}
                            </TableCell>
                            <TableCell className='text-right text-sm'>
                              {task.charge_cost_atoms &&
                              task.charge_currency ? (
                                <div>
                                  <Amount
                                    atoms={task.charge_cost_atoms}
                                    currency={task.charge_currency}
                                    registry={registry}
                                  />
                                  {task.charge_refunded_atoms &&
                                    BigInt(task.charge_refunded_atoms) > 0n && (
                                      <div className='text-xs text-muted-foreground'>
                                        已退{' '}
                                        <Amount
                                          atoms={task.charge_refunded_atoms}
                                          currency={task.charge_currency}
                                          registry={registry}
                                        />
                                      </div>
                                    )}
                                </div>
                              ) : (
                                <span className='text-xs text-muted-foreground'>
                                  —
                                </span>
                              )}
                            </TableCell>
                            <TableCell className='text-right'>
                              <div className='inline-flex items-center gap-1'>
                                {needsReview && (
                                  <Button
                                    type='button'
                                    size='sm'
                                    onClick={() => setResolving(task)}
                                  >
                                    <Gavel className='size-3.5' /> 复核处理
                                  </Button>
                                )}
                                <Button
                                  type='button'
                                  size='sm'
                                  variant='outline'
                                  onClick={() => setInspecting(task)}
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

              <div className='flex items-center justify-between'>
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  disabled={cursorStack.length <= 1}
                  onClick={() =>
                    setCursorStack((prev) =>
                      prev.length > 1 ? prev.slice(0, -1) : prev
                    )
                  }
                >
                  上一页
                </Button>
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  disabled={!next_cursor}
                  onClick={() => {
                    if (next_cursor) {
                      setCursorStack((prev) => [...prev, next_cursor])
                    }
                  }}
                >
                  下一页
                </Button>
              </div>
            </div>
          )}
        </QueryContent>
      )}

      <DetailSheet
        open={Boolean(inspecting)}
        onClose={() => setInspecting(null)}
        title='异步任务详情'
        description={inspecting?.public_id ?? ''}
      >
        {inspecting && (
          <div className='space-y-4'>
            <DetailList
              items={[
                {
                  label: '任务 ID',
                  value: <CopyableText value={inspecting.public_id} />,
                },
                {
                  label: 'Request ID',
                  value: <CopyableText value={inspecting.request_id} />,
                },
                {
                  label: 'Charge ID',
                  value: <CopyableText value={inspecting.charge_id} />,
                },
                {
                  label: '上游任务 ID',
                  value: <CopyableText value={inspecting.upstream_task_id} />,
                },
                {
                  label: '状态',
                  value: (
                    <StatusBadge
                      domain='asyncTaskStatus'
                      value={inspecting.status}
                    />
                  ),
                },
                {
                  label: '退款资格',
                  value: (
                    <StatusBadge
                      domain='refundEligibility'
                      value={inspecting.refund_eligibility}
                    />
                  ),
                },
                {
                  label: '上游已计费 / 用户取消',
                  value: `${inspecting.upstream_billed ? '是' : '否'} / ${inspecting.user_cancelled ? '是' : '否'}`,
                },
                {
                  label: '创建时间',
                  value: formatDateTime(inspecting.created_at, true),
                },
                {
                  label: '完成时间',
                  value: formatDateTime(inspecting.completed_at, true),
                },
              ]}
            />
            {inspecting.result_json && (
              <div className='space-y-1.5'>
                <h3 className='text-sm font-medium'>结果载荷（result_json）</h3>
                <JsonView value={inspecting.result_json} />
              </div>
            )}
          </div>
        )}
      </DetailSheet>

      {resolving && (
        <ResolveAsyncTaskDialog
          key={resolving.id}
          task={resolving}
          onClose={() => setResolving(null)}
        />
      )}
    </PageLayout>
  )
}
