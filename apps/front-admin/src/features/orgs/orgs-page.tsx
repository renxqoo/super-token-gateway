import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { Gift, Pencil, Plus, Scale, Users } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminOrg } from '@/api/ops'
import { type KeysetCursor } from '@/api/shared'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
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
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { CreateOrgDialog } from './create-org-dialog'
import { OrgAllocationsSheet } from './org-allocations-sheet'
import {
  EditOrgDialog,
  WalletAdjustDialog,
  WalletGrantDialog,
} from './org-dialogs'

export function OrgsPage() {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const [search, setSearch] = useState('')
  const [cursorStack, setCursorStack] = useState<(KeysetCursor | null)[]>([
    null,
  ])
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<AdminOrg | null>(null)
  const [adjusting, setAdjusting] = useState<AdminOrg | null>(null)
  const [granting, setGranting] = useState<AdminOrg | null>(null)
  const [allocationsOrg, setAllocationsOrg] = useState<AdminOrg | null>(null)
  const [togglingOrg, setTogglingOrg] = useState<{
    org: AdminOrg
    nextDisabled: boolean
  } | null>(null)

  const currentCursor = cursorStack[cursorStack.length - 1] ?? null
  const trimmedSearch = search.trim()

  const orgsQuery = useQuery({
    queryKey: ['admin-orgs', trimmedSearch, currentCursor],
    queryFn: () =>
      opsApi.listOrgs({
        limit: 100,
        ...(trimmedSearch ? { q: trimmedSearch } : {}),
        ...(currentCursor
          ? {
              before_created_at: currentCursor.before_created_at,
              before_id: currentCursor.before_id,
            }
          : {}),
      }),
  })

  const toggleMutation = useMutation({
    mutationFn: ({ id, disabled }: { id: string; disabled: boolean }) =>
      opsApi.updateOrg(id, { disabled }),
    onSuccess: () => {
      toast.success('组织状态已更新')
      setTogglingOrg(null)
      void queryClient.invalidateQueries({ queryKey: ['admin-orgs'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  return (
    <PageLayout
      title='组织与钱包管理'
      description='查看各组织原生多币种现金余额、专属客户组、成员权限与子配额，支持平台主动开通企业、现金调账与赠金发放。'
      actions={
        <Button onClick={() => setCreating(true)}>
          <Plus className='size-4' /> 开通企业组织
        </Button>
      }
    >
      <div className='flex flex-wrap items-center gap-3'>
        <Input
          value={search}
          onChange={(event) => {
            setSearch(event.target.value)
            setCursorStack([null])
          }}
          placeholder='按组织名称、slug 或 UUID 筛选…'
          className='max-w-sm'
        />
      </div>

      <QueryContent query={orgsQuery}>
        {({ items, next_cursor, total }) => (
          <div className='space-y-3'>
            {items.length === 0 ? (
              <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
                暂无匹配的组织记录。
              </div>
            ) : (
              <div className='overflow-x-auto rounded-md border'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>组织 / Slug</TableHead>
                      <TableHead>结算币种</TableHead>
                      <TableHead>现金余额 / 状态</TableHead>
                      <TableHead>最低阈值 / 并发</TableHead>
                      <TableHead>启停</TableHead>
                      <TableHead className='text-right'>钱包与配置</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((org) => (
                      <TableRow key={org.id}>
                        <TableCell>
                          <div className='flex flex-wrap items-center gap-1.5 font-medium'>
                            <span>{org.name}</span>
                            <StatusBadge domain='orgKind' value={org.kind} />
                            {org.customer_group_id && (
                              <Badge
                                variant='outline'
                                className='font-mono text-[10px]'
                              >
                                组:{org.customer_group_id}
                              </Badge>
                            )}
                          </div>
                          <div className='text-xs text-muted-foreground'>
                            <span className='font-mono'>{org.slug}</span> ·{' '}
                            <CopyableText value={org.id} />
                          </div>
                          {org.member_count !== undefined && (
                            <div className='mt-0.5 text-[11px] text-muted-foreground'>
                              成员 {org.member_count} 人 · 有效配额{' '}
                              {org.active_allocation_count ?? 0} 人
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          <StatusBadge
                            domain='currency'
                            value={org.settlement_currency}
                          />
                        </TableCell>
                        <TableCell className='space-y-1'>
                          <div className='font-medium'>
                            <Amount
                              atoms={org.cash_atoms}
                              currency={org.settlement_currency}
                              registry={registry}
                            />
                          </div>
                          {org.frozen_debt && (
                            <Badge
                              variant='destructive'
                              className='text-[11px]'
                            >
                              欠费冻结（frozen_debt）
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className='text-xs tabular-nums'>
                          <div>
                            阈值：
                            <Amount
                              atoms={org.min_balance_atoms}
                              currency={org.settlement_currency}
                              registry={registry}
                            />
                          </div>
                          <div className='text-muted-foreground'>
                            最大并发：{org.max_concurrency}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className='flex items-center gap-2'>
                            <Switch
                              aria-label={`切换组织 ${org.name} 启用状态`}
                              checked={!org.disabled}
                              disabled={toggleMutation.isPending}
                              onCheckedChange={(enabled) =>
                                setTogglingOrg({
                                  org,
                                  nextDisabled: !enabled,
                                })
                              }
                            />
                            <StatusBadge
                              domain='disabled'
                              value={org.disabled}
                            />
                          </div>
                        </TableCell>
                        <TableCell className='text-right'>
                          <div className='inline-flex flex-wrap items-center justify-end gap-1'>
                            <Button
                              type='button'
                              size='sm'
                              variant='outline'
                              onClick={() => setAdjusting(org)}
                            >
                              <Scale className='size-3.5' /> 调账
                            </Button>
                            <Button
                              type='button'
                              size='sm'
                              variant='outline'
                              onClick={() => setGranting(org)}
                            >
                              <Gift className='size-3.5' /> 赠金
                            </Button>
                            <Button
                              type='button'
                              size='sm'
                              variant='outline'
                              onClick={() => setAllocationsOrg(org)}
                            >
                              <Users className='size-3.5' /> 成员配额
                            </Button>
                            <Button
                              type='button'
                              size='icon'
                              variant='ghost'
                              aria-label={`编辑组织 ${org.name}`}
                              onClick={() => setEditing(org)}
                            >
                              <Pencil className='size-4' />
                            </Button>
                          </div>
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

      {creating && <CreateOrgDialog onClose={() => setCreating(false)} />}

      {editing && (
        <EditOrgDialog
          key={editing.id}
          org={editing}
          onClose={() => setEditing(null)}
        />
      )}

      {adjusting && (
        <WalletAdjustDialog
          key={adjusting.id}
          org={adjusting}
          onClose={() => setAdjusting(null)}
        />
      )}

      {granting && (
        <WalletGrantDialog
          key={granting.id}
          org={granting}
          onClose={() => setGranting(null)}
        />
      )}

      {allocationsOrg ? (
        <OrgAllocationsSheet
          key={allocationsOrg.id}
          org={allocationsOrg}
          onClose={() => setAllocationsOrg(null)}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(togglingOrg)}
        onOpenChange={(open) => !open && setTogglingOrg(null)}
        title={togglingOrg?.nextDisabled ? '确认停用组织' : '确认启用组织'}
        desc={
          togglingOrg
            ? togglingOrg.nextDisabled
              ? `确认停用组织「${togglingOrg.org.name}」？停用后该组织所有 API Key 推理请求将被拒绝。`
              : `确认启用组织「${togglingOrg.org.name}」？启用后该组织将恢复正常推理服务。`
            : ''
        }
        cancelBtnText='取消'
        confirmText={togglingOrg?.nextDisabled ? '确认停用' : '确认启用'}
        destructive={Boolean(togglingOrg?.nextDisabled)}
        isLoading={toggleMutation.isPending}
        handleConfirm={() =>
          togglingOrg &&
          toggleMutation.mutate({
            id: togglingOrg.org.id,
            disabled: togglingOrg.nextDisabled,
          })
        }
      />
    </PageLayout>
  )
}
