import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { channelsApi, observabilityApi } from '@/api'
import { Eye } from 'lucide-react'
import { type RequestLogsCursor } from '@/api/observability'
import { formatDateTime } from '@/lib/datetime'
import { uuidSchema } from '@/lib/validation'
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
import { QueryContent } from '@/components/page/query-content'
import { RequestLogDetailSheet } from './request-log-detail-sheet'

export function RequestLogsTab() {
  const [orgFilter, setOrgFilter] = useState('')
  const [modelFilter, setModelFilter] = useState('')
  const [channelFilter, setChannelFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('')
  const [errorCodeFilter, setErrorCodeFilter] = useState('')
  const [requestIdFilter, setRequestIdFilter] = useState('')
  const [cursorStack, setCursorStack] = useState<(RequestLogsCursor | null)[]>([
    null,
  ])
  const [inspectingId, setInspectingId] = useState<string | null>(null)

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

  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-center gap-2'>
        <Input
          value={orgFilter}
          onChange={(event) => {
            setOrgFilter(event.target.value)
            resetPagination()
          }}
          placeholder='组织 UUID'
          className='w-48 font-mono text-xs'
        />
        <Input
          value={modelFilter}
          onChange={(event) => {
            setModelFilter(event.target.value)
            resetPagination()
          }}
          placeholder='模型 public_id'
          className='w-44 font-mono text-xs'
        />
        <Select
          value={channelFilter}
          onValueChange={(value) => {
            setChannelFilter(value)
            resetPagination()
          }}
        >
          <SelectTrigger className='w-44'>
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
            setStatusFilter(event.target.value)
            resetPagination()
          }}
          placeholder='HTTP 状态码'
          className='w-28 font-mono text-xs'
        />
        <Input
          value={errorCodeFilter}
          onChange={(event) => {
            setErrorCodeFilter(event.target.value)
            resetPagination()
          }}
          placeholder='错误码'
          className='w-36 font-mono text-xs'
        />
        <Input
          value={requestIdFilter}
          onChange={(event) => {
            setRequestIdFilter(event.target.value)
            resetPagination()
          }}
          placeholder='Request ID (UUID)'
          className='w-48 font-mono text-xs'
        />
      </div>

      {!filtersValid ? (
        <div className='space-y-2'>
          <p className='text-xs text-destructive'>
            请检查 UUID 或 HTTP 状态码（100–599）格式。
          </p>
          <div className='rounded-lg border border-dashed p-8 text-center text-sm text-destructive'>
            请修正上方无效的筛选条件后再查询请求日志。
          </div>
        </div>
      ) : (
        <QueryContent query={logsQuery}>
          {({ items, next_cursor }) => (
            <div className='space-y-3'>
              {items.length === 0 ? (
                <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
                  暂无匹配的请求日志。
                </div>
              ) : (
                <div className='overflow-x-auto rounded-md border'>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>时间 / Request ID</TableHead>
                        <TableHead>组织 / 渠道</TableHead>
                        <TableHead>模型 / 操作</TableHead>
                        <TableHead>HTTP / 错误码</TableHead>
                        <TableHead className='text-right'>
                          延迟 / TTFT
                        </TableHead>
                        <TableHead className='text-right'>尝试次数</TableHead>
                        <TableHead className='text-right'>操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {items.map((log) => (
                        <TableRow key={log.request_id}>
                          <TableCell className='space-y-0.5'>
                            <div className='text-xs whitespace-nowrap text-muted-foreground'>
                              {formatDateTime(log.started_at)}
                            </div>
                            <CopyableText value={log.request_id} />
                          </TableCell>
                          <TableCell className='text-xs'>
                            <div className='font-medium'>
                              {log.organization_name ??
                                log.organization_id ??
                                '—'}
                            </div>
                            <div className='text-muted-foreground'>
                              {log.channel_name ?? log.channel_id ?? '未路由'}
                            </div>
                          </TableCell>
                          <TableCell className='font-mono text-xs'>
                            <div>{log.model_public_id}</div>
                            <div className='text-muted-foreground'>
                              {log.operation}
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className='flex flex-wrap items-center gap-1'>
                              <Badge
                                variant={
                                  log.http_status >= 400
                                    ? 'destructive'
                                    : 'secondary'
                                }
                                className='font-mono text-xs'
                              >
                                {log.http_status}
                              </Badge>
                              {log.error_code && (
                                <Badge
                                  variant='outline'
                                  className='font-mono text-[11px]'
                                >
                                  {log.error_code}
                                </Badge>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className='text-right font-mono text-xs tabular-nums'>
                            <div>{log.duration_ms}ms</div>
                            <div className='text-muted-foreground'>
                              {log.ttft_ms !== null ? `${log.ttft_ms}ms` : '—'}
                            </div>
                          </TableCell>
                          <TableCell className='text-right font-mono text-xs tabular-nums'>
                            {log.attempts.length}
                          </TableCell>
                          <TableCell className='text-right'>
                            <Button
                              type='button'
                              size='sm'
                              variant='outline'
                              onClick={() => setInspectingId(log.request_id)}
                            >
                              <Eye className='size-3.5' /> 诊断详情
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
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

      <RequestLogDetailSheet
        requestId={inspectingId}
        onClose={() => setInspectingId(null)}
      />
    </div>
  )
}
