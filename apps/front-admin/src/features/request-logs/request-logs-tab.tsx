import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { channelsApi, observabilityApi } from '@/api'
import { ArrowRight, Eye, Info, RefreshCw, X } from 'lucide-react'
import {
  type AdminRequestLog,
  type RequestLogsCursor,
} from '@/api/observability'
import { formatDateTime } from '@/lib/datetime'
import { cn } from '@/lib/utils'
import { uuidSchema } from '@/lib/validation'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
import { ProviderBadge } from '@/components/display/provider-badge'
import { CustomerFilterSelect } from '@/components/form/customer-filter-select'
import { DataTableCard } from '@/components/page/data-table-card'
import {
  FilterToolbar,
  type QuickViewItem,
} from '@/components/page/filter-toolbar'
import { QueryContent } from '@/components/page/query-content'
import { RequestLogDetailSheet } from './request-log-detail-sheet'

type RequestLogQuickView = 'all' | '5xx' | '429' | 'failover' | 'slow'

function httpStatusChipClass(status: number): string {
  if (status >= 500) {
    return 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
  }
  if (status === 429 || status >= 400) {
    return 'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning)]'
  }
  return 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]'
}

function attemptSummaryMeta(log: AdminRequestLog): {
  label: string
  className: string
} {
  const count = log.attempts.length
  if (count <= 1) {
    return {
      label: `${count} 次`,
      className: 'text-[var(--text-muted)]',
    }
  }
  if (log.http_status >= 400) {
    return {
      label: `${count} 次失败`,
      className:
        'rounded-md border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-2 py-0.5 font-semibold text-[var(--status-danger)]',
    }
  }
  return {
    label: `${count} 次切流`,
    className:
      'rounded-md border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-2 py-0.5 font-semibold text-[var(--status-warning)]',
  }
}

