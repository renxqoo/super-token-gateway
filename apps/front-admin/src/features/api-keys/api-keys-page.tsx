import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { observabilityApi, orgsApi } from '@/api'
import { ConfirmDialog } from '@gateway/console-ui/chrome/confirm-dialog'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { FilterToolbar } from '@gateway/console-ui/page/filter-toolbar'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { Switch } from '@gateway/console-ui/ui/switch'
import { Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminApiKey } from '@/api/observability'
import { type KeysetCursor } from '@/api/shared'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'
import { PageLayout } from '@/components/page/page-layout'
import { ApiKeysTable } from './api-keys-table'
import { EditApiKeyDialog } from './edit-api-key-dialog'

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
      orgsApi.listOrgs({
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
            <ApiKeysTable
              items={items}
              orgMap={orgMap}
              registry={registry}
              selectedKeyId={editing?.id ?? null}
              onEdit={setEditing}
              onRevoke={setRevoking}
            />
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
