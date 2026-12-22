import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { Eye } from 'lucide-react'
import { type AdminAuditLog } from '@/api/ops'
import { type KeysetCursor } from '@/api/shared'
import { formatDateTime } from '@/lib/datetime'
import { uuidSchema } from '@/lib/validation'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { JsonView } from '@/components/display/json-view'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'

export function AuditLogsPage() {
  const [actionFilter, setActionFilter] = useState('')
  const [targetTypeFilter, setTargetTypeFilter] = useState('')
  const [actorFilter, setActorFilter] = useState('')
  const [cursorStack, setCursorStack] = useState<(KeysetCursor | null)[]>([
    null,
  ])
  const [inspecting, setInspecting] = useState<AdminAuditLog | null>(null)

  const currentCursor = cursorStack[cursorStack.length - 1] ?? null
  const trimmedActor = actorFilter.trim()
  const actorValid = !trimmedActor || uuidSchema.safeParse(trimmedActor).success

  const logsQuery = useQuery({
    queryKey: [
      'admin-audit-logs',
      actionFilter.trim(),
      targetTypeFilter.trim(),
      trimmedActor,
      currentCursor,
    ],
    enabled: actorValid,
    queryFn: () =>
      opsApi.listAuditLogs({
        limit: 50,
        ...(actionFilter.trim() ? { action: actionFilter.trim() } : {}),
        ...(targetTypeFilter.trim()
          ? { target_type: targetTypeFilter.trim() }
          : {}),
        ...(trimmedActor ? { actor_user_id: trimmedActor } : {}),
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
      title='管理审计日志'
      description='全量记录后台关键写操作（渠道、定价、退款、钱包调账、设置变更等），支持 Keyset 分页与负载检查。'
    >
      <div className='flex flex-wrap items-center gap-3'>
        <Input
          value={actionFilter}
          onChange={(event) => {
            setActionFilter(event.target.value)
            resetPagination()
          }}
          placeholder='操作动作（如 order.refund）'
          className='max-w-xs font-mono text-xs'
        />
        <Input
          value={targetTypeFilter}
          onChange={(event) => {
            setTargetTypeFilter(event.target.value)
            resetPagination()
          }}
          placeholder='目标类型（如 channel / organization）'
          className='max-w-xs font-mono text-xs'
        />
        <Input
          value={actorFilter}
          onChange={(event) => {
            setActorFilter(event.target.value)
            resetPagination()
          }}
          placeholder='操作人 UUID'
          className='max-w-xs font-mono text-xs'
        />
        {!actorValid && (
          <span className='text-xs text-destructive'>
            请输入完整有效的操作人 UUID
          </span>
        )}
      </div>

      {!actorValid ? (
        <div className='rounded-lg border border-dashed p-8 text-center text-sm text-destructive'>
          请修正无效的操作人 UUID 筛选条件后再查询审计日志。
        </div>
      ) : (
        <QueryContent query={logsQuery}>
          {({ items, next_cursor }) => (
            <div className='space-y-3'>
              {items.length === 0 ? (
                <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
                  暂无匹配的审计日志记录。
                </div>
              ) : (
                <div className='overflow-x-auto rounded-md border'>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>时间</TableHead>
                        <TableHead>操作动作</TableHead>
                        <TableHead>目标资源</TableHead>
                        <TableHead>操作人 ID</TableHead>
                        <TableHead>来源 IP</TableHead>
                        <TableHead className='text-right'>详情</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {items.map((entry) => (
                        <TableRow key={entry.id}>
                          <TableCell className='text-xs whitespace-nowrap text-muted-foreground'>
                            {formatDateTime(entry.created_at)}
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant='secondary'
                              className='font-mono text-xs'
                            >
                              {entry.action}
                            </Badge>
                          </TableCell>
                          <TableCell className='space-y-0.5'>
                            <div className='text-xs font-medium'>
                              {entry.target_type}
                            </div>
                            <CopyableText value={entry.target_id} />
                          </TableCell>
                          <TableCell>
                            <CopyableText value={entry.actor_user_id} />
                          </TableCell>
                          <TableCell className='font-mono text-xs text-muted-foreground'>
                            {entry.ip ?? '—'}
                          </TableCell>
                          <TableCell className='text-right'>
                            <Button
                              type='button'
                              size='sm'
                              variant='outline'
                              onClick={() => setInspecting(entry)}
                            >
                              <Eye className='size-3.5' /> 查看负载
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

      <DetailSheet
        open={Boolean(inspecting)}
        onClose={() => setInspecting(null)}
        title={inspecting ? `审计详情：${inspecting.action}` : '审计详情'}
        description={inspecting ? formatDateTime(inspecting.created_at) : ''}
      >
        {inspecting && (
          <div className='space-y-4'>
            <DetailList
              items={[
                {
                  label: '记录 ID',
                  value: <CopyableText value={inspecting.id} />,
                },
                { label: '操作动作', value: inspecting.action },
                { label: '目标类型', value: inspecting.target_type },
                {
                  label: '目标 ID',
                  value: <CopyableText value={inspecting.target_id} />,
                },
                {
                  label: '操作人 ID',
                  value: <CopyableText value={inspecting.actor_user_id} />,
                },
                { label: '客户端 IP', value: inspecting.ip ?? '—' },
                {
                  label: '发生时间',
                  value: formatDateTime(inspecting.created_at, true),
                },
              ]}
            />
            <div className='space-y-2'>
              <h3 className='text-sm font-medium'>Payload JSON</h3>
              <JsonView value={inspecting.payload} />
            </div>
          </div>
        )}
      </DetailSheet>
    </PageLayout>
  )
}
