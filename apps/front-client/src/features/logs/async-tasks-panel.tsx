import { useMemo, useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { marketplaceApi, observabilityApi } from '@/api'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { DetailList } from '@gateway/console-ui/display/detail-list'
import { DetailSheet } from '@gateway/console-ui/display/detail-sheet'
import { ErrorAlert } from '@gateway/console-ui/display/error-alert'
import { JsonView } from '@gateway/console-ui/display/json-view'
import { ConfirmAction } from '@gateway/console-ui/form'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { DataGrid } from '@gateway/console-ui/table'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { type CreatedCursor } from '@/api/billing'
import {
  type AsyncTaskOperation,
  type AsyncTaskStatus,
  type ClientAsyncTask,
} from '@/api/observability'
import { formatOperationLabel } from '@/lib/operations'
import { useWorkspace } from '@/hooks/use-workspace'
import { StatusBadge } from '@/components/display/status-badge'

export function AsyncTasksPanel({ orgId }: { orgId: string }) {
  const workspace = useWorkspace()
  const [statusFilter, setStatusFilter] = useState<'ALL' | AsyncTaskStatus>(
    'ALL'
  )
  const [operationFilter, setOperationFilter] = useState<
    'ALL' | AsyncTaskOperation
  >('ALL')
  const [modelFilter, setModelFilter] = useState('ALL')
  const [selectedTask, setSelectedTask] = useState<ClientAsyncTask | null>(null)
  const [cancellingTask, setCancellingTask] = useState<ClientAsyncTask | null>(
    null
  )

  const modelsQuery = useQuery({
    queryKey: ['client-models', workspace.currency],
    queryFn: () => marketplaceApi.listModels({ currency: workspace.currency }),
  })

  const tasksQuery = useInfiniteQuery({
    queryKey: [
      'client-async-tasks',
      orgId,
      statusFilter,
      operationFilter,
      modelFilter,
    ],
    initialPageParam: null as CreatedCursor | null,
    queryFn: ({ pageParam }) =>
      observabilityApi.listAsyncTasks(orgId, {
        limit: 50,
        ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}),
        ...(operationFilter !== 'ALL' ? { operation: operationFilter } : {}),
        ...(modelFilter !== 'ALL' ? { model_public_id: modelFilter } : {}),
        ...(pageParam ?? {}),
      }),
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
  })

  const rows = useMemo(
    () => tasksQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [tasksQuery.data]
  )

  const columns: ColumnDef<ClientAsyncTask>[] = [
    {
      accessorKey: 'id',
      header: '任务 ID',
      cell: ({ row }) => (
        <CopyableText value={row.original.id} className='font-mono text-xs' />
      ),
    },
    {
      accessorKey: 'model_public_id',
      header: '模型',
      cell: ({ row }) => (
        <span className='font-mono text-xs'>
          {row.original.model_public_id}
        </span>
      ),
    },
    {
      accessorKey: 'operation',
      header: '操作',
      cell: ({ row }) => (
        <Badge variant='outline' className='text-xs'>
          {formatOperationLabel(row.original.operation)}
        </Badge>
      ),
    },
    {
      accessorKey: 'status',
      header: '任务状态',
      cell: ({ row }) => (
        <StatusBadge domain='asyncTaskStatus' value={row.original.status} />
      ),
    },
    {
      accessorKey: 'failure_category',
      header: '失败分类',
      cell: ({ row }) => (
        <StatusBadge
          domain='asyncTaskFailureCategory'
          value={row.original.failure_category}
        />
      ),
    },
    {
      accessorKey: 'refund_eligibility',
      header: '退款资格',
      cell: ({ row }) => (
        <StatusBadge
          domain='asyncTaskRefundEligibility'
          value={row.original.refund_eligibility}
        />
      ),
    },
    {
      accessorKey: 'created_at',
      header: '创建时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      accessorKey: 'completed_at',
      header: '完成时间',
      cell: ({ row }) => formatDateTime(row.original.completed_at),
    },
    {
      id: 'detail',
      header: '操作',
      cell: ({ row }) => {
        const cancellable =
          row.original.status === 'QUEUED' ||
          row.original.status === 'PROCESSING'
        return (
          <div className='flex items-center gap-1'>
            <Button
              size='sm'
              variant='ghost'
              onClick={() => setSelectedTask(row.original)}
            >
              详情
            </Button>
            {cancellable && (
              <Button
                size='sm'
                variant='destructive'
                onClick={() => setCancellingTask(row.original)}
              >
                取消任务
              </Button>
            )}
          </div>
        )
      },
    },
  ]

  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-center gap-2'>
        <Select
          value={statusFilter}
          onValueChange={(value) =>
            setStatusFilter(value as 'ALL' | AsyncTaskStatus)
          }
        >
          <SelectTrigger className='w-40' aria-label='按任务状态筛选'>
            <SelectValue placeholder='全部状态' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='ALL'>全部状态</SelectItem>
            <SelectItem value='QUEUED'>排队中</SelectItem>
            <SelectItem value='PROCESSING'>处理中</SelectItem>
            <SelectItem value='SUCCEEDED'>已完成</SelectItem>
            <SelectItem value='FAILED'>失败</SelectItem>
            <SelectItem value='CANCELLED'>已取消</SelectItem>
          </SelectContent>
        </Select>

        <Select
          value={operationFilter}
          onValueChange={(value) =>
            setOperationFilter(value as 'ALL' | AsyncTaskOperation)
          }
        >
          <SelectTrigger className='w-44' aria-label='按任务类型筛选'>
            <SelectValue placeholder='全部操作' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='ALL'>全部操作</SelectItem>
            <SelectItem value='videos'>
              {formatOperationLabel('videos')}
            </SelectItem>
            <SelectItem value='batches'>
              {formatOperationLabel('batches')}
            </SelectItem>
          </SelectContent>
        </Select>

        <Select value={modelFilter} onValueChange={setModelFilter}>
          <SelectTrigger className='w-52' aria-label='按任务模型筛选'>
            <SelectValue placeholder='全部模型' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='ALL'>全部模型</SelectItem>
            {(modelsQuery.data?.items ?? []).map((item) => (
              <SelectItem key={item.id} value={item.public_id}>
                {item.public_id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {tasksQuery.isError && (
        <ErrorAlert
          error={tasksQuery.error}
          onRetry={() => void tasksQuery.refetch()}
        />
      )}

      {(!tasksQuery.isError || tasksQuery.data !== undefined) && (
        <DataGrid
          rows={rows}
          columns={columns}
          getRowId={(row) => row.id}
          loading={tasksQuery.isPending}
          emptyText='当前筛选条件下暂无异步任务记录。'
        />
      )}

      {tasksQuery.hasNextPage && (
        <div className='flex justify-center'>
          <Button
            variant='outline'
            disabled={tasksQuery.isFetchingNextPage}
            onClick={() => void tasksQuery.fetchNextPage()}
          >
            {tasksQuery.isFetchingNextPage ? '加载中…' : '加载更多任务'}
          </Button>
        </div>
      )}

      {selectedTask && (
        <DetailSheet
          open
          title='异步任务详情'
          description='查看任务状态、失败原因、自动退款资格与上游返回结果。'
          onClose={() => setSelectedTask(null)}
        >
          <DetailList
            items={[
              {
                label: '任务 ID',
                value: <CopyableText value={selectedTask.id} />,
              },
              {
                label: '关联请求 ID',
                value: <CopyableText value={selectedTask.request_id} />,
              },
              {
                label: '模型',
                value: (
                  <span className='font-mono text-xs'>
                    {selectedTask.model_public_id}
                  </span>
                ),
              },
              {
                label: '操作类型',
                value: formatOperationLabel(selectedTask.operation),
              },
              {
                label: '任务状态',
                value: (
                  <StatusBadge
                    domain='asyncTaskStatus'
                    value={selectedTask.status}
                  />
                ),
              },
              {
                label: '失败分类',
                value: (
                  <StatusBadge
                    domain='asyncTaskFailureCategory'
                    value={selectedTask.failure_category}
                  />
                ),
              },
              {
                label: '退款资格',
                value: (
                  <StatusBadge
                    domain='asyncTaskRefundEligibility'
                    value={selectedTask.refund_eligibility}
                  />
                ),
              },
              {
                label: '用户主动取消',
                value: selectedTask.user_cancelled ? '是' : '否',
              },
              ...(selectedTask.refund_tx_id
                ? [
                    {
                      label: '退款流水 ID',
                      value: <CopyableText value={selectedTask.refund_tx_id} />,
                    },
                  ]
                : []),
              {
                label: '创建时间',
                value: formatDateTime(selectedTask.created_at),
              },
              {
                label: '更新时间',
                value: formatDateTime(selectedTask.updated_at),
              },
              {
                label: '完成时间',
                value: formatDateTime(selectedTask.completed_at),
              },
            ]}
          />
          {selectedTask.result_json && (
            <div className='space-y-2'>
              <h3 className='text-sm font-semibold'>任务结果载荷</h3>
              <JsonView value={selectedTask.result_json} />
            </div>
          )}
        </DetailSheet>
      )}

      {cancellingTask && (
        <ConfirmAction
          title='取消异步任务'
          description={`确认主动取消异步任务 ${cancellingTask.id} 吗？取消后任务状态将立即标记为 CANCELLED（用户主动取消），根据计费规则不触发自动退款。`}
          confirmText='确认取消任务'
          destructive
          successText='异步任务已取消'
          refresh={['client-async-tasks']}
          onConfirm={() =>
            observabilityApi.cancelAsyncTask(orgId, cancellingTask.id)
          }
          onClose={() => setCancellingTask(null)}
        />
      )}
    </div>
  )
}
