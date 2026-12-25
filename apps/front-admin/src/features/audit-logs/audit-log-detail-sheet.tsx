import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { DetailSheet } from '@gateway/console-ui/display/detail-sheet'
import { JsonView } from '@gateway/console-ui/display/json-view'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { Badge } from '@gateway/console-ui/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { type AdminAuditLog } from '@/api/ops'
import { type JsonObject } from '@/api/shared'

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

export function AuditLogDetailSheet({
  entry,
  onClose,
}: {
  entry: AdminAuditLog | null
  onClose: () => void
}) {
  const changes = entry ? extractAuditChanges(entry.payload) : []

  return (
    <DetailSheet
      open={Boolean(entry)}
      onClose={onClose}
      size='sm'
      className='sm:max-w-[580px]'
      title={entry ? `审计详情：${entry.action}` : '审计详情'}
      copyableId={entry?.id}
      description={entry ? formatDateTime(entry.created_at, true) : ''}
    >
      {entry && (
        <div className='space-y-5'>
          <section className='token-well divide-y divide-[var(--border-subtle)] overflow-hidden text-[12.5px]'>
            <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
              <span className='shrink-0 text-[var(--text-muted)]'>记录 ID</span>
              <CopyableText
                value={entry.id}
                className='max-w-none font-medium text-[var(--text-primary)]'
              />
            </div>
            <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
              <span className='shrink-0 text-[var(--text-muted)]'>
                操作动作
              </span>
              <span className='font-mono-tabular font-semibold text-[var(--brand-text)]'>
                {entry.action}
              </span>
            </div>
            {(entry.organization_name ||
              entry.organization_slug ||
              entry.organization_id) && (
              <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
                <span className='shrink-0 text-[var(--text-muted)]'>
                  所属组织
                </span>
                <div className='flex flex-wrap items-center justify-end gap-1.5'>
                  {entry.organization_name && (
                    <span className='font-semibold text-[var(--text-primary)]'>
                      {entry.organization_name}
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
                  {!entry.organization_name && entry.organization_id && (
                    <CopyableText
                      value={entry.organization_id}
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
                {entry.target_type}
              </span>
            </div>
            <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
              <span className='shrink-0 text-[var(--text-muted)]'>目标 ID</span>
              <CopyableText
                value={entry.target_id}
                className='max-w-none font-medium text-[var(--text-primary)]'
              />
            </div>
            <div className='flex items-start justify-between gap-4 px-4 py-2.5'>
              <span className='shrink-0 text-[var(--text-muted)]'>操作人</span>
              <div className='flex flex-col items-end gap-0.5 text-right'>
                {(entry.actor_name || entry.actor_email) && (
                  <div className='flex flex-wrap items-center justify-end gap-1.5'>
                    <span className='font-medium text-[var(--text-primary)]'>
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
                )}
                {entry.actor_name && entry.actor_email && (
                  <span className='font-mono-tabular text-[11.5px] text-[var(--text-secondary)]'>
                    {entry.actor_email}
                  </span>
                )}
                {entry.actor_user_id ? (
                  <CopyableText
                    value={entry.actor_user_id}
                    className='max-w-none text-[11.5px] text-[var(--text-muted)]'
                  />
                ) : (
                  !(entry.actor_name || entry.actor_email) && (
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
                {entry.ip ?? '—'}
              </span>
            </div>
            <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
              <span className='shrink-0 text-[var(--text-muted)]'>
                发生时间
              </span>
              <span className='font-mono-tabular font-medium text-[var(--text-primary)]'>
                {formatDateTime(entry.created_at, true)}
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
            <JsonView title='Payload JSON' value={entry.payload} />
          </section>
        </div>
      )}
    </DetailSheet>
  )
}
