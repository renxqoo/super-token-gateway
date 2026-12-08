import { useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { monitoringApi } from '@/api'
import { RotateCcw } from 'lucide-react'
import { type FindingCursor, type UsageFinding } from '@/api/monitoring'
import { formatDateTime } from '@/lib/datetime'
import { statusOptions } from '@/lib/status'
import { useListState } from '@/hooks/use-list-state'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { ErrorAlert } from '@/components/display/error-alert'
import { JsonView } from '@/components/display/json-view'
import { StatusBadge } from '@/components/display/status-badge'
import { FormDialog, ReasonDialog, TextField } from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import {
  DataGrid,
  FilterBar,
  RowActions,
  type FilterField,
} from '@/components/resource-table'
import { ChannelFilter } from '@/features/shared/entity-filter'
import { ChannelName } from '@/features/shared/entity-name'
import { optionLabel } from '@/features/shared/options'
import { replayDefaults, replaySchema } from './replay-form'

const pageSize = 50

const filters: FilterField[] = [
  { key: 'disposition', label: '处理状态', options: statusOptions('finding') },
  { key: 'channel_id', label: '渠道', control: ChannelFilter },
]

const ruleOptions = [
  { value: 'MAX_INPUT', label: '输入用量超限' },
  { value: 'MAX_OUTPUT', label: '输出用量超限' },
  { value: 'MAX_CHARGE', label: '单笔费用超限' },
  { value: 'TREND_INPUT', label: '输入用量趋势异常' },
  { value: 'TREND_OUTPUT', label: '输出用量趋势异常' },
]

type FindingAction = {
  name: 'detail' | 'advance' | 'replay'
  finding: UsageFinding
}

type ReplayDialogProps = {
  finding?: UsageFinding
  onScheduled: (count: number) => void
  onClose: () => void
}

function ReplayDialog({ finding, onScheduled, onClose }: ReplayDialogProps) {
  return (
    <FormDialog
      title='重新计算监控窗口'
      description='重新计算已完成的监控窗口，最长 24 小时，最多 288 个窗口。策略版本可在监控结果的详情中查看。'
      schema={replaySchema}
      defaultValues={replayDefaults(finding)}
      submitText='开始计算'
      successText='计算已安排'
      pendingText='请求已受理，安排的窗口数量见页面上方'
      refresh={['findings']}
      onSubmit={monitoringApi.replay}
      onDone={({ data }) => onScheduled(data.scheduled)}
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <div className='full'>
            <TextField
              control={control}
              name='policy_version'
              label='策略版本'
            />
          </div>
          <TextField
            control={control}
            name='from'
            label='开始时间'
            type='datetime-local'
          />
          <TextField
            control={control}
            name='to'
            label='结束时间'
            type='datetime-local'
          />
        </>
      )}
    </FormDialog>
  )
}

function AdvanceDialog({
  finding,
  onClose,
}: {
  finding: UsageFinding
  onClose: () => void
}) {
  const acknowledging = finding.disposition === 'OPEN'
  return (
    <ReasonDialog
      title={acknowledging ? '确认异常' : '标记为已解决'}
      description='如果该结果已被其他人更新，提交会失败，请刷新后重试。'
      submitText={acknowledging ? '确认异常' : '标记为已解决'}
      maxLength={512}
      successText='处理状态已更新'
      refresh={['findings']}
      onSubmit={(reason) =>
        monitoringApi.updateFinding(finding.id, {
          revision: finding.revision,
          disposition: acknowledging ? 'ACKNOWLEDGED' : 'RESOLVED',
          reason,
        })
      }
      onClose={onClose}
    />
  )
}

function FindingDetails({ finding }: { finding: UsageFinding }) {
  return (
    <>
      <DetailList
        items={[
          { label: '结果 ID', value: <CopyableText value={finding.id} /> },
          {
            label: '策略版本',
            value: <CopyableText value={finding.policy_version} />,
          },
          { label: '币种', value: finding.currency },
          { label: '当前仍符合规则', value: finding.matched ? '是' : '否' },
          { label: '修订版本', value: finding.revision },
          { label: '检测时间', value: formatDateTime(finding.observed_at) },
        ]}
      />
      <div className='space-y-2'>
        <h3 className='font-medium'>判定依据</h3>
        <JsonView value={finding.evidence} />
      </div>
    </>
  )
}

