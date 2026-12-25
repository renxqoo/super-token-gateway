import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { channelsApi, observabilityApi } from '@/api'
import { uuidSchema } from '@gateway/console-ui/lib/validation'
import { type QuickViewItem } from '@gateway/console-ui/page/filter-toolbar'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { ArrowRight, Info } from 'lucide-react'
import { type RequestLogsCursor } from '@/api/observability'
import { RequestLogDetailSheet } from './request-log-detail-sheet'
import { RequestLogsTable } from './request-logs-table'
import { RequestLogsToolbar } from './request-logs-toolbar'

type RequestLogQuickView = 'all' | '5xx' | '429' | 'failover' | 'slow'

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

      <RequestLogsToolbar
        quickViews={quickViews}
        hasActiveFilters={hasActiveFilters}
        filtersValid={filtersValid}
        isFetching={logsQuery.isFetching}
        orgFilter={orgFilter}
        modelFilter={modelFilter}
        channelFilter={channelFilter}
        statusFilter={statusFilter}
        errorCodeFilter={errorCodeFilter}
        requestIdFilter={requestIdFilter}
        channels={channelsQuery.data?.items ?? []}
        onOrgChange={(nextOrgId) => {
          setOrgFilter(nextOrgId)
          resetPagination()
        }}
        onModelChange={(next) => {
          setModelFilter(next)
          resetPagination()
        }}
        onChannelChange={(next) => {
          setChannelFilter(next)
          resetPagination()
        }}
        onStatusChange={(nextVal) => {
          setStatusFilter(nextVal)
          if (nextVal.trim() === '429') {
            setQuickView('429')
          } else if (quickView === '429') {
            setQuickView('all')
          }
          resetPagination()
        }}
        onErrorCodeChange={(next) => {
          setErrorCodeFilter(next)
          resetPagination()
        }}
        onRequestIdChange={(next) => {
          setRequestIdFilter(next)
          resetPagination()
        }}
        onResetAll={resetAllFilters}
        onRefresh={() => void logsQuery.refetch()}
      />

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
              <RequestLogsTable
                items={visibleItems}
                inspectingId={inspectingId}
                hasActiveFilters={hasActiveFilters}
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
                onInspect={setInspectingId}
                onResetFilters={resetAllFilters}
                onSwitchToCharges={onSwitchToCharges}
              />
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
