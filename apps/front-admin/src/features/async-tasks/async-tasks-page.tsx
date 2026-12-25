import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { observabilityApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { DetailList } from '@gateway/console-ui/display/detail-list'
import { DetailSheet } from '@gateway/console-ui/display/detail-sheet'
import { JsonView } from '@gateway/console-ui/display/json-view'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { cn } from '@gateway/console-ui/lib/utils'
import { uuidSchema } from '@gateway/console-ui/lib/validation'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { FilterToolbar } from '@gateway/console-ui/page/filter-toolbar'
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@gateway/console-ui/ui/tabs'
import { Eye, Gavel, Search } from 'lucide-react'
import {
  type AdminAsyncTask,
  type AsyncTaskOperation,
  type AsyncTaskRefundEligibility,
  type AsyncTaskStatus,
} from '@/api/observability'
import { type KeysetCursor } from '@/api/shared'
import { useCurrencies } from '@/hooks/use-currencies'
import { ProviderBadge } from '@/components/display/provider-badge'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { ResolveAsyncTaskDialog } from './resolve-async-task-dialog'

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

  const manualReviewCount = useMemo(
    () =>
      (tasksQuery.data?.items ?? []).filter(
        (task) => task.refund_eligibility === 'MANUAL_REVIEW'
      ).length,
    [tasksQuery.data?.items]
  )

  function resetPagination() {
    setCursorStack([null])
  }

  const quickTabValue =
    eligibilityFilter === 'MANUAL_REVIEW' ? 'manual_review' : 'all'

  return (
    <PageLayout
      title='全局异步任务与人工退款复核'
      description='视频生成与批量推理异步队列监控，以及上游超时计费异常的人工退款裁决。'
      actions={
        <Tabs
          value={quickTabValue}
          onValueChange={(next) => {
            setEligibilityFilter(
              next === 'manual_review' ? 'MANUAL_REVIEW' : 'all'
            )
            resetPagination()
          }}
        >
          <TabsList variant='segmented' aria-label='异步任务快捷视图'>
            <TabsTrigger value='manual_review'>
              <span>待人工复核任务</span>
              {manualReviewCount > 0 && (
                <span className='font-mono-tabular rounded-full bg-[var(--status-warning-bg)] px-1.5 py-0.25 text-[11px] font-bold text-[var(--status-warning)]'>
                  {manualReviewCount}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value='all'>全部任务</TabsTrigger>
          </TabsList>
        </Tabs>
      }
    >
      <FilterToolbar>
        <Select
          value={statusFilter}
          onValueChange={(value) => {
            setStatusFilter(value as 'all' | AsyncTaskStatus)
            resetPagination()
          }}
        >
          <SelectTrigger
            aria-label='按任务状态筛选'
            className='h-9 w-36 bg-[var(--bg-surface)] text-[12.5px]'
          >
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
          <SelectTrigger
            aria-label='按退款资格筛选'
            className='h-9 w-48 bg-[var(--bg-surface)] text-[12.5px]'
          >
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
          <SelectTrigger
            aria-label='按操作类型筛选'
            className='h-9 w-32 bg-[var(--bg-surface)] text-[12.5px]'
          >
            <SelectValue placeholder='操作' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部操作</SelectItem>
            <SelectItem value='videos'>videos</SelectItem>
            <SelectItem value='batches'>batches</SelectItem>
          </SelectContent>
        </Select>

        <div className='relative w-56'>
          <Search
            aria-hidden='true'
            className='pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--text-muted)]'
          />
          <Input
            value={orgFilter}
            onChange={(event) => {
              setOrgFilter(event.target.value)
              resetPagination()
            }}
            placeholder='按组织 UUID 筛选…'
            aria-label='按组织 UUID 筛选'
            className='font-mono-tabular h-9 bg-[var(--bg-surface)] pl-8 text-[12.5px]'
          />
        </div>
        {!orgValid && (
          <span className='text-[12px] font-medium text-[var(--status-danger)]'>
            请输入完整有效的组织 UUID
          </span>
        )}
      </FilterToolbar>

      {!orgValid ? (
        <div className='rounded-xl border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-4 py-6 text-center text-[13px] text-[var(--status-danger)]'>
          请修正无效的组织 UUID 筛选条件后再查询异步任务。
        </div>
      ) : (
        <QueryContent query={tasksQuery}>
          {({ items, next_cursor }) => (
            <DataTableCard
              isEmpty={items.length === 0}
              emptyTitle='暂无匹配的异步任务记录。'
              emptyDescription='可切换为「全部任务」或放宽状态筛选查看历史队列。'
              countLabel={`本页 ${items.length} 条 · Keyset 游标分页`}
              hasPrev={cursorStack.length > 1}
              hasNext={Boolean(next_cursor)}
              onPrev={() =>
                setCursorStack((prev) =>
                  prev.length > 1 ? prev.slice(0, -1) : prev
                )
              }
              onNext={() => {
                if (next_cursor) {
                  setCursorStack((prev) => [...prev, next_cursor])
                }
              }}
            >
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
                    const isSelected =
                      resolving?.id === task.id || inspecting?.id === task.id
                    return (
                      <TableRow
                        key={task.id}
                        data-state={isSelected ? 'selected' : undefined}
                        className={cn(
                          needsReview &&
                            !isSelected &&
                            'bg-[var(--status-warning-bg)]/45 shadow-[inset_3px_0_0_var(--chart-series-4)]',
                          needsReview &&
                            isSelected &&
                            'shadow-[inset_3px_0_0_var(--chart-series-4)]'
                        )}
                      >
                        <TableCell>
                          <div className='space-y-0.5'>
                            <CopyableText
                              value={task.public_id}
                              className='font-semibold text-[var(--text-primary)]'
                            />
                            <div className='font-mono-tabular text-[11.5px] whitespace-nowrap text-[var(--text-muted)]'>
                              {formatDateTime(task.created_at)}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className='space-y-0.5'>
                            <div className='text-[13px] font-medium text-[var(--text-primary)]'>
                              {task.organization_name ?? task.organization_id}
                            </div>
                            <div className='font-mono-tabular flex items-center gap-1.5 text-[12px] text-[var(--text-muted)]'>
                              <ProviderBadge provider={task.model_public_id} />
                              <span>
                                {task.model_public_id} · {task.operation}
                              </span>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <StatusBadge
                            domain='asyncTaskStatus'
                            value={task.status}
                            dot
                          />
                        </TableCell>
                        <TableCell>
                          <div className='space-y-1'>
                            <div>
                              <StatusBadge
                                domain='refundEligibility'
                                value={task.refund_eligibility}
                                dot
                              />
                            </div>
                            {task.failure_category && (
                              <div className='font-mono-tabular text-[11.5px] text-[var(--text-secondary)]'>
                                {task.failure_category}
                              </div>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className='text-right'>
                          {task.charge_cost_atoms && task.charge_currency ? (
                            <div className='space-y-0.5'>
                              <div className='text-[13px] font-semibold text-[var(--text-primary)]'>
                                <Amount
                                  atoms={task.charge_cost_atoms}
                                  currency={task.charge_currency}
                                  registry={registry}
                                />
                              </div>
                              {task.charge_refunded_atoms &&
                              BigInt(task.charge_refunded_atoms) > 0n ? (
                                <div className='font-mono-tabular text-[11.5px] text-[var(--status-success)]'>
                                  已退{' '}
                                  <Amount
                                    atoms={task.charge_refunded_atoms}
                                    currency={task.charge_currency}
                                    registry={registry}
                                  />
                                </div>
                              ) : task.charge_id ? (
                                <div className='font-mono-tabular text-[11px] text-[var(--text-muted)]'>
                                  {task.charge_id.slice(0, 12)}…
                                </div>
                              ) : null}
                            </div>
                          ) : (
                            <span className='text-[12px] text-[var(--text-muted)]'>
                              —
                            </span>
                          )}
                        </TableCell>
                        <TableCell className='w-px text-right whitespace-nowrap'>
                          <div className='inline-flex items-center justify-end gap-1.5'>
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
            </DataTableCard>
          )}
        </QueryContent>
      )}

      <DetailSheet
        open={Boolean(inspecting)}
        onClose={() => setInspecting(null)}
        size='md'
        title='异步任务详情'
        copyableId={inspecting?.public_id}
        badge={
          inspecting ? (
            <StatusBadge
              domain='asyncTaskStatus'
              value={inspecting.status}
              dot
            />
          ) : undefined
        }
        description={
          inspecting
            ? `${inspecting.model_public_id} · ${inspecting.operation}`
            : ''
        }
        footer={
          inspecting?.refund_eligibility === 'MANUAL_REVIEW' ? (
            <Button
              type='button'
              onClick={() => {
                const target = inspecting
                setInspecting(null)
                setResolving(target)
              }}
            >
              <Gavel className='size-3.5' /> 进入人工复核
            </Button>
          ) : undefined
        }
      >
        {inspecting && (
          <div className='space-y-5'>
            <section className='token-well p-4'>
              <DetailList
                columns={2}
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
                    label: '任务状态',
                    value: (
                      <StatusBadge
                        domain='asyncTaskStatus'
                        value={inspecting.status}
                        dot
                      />
                    ),
                  },
                  {
                    label: '退款资格',
                    value: (
                      <StatusBadge
                        domain='refundEligibility'
                        value={inspecting.refund_eligibility}
                        dot
                      />
                    ),
                  },
                  {
                    label: '上游已计费 / 用户取消',
                    value: `${inspecting.upstream_billed ? '是' : '否'} / ${inspecting.user_cancelled ? '是' : '否'}`,
                  },
                  {
                    label: '失败分类',
                    value: (
                      <span className='font-mono-tabular text-[12px]'>
                        {inspecting.failure_category ?? '—'}
                      </span>
                    ),
                  },
                  {
                    label: '创建时间',
                    value: (
                      <span className='font-mono-tabular text-[12px]'>
                        {formatDateTime(inspecting.created_at, true)}
                      </span>
                    ),
                  },
                  {
                    label: '完成时间',
                    value: (
                      <span className='font-mono-tabular text-[12px]'>
                        {formatDateTime(inspecting.completed_at, true)}
                      </span>
                    ),
                  },
                ]}
              />
            </section>
            {inspecting.result_json && (
              <section className='space-y-2'>
                <h3 className='text-[13px] font-semibold text-[var(--text-primary)]'>
                  结果载荷{' '}
                  <span className='font-mono-tabular text-[12px] font-normal text-[var(--text-muted)]'>
                    result_json
                  </span>
                </h3>
                <JsonView title='result_json' value={inspecting.result_json} />
              </section>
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