export function UsageMonitorPage() {
  const { search, updateSearch } = useListState()
  const [action, setAction] = useState<FindingAction | null>(null)
  const [replaying, setReplaying] = useState(false)
  const [scheduled, setScheduled] = useState<number | null>(null)
  const close = () => setAction(null)
  const readFilter = (key: string) =>
    typeof search[key] === 'string' ? search[key] : undefined
  const disposition = readFilter('disposition')
  const channelId = readFilter('channel_id')

  const query = useInfiniteQuery({
    queryKey: ['findings', disposition, channelId],
    queryFn: ({ pageParam }) =>
      monitoringApi.listFindings({
        limit: pageSize,
        disposition,
        channel_id: channelId,
        ...pageParam,
      }),
    initialPageParam: null as FindingCursor | null,
    getNextPageParam: (page) => page.next_cursor,
  })

  const columns: ColumnDef<UsageFinding>[] = [
    {
      accessorKey: 'window_start',
      header: '监控窗口',
      cell: ({ row }) => formatDateTime(row.original.window_start),
    },
    {
      accessorKey: 'rule_key',
      header: '规则',
      cell: ({ row }) => optionLabel(ruleOptions, row.original.rule_key),
    },
    {
      accessorKey: 'channel_id',
      header: '渠道',
      cell: ({ row }) => <ChannelName id={row.original.channel_id} />,
    },
    { accessorKey: 'model', header: '模型' },
    { accessorKey: 'operation', header: '操作类型' },
    {
      accessorKey: 'disposition',
      header: '处理状态',
      cell: ({ row }) => (
        <StatusBadge domain='finding' value={row.original.disposition} />
      ),
    },
    {
      id: 'actions',
      cell: ({ row: { original: finding } }) => (
        <RowActions
          actions={[
            {
              label: '查看详情',
              onSelect: () => setAction({ name: 'detail', finding }),
            },
            {
              label:
                finding.disposition === 'OPEN' ? '确认异常' : '标记为已解决',
              disabled: finding.disposition === 'RESOLVED',
              onSelect: () => setAction({ name: 'advance', finding }),
            },
            {
              label: '重新计算',
              onSelect: () => setAction({ name: 'replay', finding }),
            },
          ]}
        />
      ),
    },
  ]

  return (
    <PageLayout
      title='用量监控'
      description='查看并处理用量和费用异常。'
      actions={
        <Button variant='outline' onClick={() => setReplaying(true)}>
          <RotateCcw /> 重新计算
        </Button>
      }
    >
      {scheduled !== null && (
        <Alert>
          <AlertTitle>
            {scheduled > 0
              ? `已安排重新计算 ${scheduled} 个窗口`
              : '没有需要重新计算的窗口'}
          </AlertTitle>
          <AlertDescription>
            {scheduled > 0
              ? '计算在后台进行，请稍后刷新查看结果。'
              : '所选范围内没有已完成的窗口，或这些窗口已在等待计算。'}
          </AlertDescription>
        </Alert>
      )}
      <FilterBar fields={filters} value={search} onApply={updateSearch} />
      {query.isError && (
        <ErrorAlert error={query.error} onRetry={() => void query.refetch()} />
      )}
      <DataGrid
        rows={query.data?.pages.flatMap((page) => page.data) ?? []}
        columns={columns}
        getRowId={(finding) => finding.id}
        loading={query.isPending}
        emptyText={query.isError ? '加载失败' : '没有监控结果'}
        columnOptions
      />
      <div className='flex gap-2'>
        <Button
          variant='outline'
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          刷新
        </Button>
        {query.hasNextPage && (
          <Button
            variant='outline'
            disabled={query.isFetching}
            onClick={() => void query.fetchNextPage()}
          >
            {query.isFetchingNextPage ? '加载中…' : '加载更多'}
          </Button>
        )}
      </div>
      <DetailSheet
        open={action?.name === 'detail'}
        title='监控结果详情'
        onClose={close}
      >
        {action && <FindingDetails finding={action.finding} />}
      </DetailSheet>
      {action?.name === 'advance' && (
        <AdvanceDialog finding={action.finding} onClose={close} />
      )}
      {action?.name === 'replay' && (
        <ReplayDialog
          finding={action.finding}
          onScheduled={setScheduled}
          onClose={close}
        />
      )}
      {replaying && (
        <ReplayDialog
          onScheduled={setScheduled}
          onClose={() => setReplaying(false)}
        />
      )}
    </PageLayout>
  )
}
