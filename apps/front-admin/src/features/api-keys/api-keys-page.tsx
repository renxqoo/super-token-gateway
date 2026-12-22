import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { observabilityApi, opsApi } from '@/api'
import { Ban, Pencil } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminApiKey } from '@/api/observability'
import { type KeysetCursor } from '@/api/shared'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { formatCurrencyAtoms } from '@/lib/money'
import { useCurrencies } from '@/hooks/use-currencies'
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
import { ConfirmDialog } from '@/components/confirm-dialog'
import { StatusBadge } from '@/components/display/status-badge'
import { TagList } from '@/components/display/tag-list'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { EditApiKeyDialog } from './edit-api-key-dialog'

export function ApiKeysPage() {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const [q, setQ] = useState('')
  const [orgFilter, setOrgFilter] = useState('all')
  const [enabledFilter, setEnabledFilter] = useState<'all' | 'true' | 'false'>(
    'all'
  )
  const [cursorStack, setCursorStack] = useState<(KeysetCursor | null)[]>([
    null,
  ])
  const [editing, setEditing] = useState<AdminApiKey | null>(null)
  const [revoking, setRevoking] = useState<AdminApiKey | null>(null)

  const currentCursor = cursorStack[cursorStack.length - 1] ?? null

  const orgsQuery = useQuery({
    queryKey: ['admin-orgs-filter'],
    queryFn: () => opsApi.listOrgs({ limit: 200 }),
    retry: false,
  })

  const orgCurrencyMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const org of orgsQuery.data?.items ?? []) {
      map.set(org.id, org.settlement_currency)
    }
    return map
  }, [orgsQuery.data?.items])

  const keysQuery = useQuery({
    queryKey: [
      'admin-api-keys',
      q.trim(),
      orgFilter,
      enabledFilter,
      currentCursor,
    ],
    queryFn: () =>
      observabilityApi.listApiKeys({
        limit: 100,
        ...(q.trim() ? { q: q.trim() } : {}),
        ...(orgFilter !== 'all' ? { organization_id: orgFilter } : {}),
        ...(enabledFilter !== 'all' ? { enabled: enabledFilter } : {}),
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

  return (
    <PageLayout
      title='全局 API Key 管理'
      description='跨组织检索开发者推理 API Key，调整速率/消费限额与标签，并支持对泄露密钥执行紧急吊销。'
    >
      <div className='flex flex-wrap items-center gap-2'>
        <Input
          value={q}
          onChange={(event) => {
            setQ(event.target.value)
            resetPagination()
          }}
          placeholder='按密钥名称、前缀、组织名称或 Slug 搜索…'
          className='max-w-sm'
        />
        <Select
          value={orgFilter}
          onValueChange={(value) => {
            setOrgFilter(value)
            resetPagination()
          }}
        >
          <SelectTrigger className='w-48'>
            <SelectValue placeholder='全部组织' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部组织</SelectItem>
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
          <SelectTrigger className='w-32'>
            <SelectValue placeholder='状态' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部状态</SelectItem>
            <SelectItem value='true'>启用中</SelectItem>
            <SelectItem value='false'>已停用</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <QueryContent query={keysQuery}>
        {({ items, next_cursor, total }) => (
          <div className='space-y-3'>
            {items.length === 0 ? (
              <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
                暂无匹配的 API Key 记录。
              </div>
            ) : (
              <div className='overflow-x-auto rounded-md border'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>名称 / 前缀</TableHead>
                      <TableHead>所属组织</TableHead>
                      <TableHead>标签</TableHead>
                      <TableHead>限流与消费上限</TableHead>
                      <TableHead>最近使用 / 到期</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead className='text-right'>操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((key) => {
                      const orgCurrency =
                        key.organization_currency ??
                        orgCurrencyMap.get(key.organization_id) ??
                        'USD'
                      const isRevoked = Boolean(key.revoked_at)
                      return (
                        <TableRow key={key.id}>
                          <TableCell>
                            <div className='font-medium'>{key.name}</div>
                            <div className='font-mono text-xs text-muted-foreground'>
                              {key.key_prefix}…
                            </div>
                          </TableCell>
                          <TableCell className='text-xs'>
                            <div className='font-medium'>
                              {key.organization_name ?? key.organization_id}
                            </div>
                            {key.organization_slug && (
                              <div className='font-mono text-muted-foreground'>
                                {key.organization_slug}
                              </div>
                            )}
                          </TableCell>
                          <TableCell>
                            <TagList values={key.tags} />
                          </TableCell>
                          <TableCell className='font-mono text-xs tabular-nums'>
                            <div>
                              RPM {key.rpm_limit ?? '∞'} · TPM{' '}
                              {key.tpm_limit ?? '∞'} · 并发{' '}
                              {key.max_concurrency ?? '∞'}
                            </div>
                            {key.spend_limit_atoms &&
                              (() => {
                                const limitBig = BigInt(key.spend_limit_atoms)
                                const spentBig = BigInt(
                                  key.current_spend_atoms ?? '0'
                                )
                                const pct =
                                  limitBig > 0n
                                    ? Math.min(
                                        100,
                                        Number((spentBig * 10000n) / limitBig) /
                                          100
                                      )
                                    : 0
                                const barClass =
                                  pct >= 100
                                    ? 'bg-destructive'
                                    : pct >= 80
                                      ? 'bg-amber-500'
                                      : 'bg-emerald-500'
                                return (
                                  <div className='mt-1 space-y-1'>
                                    <div className='text-muted-foreground'>
                                      已用{' '}
                                      {formatCurrencyAtoms(
                                        key.current_spend_atoms ?? '0',
                                        orgCurrency,
                                        { registry }
                                      )}{' '}
                                      /{' '}
                                      {formatCurrencyAtoms(
                                        key.spend_limit_atoms,
                                        orgCurrency,
                                        { registry }
                                      )}{' '}
                                      (
                                      {key.current_spend_window_key ??
                                        key.spend_limit_window ??
                                        '—'}
                                      )
                                    </div>
                                    <div className='h-1.5 w-36 overflow-hidden rounded-full bg-muted'>
                                      <div
                                        className={`h-full rounded-full ${barClass}`}
                                        style={{ width: `${pct}%` }}
                                      />
                                    </div>
                                  </div>
                                )
                              })()}
                          </TableCell>
                          <TableCell className='text-xs text-muted-foreground'>
                            <div>使用：{formatDateTime(key.last_used_at)}</div>
                            <div>到期：{formatDateTime(key.expires_at)}</div>
                          </TableCell>
                          <TableCell>
                            {isRevoked ? (
                              <Badge variant='destructive'>已吊销</Badge>
                            ) : !key.enabled ? (
                              <Badge variant='secondary'>已停用</Badge>
                            ) : (
                              <StatusBadge domain='enabled' value={true} />
                            )}
                          </TableCell>
                          <TableCell className='text-right'>
                            <div className='inline-flex items-center gap-1'>
                              <Button
                                type='button'
                                size='sm'
                                variant='outline'
                                onClick={() => setEditing(key)}
                              >
                                <Pencil className='size-3.5' /> 编辑
                              </Button>
                              {!isRevoked && (
                                <Button
                                  type='button'
                                  size='sm'
                                  variant='destructive'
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
              {total !== undefined && (
                <span className='text-xs text-muted-foreground tabular-nums'>
                  共 {total} 条
                </span>
              )}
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

      {editing && (
        <EditApiKeyDialog
          key={editing.id}
          apiKey={editing}
          orgCurrency={
            editing.organization_currency ??
            orgCurrencyMap.get(editing.organization_id) ??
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
