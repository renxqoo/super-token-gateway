import { useMemo, useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { enterpriseApi } from '@/api'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { DetailList } from '@gateway/console-ui/display/detail-list'
import { DetailSheet } from '@gateway/console-ui/display/detail-sheet'
import { ErrorAlert } from '@gateway/console-ui/display/error-alert'
import { JsonView } from '@gateway/console-ui/display/json-view'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { DataGrid } from '@gateway/console-ui/table'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import { RotateCcw, Search } from 'lucide-react'
import { type CreatedCursor } from '@/api/billing'
import { type OrgAuditLog } from '@/api/enterprise'

export function OrgAuditPanel({
  orgId,
  isPersonal = false,
}: {
  orgId: string
  isPersonal?: boolean
}) {
  const [actionInput, setActionInput] = useState('')
  const [targetTypeInput, setTargetTypeInput] = useState('')
  const [applied, setApplied] = useState<{
    action?: string
    target_type?: string
  }>({})
  const [selected, setSelected] = useState<OrgAuditLog | null>(null)

  const auditQuery = useInfiniteQuery({
    queryKey: ['client-org-audit-logs', orgId, applied],
    initialPageParam: null as CreatedCursor | null,
    queryFn: ({ pageParam }) =>
      enterpriseApi.listAuditLogs(orgId, {
        limit: 50,
        ...applied,
        ...(pageParam ?? {}),
      }),
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
  })

  const rows = useMemo(
    () => auditQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [auditQuery.data]
  )

  function handleSearch(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const next: { action?: string; target_type?: string } = {}
    const trimmedAction = actionInput.trim()
    const trimmedTarget = targetTypeInput.trim()
    if (trimmedAction) next.action = trimmedAction
    if (trimmedTarget) next.target_type = trimmedTarget
    setApplied(next)
  }

  function handleReset() {
    setActionInput('')
    setTargetTypeInput('')
    setApplied({})
  }

  const columns: ColumnDef<OrgAuditLog>[] = [
    {
      accessorKey: 'created_at',
      header: '时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      id: 'actor',
      header: '操作人',
      cell: ({ row }) => (
        <div className='space-y-0.5'>
          <div className='text-sm'>
            {row.original.actor_name ||
              row.original.actor_email ||
              row.original.actor_user_id ||
              '系统'}
          </div>
          {row.original.actor_name && row.original.actor_email && (
            <div className='text-xs text-muted-foreground'>
              {row.original.actor_email}
            </div>
          )}
        </div>
      ),
    },
    {
      accessorKey: 'action',
      header: '操作动作',
      cell: ({ row }) => (
        <Badge variant='outline' className='font-mono text-xs'>
          {row.original.action}
        </Badge>
      ),
    },
    {
      accessorKey: 'target_type',
      header: '目标资源',
      cell: ({ row }) => (
        <div className='space-y-0.5'>
          <div className='font-mono text-xs'>{row.original.target_type}</div>
          <CopyableText
            value={row.original.target_id}
            className='font-mono text-[11px] text-muted-foreground'
          />
        </div>
      ),
    },
    {
      accessorKey: 'ip',
      header: '来源 IP',
      cell: ({ row }) => (
        <span className='font-mono text-xs'>{row.original.ip ?? '—'}</span>
      ),
    },
    {
      id: 'detail',
      cell: ({ row }) => (
        <Button
          size='sm'
          variant='ghost'
          onClick={() => setSelected(row.original)}
        >
          详情
        </Button>
      ),
    },
  ]

  return (
    <div className='space-y-4'>
      <form
        onSubmit={handleSearch}
        className='flex flex-wrap items-center gap-2'
      >
        <Input
          aria-label='按动作筛选'
          placeholder='动作（如 api_key.create）'
          value={actionInput}
          onChange={(event) => setActionInput(event.target.value)}
          className='w-56 font-mono text-xs'
        />
        <Input
          aria-label='按目标类型筛选'
          placeholder={
            isPersonal
              ? '目标类型（如 api_key）'
              : '目标类型（如 member_allocation）'
          }
          value={targetTypeInput}
          onChange={(event) => setTargetTypeInput(event.target.value)}
          className='w-56 font-mono text-xs'
        />
        <Button type='submit' size='sm'>
          <Search className='size-3.5' /> 查询
        </Button>
        <Button type='button' size='sm' variant='outline' onClick={handleReset}>
          <RotateCcw className='size-3.5' /> 重置
        </Button>
      </form>

      {auditQuery.isError && (
        <ErrorAlert
          error={auditQuery.error}
          onRetry={() => void auditQuery.refetch()}
        />
      )}

      {(!auditQuery.isError || auditQuery.data !== undefined) && (
        <DataGrid
          rows={rows}
          columns={columns}
          getRowId={(row) => row.id}
          loading={auditQuery.isPending}
          emptyText={
            isPersonal
              ? '当前条件下暂无操作审计日志记录。'
              : '当前条件下暂无组织审计日志记录。'
          }
        />
      )}

      {auditQuery.hasNextPage && (
        <div className='flex justify-center'>
          <Button
            variant='outline'
            disabled={auditQuery.isFetchingNextPage}
            onClick={() => void auditQuery.fetchNextPage()}
          >
            {auditQuery.isFetchingNextPage ? '加载中…' : '加载更多审计日志'}
          </Button>
        </div>
      )}

      {selected && (
        <DetailSheet
          open
          title='审计日志详情'
          description={
            isPersonal
              ? '查看账户关键配置与安全变更的完整审计上下文。'
              : '查看组织关键配置与安全变更的完整审计上下文。'
          }
          onClose={() => setSelected(null)}
        >
          <DetailList
            items={[
              { label: '记录 ID', value: <CopyableText value={selected.id} /> },
              { label: '时间', value: formatDateTime(selected.created_at) },
              {
                label: '操作人',
                value:
                  selected.actor_name ||
                  selected.actor_email ||
                  selected.actor_user_id ||
                  '系统',
              },
              {
                label: '动作',
                value: (
                  <code className='font-mono text-xs'>{selected.action}</code>
                ),
              },
              { label: '目标类型', value: selected.target_type },
              {
                label: '目标 ID',
                value: <CopyableText value={selected.target_id} />,
              },
              { label: '来源 IP', value: selected.ip ?? '—' },
            ]}
          />
          <div className='space-y-2'>
            <h3 className='text-sm font-semibold'>变更载荷</h3>
            <JsonView value={selected.payload} />
          </div>
        </DetailSheet>
      )}
    </div>
  )
}
