import { ProgressBar } from '@gateway/console-ui/display/progress-bar'
import { TagList } from '@gateway/console-ui/display/tag-list'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import {
  formatCurrencyAtoms,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { Ban, Eye, Pencil } from 'lucide-react'
import { type AdminApiKey } from '@/api/observability'
import { StatusBadge } from '@/components/display/status-badge'

function formatLimitNum(value: number | null): string {
  if (value === null) return '∞'
  if (value >= 1_000_000 && value % 1_000_000 === 0) {
    return `${value / 1_000_000}M`
  }
  if (value >= 1_000 && value % 1_000 === 0) {
    return `${value / 1_000}K`
  }
  return value.toLocaleString()
}

type ApiKeysTableProps = {
  items: readonly AdminApiKey[]
  orgMap: ReadonlyMap<string, { name: string; currency: string }>
  registry: CurrencyRegistry
  selectedKeyId: string | null
  onEdit: (key: AdminApiKey) => void
  onRevoke: (key: AdminApiKey) => void
}

export function ApiKeysTable({
  items,
  orgMap,
  registry,
  selectedKeyId,
  onEdit,
  onRevoke,
}: ApiKeysTableProps) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>名称 / 前缀</TableHead>
          <TableHead>所属组织 &amp; 标签</TableHead>
          <TableHead className='min-w-60'>限流与消费进度</TableHead>
          <TableHead>最近使用 / 到期</TableHead>
          <TableHead>状态</TableHead>
          <TableHead className='text-right'>操作</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((key) => {
          const orgCurrency =
            key.organization_currency ??
            orgMap.get(key.organization_id)?.currency ??
            'USD'
          const isRevoked = Boolean(key.revoked_at)
          const isSelected = selectedKeyId === key.id
          const rateLabel = `RPM ${formatLimitNum(key.rpm_limit)} · TPM ${formatLimitNum(key.tpm_limit)}${key.max_concurrency !== null ? ` · 并发 ${key.max_concurrency}` : ''}`

          let spendPct = 0
          if (key.spend_limit_atoms) {
            const limitBig = BigInt(key.spend_limit_atoms)
            const spentBig = BigInt(key.current_spend_atoms ?? '0')
            spendPct =
              limitBig > 0n
                ? Math.min(100, Number((spentBig * 10000n) / limitBig) / 100)
                : 0
          }

          const spendTone =
            spendPct >= 100 ? 'danger' : spendPct >= 80 ? 'warning' : 'success'
          const windowLabel =
            key.current_spend_window_key ?? key.spend_limit_window ?? '—'
          const spendBottomText = `已用 ${formatCurrencyAtoms(
            key.current_spend_atoms ?? '0',
            orgCurrency,
            { registry }
          )} / ${formatCurrencyAtoms(
            key.spend_limit_atoms ?? '0',
            orgCurrency,
            { registry }
          )} (${windowLabel}${spendPct >= 100 && !isRevoked ? ' · 已触顶' : ''})`

          return (
            <TableRow
              key={key.id}
              data-state={isSelected ? 'selected' : undefined}
            >
              <TableCell>
                <div className='space-y-0.5'>
                  <div
                    className={cn(
                      'text-[13px] font-semibold',
                      isSelected
                        ? 'text-[var(--brand-on-soft)]'
                        : isRevoked
                          ? 'text-[var(--text-muted)] line-through'
                          : 'text-[var(--text-primary)]'
                    )}
                  >
                    {key.name}
                  </div>
                  <div className='font-mono-tabular text-[12px] text-[var(--text-muted)]'>
                    {key.key_prefix}…
                  </div>
                </div>
              </TableCell>
              <TableCell>
                <div className='space-y-1'>
                  <div className='flex flex-wrap items-center gap-1.5 text-[13px] font-medium text-[var(--text-primary)]'>
                    <span>{key.organization_name ?? key.organization_id}</span>
                    {key.organization_kind && (
                      <StatusBadge
                        domain='orgKind'
                        value={key.organization_kind}
                        className='px-1.5 py-0 text-[10.5px]'
                      />
                    )}
                    {key.organization_is_internal && (
                      <Badge
                        variant='secondary'
                        className='px-1.5 py-0 text-[10.5px]'
                      >
                        内部调试
                      </Badge>
                    )}
                  </div>
                  {key.organization_slug && (
                    <div className='font-mono-tabular text-[11.5px] font-normal text-[var(--text-muted)]'>
                      {key.organization_slug}
                    </div>
                  )}
                  {key.tags.length > 0 && <TagList values={key.tags} />}
                </div>
              </TableCell>
              <TableCell className='w-64'>
                {key.spend_limit_atoms ? (
                  isRevoked ? (
                    <div className='w-full space-y-1'>
                      <div className='flex items-center justify-between gap-2 text-[11.5px]'>
                        <span className='font-mono-tabular text-[var(--text-muted)]'>
                          {rateLabel}
                        </span>
                        <span className='font-mono-tabular font-semibold text-[var(--text-muted)]'>
                          {Math.round(spendPct)}%
                        </span>
                      </div>
                      <div
                        role='progressbar'
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={
                          Math.round(
                            Math.max(0, Math.min(100, spendPct)) * 10
                          ) / 10
                        }
                        className='h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-surface-muted)]'
                      >
                        <div
                          className='h-full rounded-full bg-[var(--chart-series-neutral)] transition-all'
                          style={{
                            width: `${Math.max(0, Math.min(100, spendPct))}%`,
                          }}
                        />
                      </div>
                      <div className='font-mono-tabular text-[11px] text-[var(--text-muted)]'>
                        {spendBottomText}
                      </div>
                    </div>
                  ) : (
                    <ProgressBar
                      percent={spendPct}
                      tone={spendTone}
                      topLeft={
                        <span className='text-[11.5px] text-[var(--text-secondary)]'>
                          {rateLabel}
                        </span>
                      }
                      topRight={
                        <span
                          className={cn(
                            'text-[11.5px] font-semibold',
                            spendPct >= 100
                              ? 'text-[var(--status-danger)]'
                              : spendPct >= 80
                                ? 'text-[var(--status-warning)]'
                                : 'text-[var(--status-success)]'
                          )}
                        >
                          {Math.round(spendPct)}%
                        </span>
                      }
                      bottomLabel={
                        <span
                          className={cn(
                            spendPct >= 100 && 'text-[var(--status-danger)]'
                          )}
                        >
                          {spendBottomText}
                        </span>
                      }
                    />
                  )
                ) : (
                  <div className='space-y-0.5'>
                    <div
                      className={cn(
                        'font-mono-tabular text-[12px]',
                        isRevoked
                          ? 'text-[var(--text-muted)]'
                          : 'text-[var(--text-secondary)]'
                      )}
                    >
                      {rateLabel}
                    </div>
                    <div className='text-[11.5px] text-[var(--text-muted)]'>
                      {key.total_spend_atoms &&
                      BigInt(key.total_spend_atoms) > 0n
                        ? `累计消费 ${formatCurrencyAtoms(
                            key.total_spend_atoms,
                            orgCurrency,
                            { registry }
                          )} · 未设消费上限`
                        : '未设消费上限'}
                    </div>
                  </div>
                )}
              </TableCell>
              <TableCell className='font-mono-tabular text-[12px]'>
                <div
                  className={
                    isRevoked
                      ? 'text-[var(--text-muted)]'
                      : 'text-[var(--text-primary)]'
                  }
                >
                  {key.last_used_at
                    ? formatDateTime(key.last_used_at)
                    : '尚未使用'}
                </div>
                <div className='text-[11.5px] text-[var(--text-muted)]'>
                  {key.revoked_at
                    ? `吊销于 ${formatDateTime(key.revoked_at)}`
                    : `到期：${
                        key.expires_at
                          ? formatDateTime(key.expires_at)
                          : '永不过期'
                      }`}
                </div>
              </TableCell>
              <TableCell>
                {isRevoked ? (
                  <span className='inline-flex items-center gap-1.5 rounded-full border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-2 py-0.5 text-[11.5px] font-semibold whitespace-nowrap text-[var(--status-danger)]'>
                    <span
                      aria-hidden='true'
                      className='size-1.5 rounded-full bg-[var(--status-danger)]'
                    />
                    已吊销
                  </span>
                ) : !key.enabled ? (
                  <span className='inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] px-2 py-0.5 text-[11.5px] font-semibold whitespace-nowrap text-[var(--text-secondary)]'>
                    <span
                      aria-hidden='true'
                      className='size-1.5 rounded-full bg-[var(--text-muted)]'
                    />
                    已停用
                  </span>
                ) : (
                  <StatusBadge domain='enabled' value={true} dot />
                )}
              </TableCell>
              <TableCell className='w-px text-right whitespace-nowrap'>
                <div className='inline-flex items-center justify-end gap-1.5'>
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    className={
                      isRevoked
                        ? 'text-[var(--text-secondary)]'
                        : 'border-[var(--brand-border)] text-[var(--brand-text)] hover:bg-[var(--brand-soft)]'
                    }
                    onClick={() => onEdit(key)}
                  >
                    {isRevoked ? (
                      <>
                        <Eye className='size-3.5' /> 查看
                      </>
                    ) : (
                      <>
                        <Pencil className='size-3.5' /> 编辑
                      </>
                    )}
                  </Button>
                  {!isRevoked && (
                    <Button
                      type='button'
                      size='sm'
                      variant='outline'
                      className='border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)] hover:bg-[var(--status-danger)] hover:text-white'
                      onClick={() => onRevoke(key)}
                    >
                      <Ban className='size-3.5' /> 紧急吊销
                    </Button>
                  )}
                </div>
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}
