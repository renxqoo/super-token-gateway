import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { financeApi } from '@/api'
import { type AsyncTask } from '@/api/finance'
import { formatDateTime } from '@/lib/datetime'
import { statusOptions } from '@/lib/status'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { JsonView } from '@/components/display/json-view'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import {
  ResourceTable,
  RowActions,
  type FilterField,
} from '@/components/resource-table'
import { BillingAccountFilter } from '@/features/shared/entity-filter'
import { BillingAccountName, ChannelName } from '@/features/shared/entity-name'

const filters: FilterField[] = [
  {
    key: 'billing_account_id',
    label: '计费账户',
    control: BillingAccountFilter,
  },
  { key: 'status', label: '任务状态', options: statusOptions('task') },
  {
    key: 'refund_eligibility',
    label: '退款判定',
    options: statusOptions('refund'),
  },
]

function upstreamBilledLabel(value: boolean | null) {
  if (value === null) return '未知'
  return value ? '是' : '否'
}

function TaskDetails({ task }: { task: AsyncTask }) {
  return (
    <>
      <DetailList
        items={[
          { label: '任务 ID', value: <CopyableText value={task.id} /> },
          { label: '费用 ID', value: <CopyableText value={task.charge_id} /> },
          { label: '退款 ID', value: <CopyableText value={task.refund_id} /> },
          { label: '渠道', value: <ChannelName id={task.channel_id} /> },
          { label: '失败类别', value: task.failure_category },
          { label: '用户已取消', value: task.user_cancelled ? '是' : '否' },
          {
            label: '上游已计费',
            value: upstreamBilledLabel(task.upstream_billed),
          },
          { label: '更新时间', value: formatDateTime(task.updated_at) },
          { label: '完成时间', value: formatDateTime(task.completed_at) },
        ]}
      />
      <div className='space-y-2'>
        <h3 className='font-medium'>任务结果</h3>
        <JsonView value={task.result_json} />
      </div>
    </>
  )
}

export function AsyncTasksPage() {
  const navigate = useNavigate()
  const [detail, setDetail] = useState<AsyncTask | null>(null)
  const columns: ColumnDef<AsyncTask>[] = [
    {
      accessorKey: 'created_at',
      header: '创建时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      accessorKey: 'id',
      header: '任务 ID',
      cell: ({ row }) => <CopyableText value={row.original.id} />,
    },
    {
      accessorKey: 'billing_account_id',
      header: '计费账户',
      cell: ({ row }) => (
        <BillingAccountName id={row.original.billing_account_id} />
      ),
    },
    { accessorKey: 'model', header: '模型' },
    { accessorKey: 'operation', header: '操作类型' },
    {
      accessorKey: 'status',
      header: '任务状态',
      cell: ({ row }) => (
        <StatusBadge domain='task' value={row.original.status} />
      ),
    },
    {
      accessorKey: 'refund_eligibility',
      header: '退款判定',
      cell: ({ row }) => (
        <StatusBadge domain='refund' value={row.original.refund_eligibility} />
      ),
    },
    {
      id: 'actions',
      cell: ({ row: { original: task } }) => (
        <RowActions
          actions={[
            { label: '查看详情', onSelect: () => setDetail(task) },
            {
              label: '查看请求',
              onSelect: () =>
                void navigate({
                  to: '/requests/$requestId',
                  params: { requestId: task.request_id },
                }),
            },
          ]}
        />
      ),
    },
  ]

  return (
    <PageLayout
      title='异步任务'
      description='查看图片、视频、音乐等异步任务的状态和退款判定。'
    >
      <ResourceTable
        resource='async-tasks'
        fetchPage={financeApi.listAsyncTasks}
        columns={columns}
        filters={filters}
        getRowId={(task) => task.id}
      />
      <DetailSheet
        open={!!detail}
        title='任务详情'
        onClose={() => setDetail(null)}
      >
        {detail && <TaskDetails task={detail} />}
      </DetailSheet>
    </PageLayout>
  )
}