export function RequestLogsTab({
  organizationId = '',
  onOrganizationIdChange,
  onSwitchToCharges,
}: {
  organizationId?: string
  onOrganizationIdChange?: (nextOrgId: string) => void
  onSwitchToCharges?: () => void
}) {
  const [quickView, setQuickView] = useState<RequestLogQuickView>('all')
  const [localOrgFilter, setLocalOrgFilter] = useState('')
  const [modelFilter, setModelFilter] = useState('')
  const [channelFilter, setChannelFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('')
  const [errorCodeFilter, setErrorCodeFilter] = useState('')
  const [requestIdFilter, setRequestIdFilter] = useState('')
  const [cursorStack, setCursorStack] = useState<(RequestLogsCursor | null)[]>([
    null,
  ])
  const [inspectingId, setInspectingId] = useState<string | null>(null)

  const orgFilter = onOrganizationIdChange ? organizationId : localOrgFilter
  function setOrgFilter(nextOrgId: string) {
    if (onOrganizationIdChange) {
      onOrganizationIdChange(nextOrgId)
    } else {
      setLocalOrgFilter(nextOrgId)
    }
  }

  const currentCursor = cursorStack[cursorStack.length - 1] ?? null
  const trimmedOrg = orgFilter.trim()
  const orgValid = !trimmedOrg || uuidSchema.safeParse(trimmedOrg).success
  const trimmedReqId = requestIdFilter.trim()
  const reqIdValid = !trimmedReqId || uuidSchema.safeParse(trimmedReqId).success
  const parsedStatus = statusFilter.trim() ? Number(statusFilter.trim()) : null
  const statusValid =
    parsedStatus === null ||
    (Number.isInteger(parsedStatus) &&
      parsedStatus >= 100 &&
      parsedStatus <= 599)

  const channelsQuery = useQuery({
    queryKey: ['admin-channels'],
    queryFn: () => channelsApi.list(),
    retry: false,
  })

  const filtersValid = orgValid && reqIdValid && statusValid

  const logsQuery = useQuery({
    queryKey: [
      'admin-request-logs',
      trimmedOrg,
      modelFilter.trim(),
      channelFilter,
      parsedStatus,
      errorCodeFilter.trim(),
      trimmedReqId,
      currentCursor,
    ],
    enabled: filtersValid,
    queryFn: () =>
      observabilityApi.listRequestLogs({
        limit: 50,
        ...(trimmedOrg ? { organization_id: trimmedOrg } : {}),
        ...(modelFilter.trim() ? { model_public_id: modelFilter.trim() } : {}),
        ...(channelFilter !== 'all' ? { channel_id: channelFilter } : {}),
        ...(parsedStatus !== null ? { http_status: parsedStatus } : {}),
        ...(errorCodeFilter.trim()
          ? { error_code: errorCodeFilter.trim() }
          : {}),
        ...(trimmedReqId ? { request_id: trimmedReqId } : {}),
        ...(currentCursor
          ? {
              before_started_at: currentCursor.before_started_at,
              before_id: currentCursor.before_id,
            }
          : {}),
      }),
  })

  function resetPagination() {
    setCursorStack([null])
  }

  function applyQuickView(next: RequestLogQuickView) {
    setQuickView(next)
    if (next === '429') {
      setStatusFilter('429')
      resetPagination()
      return
    }
    if (statusFilter === '429') {
      setStatusFilter('')
      resetPagination()
    }
  }

  const hasActiveFilters = Boolean(
    trimmedOrg ||
    modelFilter.trim() ||
    channelFilter !== 'all' ||
    statusFilter.trim() ||
    errorCodeFilter.trim() ||
    trimmedReqId ||
    quickView !== 'all'
  )

  function resetAllFilters() {
    setQuickView('all')
    setOrgFilter('')
    setModelFilter('')
    setChannelFilter('all')
    setStatusFilter('')
    setErrorCodeFilter('')
    setRequestIdFilter('')
    resetPagination()
  }

  const { count5xx, count429, countFailover, countSlow } = useMemo(() => {
    const items = logsQuery.data?.items ?? []
    let next5xx = 0
    let next429 = 0
    let nextFailover = 0
    let nextSlow = 0
    for (const item of items) {
      if (item.http_status >= 500) next5xx += 1
      if (item.http_status === 429) next429 += 1
      if (item.attempts.length > 1) nextFailover += 1
      if (item.duration_ms > 3000) nextSlow += 1
    }
    return {
      count5xx: next5xx,
      count429: next429,
      countFailover: nextFailover,
      countSlow: nextSlow,
    }
  }, [logsQuery.data?.items])

  const quickViews: QuickViewItem[] = [
    {
      key: 'all',
      label: '全部',
      tone: 'brand',
      active: quickView === 'all',
      onClick: () => applyQuickView('all'),
    },
    {
      key: '5xx',
      label: '异常 5xx',
      count: count5xx > 0 ? count5xx : undefined,
      tone: 'danger',
      active: quickView === '5xx',
      onClick: () => applyQuickView('5xx'),
    },
    {
      key: '429',
      label: '限流 429',
      count: count429 > 0 ? count429 : undefined,
      tone: 'warning',
      active: quickView === '429',
      onClick: () => applyQuickView('429'),
    },
    {
      key: 'failover',
      label: '故障转移',
      count: countFailover > 0 ? countFailover : undefined,
      tone: 'warning',
      active: quickView === 'failover',
      onClick: () => applyQuickView('failover'),
    },
    {
      key: 'slow',
      label: '慢请求 >3s',
      count: countSlow > 0 ? countSlow : undefined,
      tone: 'default',
      active: quickView === 'slow',
      onClick: () => applyQuickView('slow'),
    },
  ]

  return (
    <div className='space-y-4'>
      <Alert variant='info'>
        <Info className='size-4' />
        <AlertDescription className='flex flex-wrap items-center justify-between gap-2 text-[12.5px]'>
          <span>
            网关默认仅记录异常/失败请求的排障诊断日志（4xx/5xx），全部成功调用与计费明细请查看「全局账单明细」。
          </span>
          {onSwitchToCharges && (
            <Button
              type='button'
              size='sm'
              variant='outline'
              onClick={onSwitchToCharges}
              className='h-7 bg-[var(--bg-surface)] text-[12px]'
            >
              <span>查看全局账单明细</span>
              <ArrowRight className='size-3.5' aria-hidden='true' />
            </Button>
          )}
        </AlertDescription>
      </Alert>

      <FilterToolbar
        quickViews={quickViews}
        rightSlot={
          <>
            {hasActiveFilters && (
              <Button
                type='button'
                size='sm'
                variant='ghost'
                onClick={resetAllFilters}
              >
                <X className='size-3.5' /> 清空
              </Button>
            )}
            <Button
              type='button'
              size='sm'
              variant='outline'
              disabled={logsQuery.isFetching || !filtersValid}
              onClick={() => void logsQuery.refetch()}
            >
              <RefreshCw
                className={cn(
                  'size-3.5',
                  logsQuery.isFetching && 'animate-spin'
                )}
              />
              实时刷新
            </Button>
          </>
        }
      >
        <CustomerFilterSelect
          value={orgFilter}
          ariaLabel='按客户筛选请求日志'
          onChange={(nextOrgId) => {
            setOrgFilter(nextOrgId)
            resetPagination()
          }}
        />
        <Input
          value={modelFilter}
          onChange={(event) => {
            setModelFilter(event.target.value)
            resetPagination()
          }}
          placeholder='模型 public_id'
          aria-label='模型 public_id'
          className='font-mono-tabular h-9 w-44 bg-[var(--bg-surface)] text-[12.5px]'
        />
        <Select
          value={channelFilter}
          onValueChange={(value) => {
            setChannelFilter(value)
            resetPagination()
          }}
        >
          <SelectTrigger
            aria-label='按渠道筛选'
            className='h-9 w-44 bg-[var(--bg-surface)] text-[12.5px]'
          >
            <SelectValue placeholder='全部渠道' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部渠道</SelectItem>
            {(channelsQuery.data?.items ?? []).map((ch) => (
              <SelectItem key={ch.id} value={ch.id}>
                {ch.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input
          value={statusFilter}
          onChange={(event) => {
            const nextVal = event.target.value
            setStatusFilter(nextVal)
            if (nextVal.trim() === '429') {
              setQuickView('429')
            } else if (quickView === '429') {
              setQuickView('all')
            }
            resetPagination()
          }}
          placeholder='HTTP 状态码'
          aria-label='HTTP 状态码'
          className='font-mono-tabular h-9 w-28 bg-[var(--bg-surface)] text-[12.5px]'
        />
        <Input
          value={errorCodeFilter}
          onChange={(event) => {
            setErrorCodeFilter(event.target.value)
            resetPagination()
          }}
          placeholder='错误码'
          aria-label='错误码'
          className='font-mono-tabular h-9 w-36 bg-[var(--bg-surface)] text-[12.5px]'
        />
        <Input
          value={requestIdFilter}
          onChange={(event) => {
            setRequestIdFilter(event.target.value)
            resetPagination()
          }}
          placeholder='Request ID (UUID)'
          aria-label='Request ID'
          className='font-mono-tabular h-9 w-48 bg-[var(--bg-surface)] text-[12.5px]'
        />
      </FilterToolbar>

      {!filtersValid ? (
        <div className='rounded-xl border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-4 py-6 text-center'>
          <p className='text-[13px] font-semibold text-[var(--status-danger)]'>
            请检查 UUID 或 HTTP 状态码（100–599）格式。
          </p>
          <p className='mt-1 text-[12px] text-[var(--text-secondary)]'>
            请修正上方无效的筛选条件后再查询请求日志。
          </p>
        </div>
      ) : (
        <QueryContent query={logsQuery}>
          {({ items, next_cursor }) => {
            const visibleItems = items.filter((log) => {
              if (quickView === '5xx') return log.http_status >= 500
              if (quickView === 'failover') return log.attempts.length > 1
              if (quickView === 'slow') return log.duration_ms > 3000
              return true
            })

            return (
              <DataTableCard
                isEmpty={visibleItems.length === 0}
                emptyTitle='暂无匹配的请求日志。'
                emptyDescription='网关默认仅记录异常/失败请求的排障诊断日志（4xx/5xx），全部成功调用与计费明细请查看「全局账单明细」，或放宽当前筛选条件。'
                emptyAction={
                  <div className='flex flex-wrap items-center justify-center gap-2'>
                    {onSwitchToCharges && (
                      <Button
                        type='button'
                        size='sm'
                        variant='soft'
                        onClick={onSwitchToCharges}
                      >
                        <span>前往全局账单明细</span>
                        <ArrowRight className='size-3.5' aria-hidden='true' />
                      </Button>
                    )}
                    {hasActiveFilters && (
                      <Button
                        type='button'
                        size='sm'
                        variant='outline'
                        onClick={resetAllFilters}
                      >
                        重置筛选条件
                      </Button>
                    )}
                  </div>
                }
                countLabel={`本页 ${visibleItems.length} 条 · Keyset 游标分页`}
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
                      <TableHead>时间 / Request ID</TableHead>
                      <TableHead>组织 / 渠道</TableHead>
                      <TableHead>模型 / 操作</TableHead>
                      <TableHead>HTTP / 延迟</TableHead>
                      <TableHead className='text-right'>尝试 & 操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleItems.map((log) => {
                      const isSelected = inspectingId === log.request_id
                      const attemptMeta = attemptSummaryMeta(log)
                      return (
                        <TableRow
                          key={log.request_id}
                          data-state={isSelected ? 'selected' : undefined}
                        >
                          <TableCell>
                            <div className='space-y-0.5'>
                              <CopyableText
                                value={log.request_id}
                                className={cn(
                                  'font-semibold',
                                  isSelected
                                    ? 'text-[var(--brand-on-soft)]'
                                    : 'text-[var(--text-primary)]'
                                )}
                              />
                              <div className='font-mono-tabular text-[11.5px] whitespace-nowrap text-[var(--text-muted)]'>
                                {formatDateTime(log.started_at)}
                              </div>
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className='space-y-0.5'>
                              <div className='text-[13px] font-medium text-[var(--text-primary)]'>
                                {log.organization_name ??
                                  log.organization_id ??
                                  '—'}
                              </div>
                              <div className='flex items-center gap-1.5 text-[12px] text-[var(--text-muted)]'>
                                {log.channel_name && (
                                  <ProviderBadge provider={log.channel_name} />
                                )}
                                <span className='truncate'>
                                  {log.channel_name ??
                                    log.channel_id ??
                                    '未路由'}
                                </span>
                              </div>
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className='space-y-0.5'>
                              <div className='font-mono-tabular flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--text-primary)]'>
                                {log.model_public_id &&
                                  log.model_public_id !== 'unknown' && (
                                    <ProviderBadge
                                      provider={log.model_public_id}
                                    />
                                  )}
                                <span>{log.model_public_id}</span>
                              </div>
                              <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                                {log.operation}
                              </div>
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className='space-y-1'>
                              <div className='flex items-center gap-2 whitespace-nowrap'>
                                <span
                                  className={cn(
                                    'font-mono-tabular inline-flex items-center rounded-full border px-2 py-0.5 text-[11.5px] font-semibold whitespace-nowrap',
                                    httpStatusChipClass(log.http_status)
                                  )}
                                >
                                  HTTP {log.http_status}
                                </span>
                                <span className='font-mono-tabular text-[12.5px] text-[var(--text-secondary)]'>
                                  {log.duration_ms.toLocaleString()}ms
                                </span>
                              </div>
                              {(log.ttft_ms !== null || log.error_code) && (
                                <div className='font-mono-tabular flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]'>
                                  {log.ttft_ms !== null && (
                                    <span>
                                      TTFT {log.ttft_ms.toLocaleString()}ms
                                    </span>
                                  )}
                                  {log.error_code && (
                                    <span className='rounded border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-1.5 py-0.25 text-[11px] text-[var(--status-danger)]'>
                                      {log.error_code}
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className='w-px text-right whitespace-nowrap'>
                            <div className='inline-flex items-center justify-end gap-2.5'>
                              <span
                                className={cn(
                                  'font-mono-tabular text-[12px] whitespace-nowrap',
                                  attemptMeta.className
                                )}
                              >
                                {attemptMeta.label}
                              </span>
                              <Button
                                type='button'
                                size='sm'
                                variant={isSelected ? 'default' : 'outline'}
                                onClick={() => setInspectingId(log.request_id)}
                              >
                                <Eye className='size-3.5' /> 诊断详情
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </DataTableCard>
            )
          }}
        </QueryContent>
      )}

      <RequestLogDetailSheet
        requestId={inspectingId}
        onClose={() => setInspectingId(null)}
      />
    </div>
  )
}
