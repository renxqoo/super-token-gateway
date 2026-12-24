import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { observabilityApi, opsApi } from '@/api'
import { Ban, Eye, Pencil, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminApiKey } from '@/api/observability'
import { type KeysetCursor } from '@/api/shared'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { formatCurrencyAtoms } from '@/lib/money'
import { cn } from '@/lib/utils'
import { useCurrencies } from '@/hooks/use-currencies'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { ProgressBar } from '@/components/display/progress-bar'
import { StatusBadge } from '@/components/display/status-badge'
import { TagList } from '@/components/display/tag-list'
import { DataTableCard } from '@/components/page/data-table-card'
import { FilterToolbar } from '@/components/page/filter-toolbar'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { EditApiKeyDialog } from './edit-api-key-dialog'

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

export function ApiKeysPage() {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const search = useSearch({ from: '/_authenticated/api-keys' })
  const { registry } = useCurrencies()
  const [q, setQ] = useState('')
  const [enabledFilter, setEnabledFilter] = useState<'all' | 'true' | 'false'>(
    'all'
  )
  const [includeInternal, setIncludeInternal] = useState(false)
  const [cursorStack, setCursorStack] = useState<(KeysetCursor | null)[]>([
    null,
  ])
  const [editing, setEditing] = useState<AdminApiKey | null>(null)
  const [revoking, setRevoking] = useState<AdminApiKey | null>(null)

  const orgFilter = search.organization_id ?? 'all'
  const currentCursor = cursorStack[cursorStack.length - 1] ?? null

  const orgsQuery = useQuery({
    queryKey: ['admin-orgs', 'filter', includeInternal || orgFilter !== 'all'],
    queryFn: () =>
      opsApi.listOrgs({
        limit: 200,
        ...(includeInternal || orgFilter !== 'all'
          ? { include_internal: 'true' as const }
          : {}),
      }),
    retry: false,
  })

  const orgMap = useMemo(() => {
    const map = new Map<string, { name: string; currency: string }>()
    for (const org of orgsQuery.data?.items ?? []) {
      map.set(org.id, { name: org.name, currency: org.settlement_currency })
    }
    return map
  }, [orgsQuery.data?.items])

  const keysQuery = useQuery({
    queryKey: [
      'admin-api-keys',
      q.trim(),
      orgFilter,
      enabledFilter,
      includeInternal,
      currentCursor,
    ],
    queryFn: () =>
      observabilityApi.listApiKeys({
        limit: 100,
        ...(q.trim() ? { q: q.trim() } : {}),
        ...(orgFilter !== 'all' ? { organization_id: orgFilter } : {}),
        ...(enabledFilter !== 'all' ? { enabled: enabledFilter } : {}),
        ...(includeInternal ? { include_internal: 'true' as const } : {}),
        ...(currentCursor
          ? {
              before_created_at: currentCursor.before_created_at,
              before_id: currentCursor.before_id,
            }
          : {}),
      }),
  })

  const revokeMutation = useMutation({
    mutationFn: (keyId: string) => observabilityApi.revokeApiKey(keyId),
    onSuccess: () => {
      toast.success('API Key 已紧急吊销并即时广播至网关')
      setRevoking(null)
      void queryClient.invalidateQueries({ queryKey: ['admin-api-keys'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  function resetPagination() {
    setCursorStack([null])
  }

  function updateOrgFilter(next: string) {
    resetPagination()
    void navigate({
      to: '/api-keys',
      search: next !== 'all' ? { organization_id: next } : {},
    })
  }

  const activeOrgLabel =
    orgFilter !== 'all'
      ? (orgMap.get(orgFilter)?.name ?? `${orgFilter.slice(0, 8)}…`)
      : null

  const hasFilters = Boolean(
    q.trim() || orgFilter !== 'all' || enabledFilter !== 'all'
  )

  return (
    <PageLayout
      title='全局 API Key 治理'
      description='跨组织检索开发者推理 API Key，监控消费上限与限流配额，默认隐藏内部调试账户密钥，支持紧急吊销。'
    >
      <FilterToolbar
        rightSlot={
          <div className='flex flex-wrap items-center gap-3'>
            <div className='flex shrink-0 items-center gap-2'>
              <Switch
                id='api-keys-include-internal'
                checked={includeInternal}
                onCheckedChange={(checked) => {
                  setIncludeInternal(checked)
                  resetPagination()
                }}
              />
              <Label
                htmlFor='api-keys-include-internal'
                className='cursor-pointer text-[12.5px] font-medium whitespace-nowrap text-[var(--text-secondary)]'
              >
                显示内部调试账户
              </Label>
            </div>
            {hasFilters && (
              <Button
                type='button'
                size='sm'
                variant='ghost'
                onClick={() => {
                  setQ('')
                  setEnabledFilter('all')
                  updateOrgFilter('all')
                }}
              >
                <X className='size-3.5' /> 清空筛选
              </Button>
            )}
          </div>
        }
      >
        <div className='relative w-80 max-w-full'>
          <Search
            aria-hidden='true'
            className='pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--text-muted)]'
          />
          <Input
            value={q}
            onChange={(event) => {
              setQ(event.target.value)
              resetPagination()
            }}
            placeholder='按密钥名称、前缀、组织名称或 Slug 搜索…'
            aria-label='按密钥名称、前缀或组织搜索'
            className='h-9 bg-[var(--bg-surface)] pl-8 text-[12.5px]'
          />
        </div>
        <Select value={orgFilter} onValueChange={updateOrgFilter}>
          <SelectTrigger
            aria-label='按组织筛选'
            className='h-9 w-52 bg-[var(--bg-surface)] text-[12.5px]'
          >
            <SelectValue placeholder='全部客户' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部客户</SelectItem>
            {orgFilter !== 'all' && !orgMap.has(orgFilter) && (
              <SelectItem value={orgFilter}>
                客户 {orgFilter.slice(0, 8)}…
              </SelectItem>
            )}
            {(orgsQuery.data?.items ?? []).map((org) => (
              <SelectItem key={org.id} value={org.id}>
                {org.name} ({org.slug})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={enabledFilter}
          onValueChange={(value) => {
            setEnabledFilter(value as 'all' | 'true' | 'false')
            resetPagination()
          }}
        >
          <SelectTrigger
            aria-label='按状态筛选'
            className='h-9 w-32 bg-[var(--bg-surface)] text-[12.5px]'
          >
            <SelectValue placeholder='全部状态' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部状态</SelectItem>
            <SelectItem value='true'>启用中</SelectItem>
            <SelectItem value='false'>已停用</SelectItem>
          </SelectContent>
        </Select>
      </FilterToolbar>

      {activeOrgLabel && (
        <div className='flex flex-wrap items-center gap-2'>
          <Badge variant='brand' className='gap-1.5 py-1 pr-1.5 pl-2.5'>
            <span>已按客户筛选：{activeOrgLabel}</span>
            <button
              type='button'
              aria-label='移除客户筛选'
              onClick={() => updateOrgFilter('all')}
              className='rounded-full p-0.5 hover:bg-[var(--bg-surface)]/50'
            >
              <X className='size-3' />
            </button>
          </Badge>
        </div>
      )}

      <QueryContent query={keysQuery}>
        {({ items, next_cursor, total }) => (
          <DataTableCard
            isEmpty={items.length === 0}
            emptyTitle='暂无匹配的 API Key 记录。'
            emptyDescription={
              !includeInternal && !hasFilters
                ? '平台内部调试账户的 API Key 默认已隐藏，可开启「显示内部调试账户」查看。'
                : '可清空搜索关键词或切换组织与状态筛选。'
            }
            total={total}
            countLabel={
              total !== undefined
                ? `共 ${total} 条`
                : `本页 ${items.length} 条 · Keyset 游标分页`
            }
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
                  const isSelected = editing?.id === key.id
                  const rateLabel = `RPM ${formatLimitNum(key.rpm_limit)} · TPM ${formatLimitNum(key.tpm_limit)}${key.max_concurrency !== null ? ` · 并发 ${key.max_concurrency}` : ''}`

                  let spendPct = 0
                  if (key.spend_limit_atoms) {
                    const limitBig = BigInt(key.spend_limit_atoms)
                    const spentBig = BigInt(key.current_spend_atoms ?? '0')
                    spendPct =
                      limitBig > 0n
                        ? Math.min(
                            100,
                            Number((spentBig * 10000n) / limitBig) / 100
                          )
                        : 0
                  }

                  const spendTone =
                    spendPct >= 100
                      ? 'danger'
                      : spendPct >= 80
                        ? 'warning'
                        : 'success'
                  const windowLabel =
                    key.current_spend_window_key ??
                    key.spend_limit_window ??
                    '—'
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
                            <span>
                              {key.organization_name ?? key.organization_id}
                            </span>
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
                                    spendPct >= 100 &&
                                      'text-[var(--status-danger)]'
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
                            onClick={() => setEditing(key)}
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
                              onClick={() => setRevoking(key)}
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
          </DataTableCard>
        )}
      </QueryContent>

      {editing && (
        <EditApiKeyDialog
          key={editing.id}
          apiKey={editing}
          orgCurrency={
            editing.organization_currency ??
            orgMap.get(editing.organization_id)?.currency ??
            'USD'
          }
          onClose={() => setEditing(null)}
        />
      )}

      <ConfirmDialog
        open={Boolean(revoking)}
        onOpenChange={(open) => !open && setRevoking(null)}
        title='紧急吊销 API Key'
        desc={`确定立即吊销「${revoking?.name ?? ''}」（${revoking?.key_prefix ?? ''}…）？吊销后将立即写入 Redis 吊销列表，所有使用该 Key 的请求将被拒绝。`}
        cancelBtnText='取消'
        confirmText='确认吊销'
        destructive
        isLoading={revokeMutation.isPending}
        handleConfirm={() => revoking && revokeMutation.mutate(revoking.id)}
      />
    </PageLayout>
  )
}
