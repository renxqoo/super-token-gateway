import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { Eye, Search, X } from 'lucide-react'
import { type AdminAuditLog } from '@/api/ops'
import { type JsonObject, type KeysetCursor } from '@/api/shared'
import { formatDateTime } from '@/lib/datetime'
import { cn } from '@/lib/utils'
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
import { DetailSheet } from '@/components/display/detail-sheet'
import { JsonView } from '@/components/display/json-view'
import { DataTableCard } from '@/components/page/data-table-card'
import { FilterToolbar } from '@/components/page/filter-toolbar'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'

function isDestructiveAuditAction(action: string): boolean {
  return /(revoke|delete|void|disable|remove|ban)/i.test(action)
}

type AuditDiffEntry = {
  field: string
  before: unknown
  after: unknown
}

function extractAuditChanges(payload: JsonObject): AuditDiffEntry[] {
  const raw = payload.changes
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []
  const result: AuditDiffEntry[] = []
  for (const [field, value] of Object.entries(raw)) {
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      ('before' in value || 'after' in value)
    ) {
      const record = value as Record<string, unknown>
      result.push({
        field,
        before: record.before,
        after: record.after,
      })
    }
  }
  return result
}

function formatAuditDiffValue(value: unknown): string {
  if (value === undefined) return '—'
  if (value === null) return 'null'
  if (typeof value === 'string') return value === '' ? '""' : value
  if (typeof value === 'boolean' || typeof value === 'number') {
    return String(value)
  }
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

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

  const hasFilters = Boolean(
    actionFilter.trim() || targetTypeFilter.trim() || trimmedActor
  )

  return (
    <PageLayout
      title='管理审计日志'
      description='不可篡改的后台管理操作流水，记录每次资金退款、定价发布、渠道变更与权限调整。'
    >
      <FilterToolbar
        rightSlot={
          hasFilters ? (
            <Button
              type='button'
              size='sm'
              variant='ghost'
              onClick={() => {
                setActionFilter('')
                setTargetTypeFilter('')
                setActorFilter('')
                resetPagination()
              }}
            >
              <X className='size-3.5' /> 清空筛选
            </Button>
          ) : undefined
        }
      >
        <div className='relative min-w-56 flex-1'>
          <Search
            aria-hidden='true'
            className='pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--text-muted)]'
          />
          <Input
            value={actionFilter}
            onChange={(event) => {
              setActionFilter(event.target.value)
              resetPagination()
            }}
            placeholder='操作动作（如 order.refund）'
            aria-label='操作动作'
            className='font-mono-tabular h-9 bg-[var(--bg-surface)] pl-8 text-[12.5px]'
          />
        </div>
        <Input
          value={targetTypeFilter}
          onChange={(event) => {
            setTargetTypeFilter(event.target.value)
            resetPagination()
          }}
          placeholder='目标类型（如 channel / wallet）'
          aria-label='目标类型'
          className='font-mono-tabular h-9 min-w-56 flex-1 bg-[var(--bg-surface)] text-[12.5px]'
        />
        <Input
          value={actorFilter}
          onChange={(event) => {
            setActorFilter(event.target.value)
            resetPagination()
          }}
          placeholder='操作人 UUID'
          aria-label='操作人 UUID'
          className='font-mono-tabular h-9 min-w-56 flex-1 bg-[var(--bg-surface)] text-[12.5px]'
        />
        {!actorValid && (
          <span className='text-[12px] font-medium text-[var(--status-danger)]'>
            请输入完整有效的操作人 UUID
          </span>
        )}
      </FilterToolbar>

      {!actorValid ? (
        <div className='rounded-xl border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-4 py-6 text-center text-[13px] text-[var(--status-danger)]'>
          请修正无效的操作人 UUID 筛选条件后再查询审计日志。
        </div>
      ) : (
        <QueryContent query={logsQuery}>
          {({ items, next_cursor }) => (
            <DataTableCard
              isEmpty={items.length === 0}
              emptyTitle='暂无匹配的审计日志记录。'
              emptyDescription='可清空动作、目标类型或操作人筛选条件后重试。'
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
                    <TableHead>时间</TableHead>
                    <TableHead>操作动作</TableHead>
                    <TableHead>目标资源</TableHead>
                    <TableHead>操作人 & 来源 IP</TableHead>
                    <TableHead className='text-right'>详情</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((entry) => {
                    const isSelected = inspecting?.id === entry.id
                    const isDanger = isDestructiveAuditAction(entry.action)
                    return (
                      <TableRow
                        key={entry.id}
                        data-state={isSelected ? 'selected' : undefined}
                      >
                        <TableCell>
                          <div className='space-y-0.5'>
                            <div
                              className={cn(
                                'font-mono-tabular text-[12.5px] whitespace-nowrap',
                                isSelected
                                  ? 'font-semibold text-[var(--brand-on-soft)]'
                                  : 'font-medium text-[var(--text-primary)]'
                              )}
                            >
                              {formatDateTime(entry.created_at)}
                            </div>
                            <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                              {entry.id.slice(0, 14)}…
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <span
                            className={cn(
                              'font-mono-tabular inline-flex items-center rounded-md border px-2.5 py-1 text-[12px] font-medium whitespace-nowrap',
                              isDanger
                                ? 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
                                : isSelected
                                  ? 'border-[var(--brand-border)] bg-[var(--bg-surface)] font-semibold text-[var(--brand-on-soft)]'
                                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] text-[var(--text-primary)]'
                            )}
                          >
                            {entry.action}
                          </span>
                        </TableCell>
                        <TableCell>
                          <div className='space-y-0.5'>
                            <div className='flex flex-wrap items-center gap-1.5'>
                              <span className='font-mono-tabular text-[12px] font-medium text-[var(--text-primary)]'>
                                {entry.target_type}
                              </span>
                              {entry.organization_name && (
                                <span className='text-[12px] font-semibold text-[var(--text-primary)]'>
                                  · {entry.organization_name}
                                </span>
                              )}
                              {entry.organization_slug && (
                                <Badge
                                  variant='outline'
                                  className='font-mono-tabular px-1.5 py-0 text-[10.5px]'
                                >
                                  {entry.organization_slug}
                                </Badge>
                              )}
                            </div>
                            <CopyableText
                              value={entry.target_id}
                              className='text-[11.5px] text-[var(--text-muted)]'
                            />
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className='space-y-0.5'>
                            {entry.actor_name || entry.actor_email ? (
                              <>
                                <div className='flex flex-wrap items-center gap-1.5'>
                                  <span className='text-[12.5px] font-medium text-[var(--text-primary)]'>
                                    {entry.actor_name || entry.actor_email}
                                  </span>
                                  {entry.actor_role && (
                                    <Badge
                                      variant={
                                        entry.actor_role === 'SUPER_ADMIN'
                                          ? 'brand'
                                          : 'secondary'
                                      }
                                      className='font-mono-tabular px-1.5 py-0 text-[10px]'
                                    >
                                      {entry.actor_role}
                                    </Badge>
                                  )}
                                </div>
                                {entry.actor_name && entry.actor_email && (
                                  <div className='font-mono-tabular text-[11.5px] text-[var(--text-secondary)]'>
                                    {entry.actor_email}
                                  </div>
                                )}
                                <div className='flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--text-muted)]'>
                                  {entry.actor_user_id && (
                                    <CopyableText
                                      value={entry.actor_user_id}
                                      className='text-[11px] text-[var(--text-muted)]'
                                    />
                                  )}
                                  <span aria-hidden='true'>·</span>
                                  <span className='font-mono-tabular'>
                                    {entry.ip ?? '—'}
                                  </span>
                                </div>
                              </>
                            ) : (
                              <>
                                <CopyableText
                                  value={entry.actor_user_id}
                                  className='text-[12px] text-[var(--text-primary)]'
                                />
                                <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                                  {entry.ip ?? '—'}
                                </div>
                              </>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className='w-px text-right whitespace-nowrap'>
                          <Button
                            type='button'
                            size='sm'
                            variant='ghost'
                            className='text-[var(--brand-text)] hover:bg-[var(--brand-soft)]'
                            onClick={() => setInspecting(entry)}
                          >
                            <Eye className='size-3.5' /> 查看负载
                          </Button>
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
        size='sm'
        className='sm:max-w-[580px]'
        title={inspecting ? `审计详情：${inspecting.action}` : '审计详情'}
        copyableId={inspecting?.id}
        description={
          inspecting ? formatDateTime(inspecting.created_at, true) : ''
        }
      >
        {inspecting &&
          (() => {
            const changes = extractAuditChanges(inspecting.payload)
            return (
              <div className='space-y-5'>
                <section className='token-well divide-y divide-[var(--border-subtle)] overflow-hidden text-[12.5px]'>
                  <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
                    <span className='shrink-0 text-[var(--text-muted)]'>
                      记录 ID
                    </span>
                    <CopyableText
                      value={inspecting.id}
                      className='max-w-none font-medium text-[var(--text-primary)]'
                    />
                  </div>
                  <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
                    <span className='shrink-0 text-[var(--text-muted)]'>
                      操作动作
                    </span>
                    <span className='font-mono-tabular font-semibold text-[var(--brand-text)]'>
                      {inspecting.action}
                    </span>
                  </div>
                  {(inspecting.organization_name ||
                    inspecting.organization_slug ||
                    inspecting.organization_id) && (
                    <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
                      <span className='shrink-0 text-[var(--text-muted)]'>
                        所属组织
                      </span>
                      <div className='flex flex-wrap items-center justify-end gap-1.5'>
                        {inspecting.organization_name && (
                          <span className='font-semibold text-[var(--text-primary)]'>
                            {inspecting.organization_name}
                          </span>
                        )}
                        {inspecting.organization_slug && (
                          <Badge
                            variant='outline'
                            className='font-mono-tabular px-1.5 py-0 text-[10.5px]'
                          >
                            {inspecting.organization_slug}
                          </Badge>
                        )}
                        {!inspecting.organization_name &&
                          inspecting.organization_id && (
                            <CopyableText
                              value={inspecting.organization_id}
                              className='max-w-none font-medium text-[var(--text-primary)]'
                            />
                          )}
                      </div>
                    </div>
                  )}
                  <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
                    <span className='shrink-0 text-[var(--text-muted)]'>
                      目标类型
                    </span>
                    <span className='font-mono-tabular font-medium text-[var(--text-primary)]'>
                      {inspecting.target_type}
                    </span>
                  </div>
                  <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
                    <span className='shrink-0 text-[var(--text-muted)]'>
                      目标 ID
                    </span>
                    <CopyableText
                      value={inspecting.target_id}
                      className='max-w-none font-medium text-[var(--text-primary)]'
                    />
                  </div>
                  <div className='flex items-start justify-between gap-4 px-4 py-2.5'>
                    <span className='shrink-0 text-[var(--text-muted)]'>
                      操作人
                    </span>
                    <div className='flex flex-col items-end gap-0.5 text-right'>
                      {(inspecting.actor_name || inspecting.actor_email) && (
                        <div className='flex flex-wrap items-center justify-end gap-1.5'>
                          <span className='font-medium text-[var(--text-primary)]'>
                            {inspecting.actor_name || inspecting.actor_email}
                          </span>
                          {inspecting.actor_role && (
                            <Badge
                              variant={
                                inspecting.actor_role === 'SUPER_ADMIN'
                                  ? 'brand'
                                  : 'secondary'
                              }
                              className='font-mono-tabular px-1.5 py-0 text-[10px]'
                            >
                              {inspecting.actor_role}
                            </Badge>
                          )}
                        </div>
                      )}
                      {inspecting.actor_name && inspecting.actor_email && (
                        <span className='font-mono-tabular text-[11.5px] text-[var(--text-secondary)]'>
                          {inspecting.actor_email}
                        </span>
                      )}
                      {inspecting.actor_user_id ? (
                        <CopyableText
                          value={inspecting.actor_user_id}
                          className='max-w-none text-[11.5px] text-[var(--text-muted)]'
                        />
                      ) : (
                        !(inspecting.actor_name || inspecting.actor_email) && (
                          <span className='text-[var(--text-muted)]'>—</span>
                        )
                      )}
                    </div>
                  </div>
                  <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
                    <span className='shrink-0 text-[var(--text-muted)]'>
                      客户端 IP
                    </span>
                    <span className='font-mono-tabular font-medium text-[var(--text-primary)]'>
                      {inspecting.ip ?? '—'}
                    </span>
                  </div>
                  <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
                    <span className='shrink-0 text-[var(--text-muted)]'>
                      发生时间
                    </span>
                    <span className='font-mono-tabular font-medium text-[var(--text-primary)]'>
                      {formatDateTime(inspecting.created_at, true)}
                    </span>
                  </div>
                </section>

                {changes.length > 0 && (
                  <section className='space-y-2'>
                    <div className='flex items-center justify-between gap-2'>
                      <h3 className='text-[13px] font-semibold text-[var(--text-primary)]'>
                        字段变更对照 (Before → After)
                      </h3>
                      <Badge variant='secondary' className='font-mono-tabular'>
                        {changes.length} 项
                      </Badge>
                    </div>
                    <div className='overflow-hidden rounded-xl border border-[var(--border-subtle)]'>
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>字段</TableHead>
                            <TableHead>变更前</TableHead>
                            <TableHead>变更后</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {changes.map((diff) => (
                            <TableRow key={diff.field}>
                              <TableCell className='font-mono-tabular text-[12px] font-medium whitespace-nowrap text-[var(--text-primary)]'>
                                {diff.field}
                              </TableCell>
                              <TableCell className='font-mono-tabular text-[12px] break-all text-[var(--status-danger)]'>
                                {formatAuditDiffValue(diff.before)}
                              </TableCell>
                              <TableCell className='font-mono-tabular text-[12px] font-medium break-all text-[var(--status-success)]'>
                                {formatAuditDiffValue(diff.after)}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  </section>
                )}

                <section className='space-y-2'>
                  <h3 className='text-[13px] font-semibold text-[var(--text-primary)]'>
                    Payload JSON
                  </h3>
                  <JsonView title='Payload JSON' value={inspecting.payload} />
                </section>
              </div>
            )
          })()}
      </DetailSheet>
    </PageLayout>
  )
}
