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
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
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
  const [kindFilter, setKindFilter] = useState<'ALL' | 'TEAM' | 'PERSONAL'>(
    'ALL'
  )
  const [includeInternal, setIncludeInternal] = useState(false)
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
    queryKey: [
      'admin-orgs',
      kindFilter,
      includeInternal,
      trimmedSearch,
      currentCursor,
    ],
    queryFn: () =>
      opsApi.listOrgs({
        limit: 100,
        ...(kindFilter !== 'ALL' ? { kind: kindFilter } : {}),
        ...(includeInternal ? { include_internal: 'true' as const } : {}),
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
      title='客户与账户管理'
      description='按组织客户与个人客户分层管理多币种账户余额、归属账号、专属客户组、风控策略及组织成员配额；默认隐藏平台内部调试空间。'
      actions={
        <Button onClick={() => setCreating(true)}>
          <Plus className='size-4' /> 新增客户
        </Button>
      }
    >
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <Tabs
          value={kindFilter}
          onValueChange={(value) => {
            setKindFilter(value as 'ALL' | 'TEAM' | 'PERSONAL')
            setCursorStack([null])
          }}
        >
          <TabsList className='h-auto flex-wrap'>
            <TabsTrigger value='ALL'>全部客户</TabsTrigger>
            <TabsTrigger value='TEAM'>组织客户</TabsTrigger>
            <TabsTrigger value='PERSONAL'>个人客户</TabsTrigger>
          </TabsList>
        </Tabs>
        <div className='flex flex-wrap items-center gap-3'>
          <Input
            value={search}
            onChange={(event) => {
              setSearch(event.target.value)
              setCursorStack([null])
            }}
            placeholder='按客户名称、slug、UUID 或归属邮箱筛选…'
            className='w-64'
          />
          <div className='flex items-center gap-2'>
            <Switch
              id='orgs-include-internal'
              checked={includeInternal}
              onCheckedChange={(checked) => {
                setIncludeInternal(checked)
                setCursorStack([null])
              }}
            />
            <Label
              htmlFor='orgs-include-internal'
              className='text-xs text-muted-foreground'
            >
              显示内部调试账户
            </Label>
          </div>
        </div>
      </div>

      <QueryContent query={orgsQuery}>
        {({ items, next_cursor, total }) => (
          <div className='space-y-3'>
            {items.length === 0 ? (
              <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
                <div>暂无匹配的客户记录。</div>
                {!includeInternal && !trimmedSearch && (
                  <div className='mt-2 text-xs'>
                    平台内部调试账户默认已隐藏，可开启右上角「显示内部调试账户」查看，或点击右上角「新增客户」创建个人或组织客户。
                  </div>
                )}
              </div>
            ) : (
              <div className='overflow-x-auto rounded-md border'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>客户 / 归属账号</TableHead>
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
                            {org.is_internal && (
                              <Badge
                                variant='secondary'
                                className='text-[10px]'
                              >
                                内部调试
                              </Badge>
                            )}
                            {org.customer_group_id && (
                              <Badge
                                variant='outline'
                                className='font-mono text-[10px]'
                              >
                                组:{org.customer_group_id}
                              </Badge>
                            )}
                          </div>
                          {org.owner_email && (
                            <div className='text-xs text-foreground/80'>
                              {org.kind === 'PERSONAL' ? '归属用户' : 'Owner'}：
                              {org.owner_email}
                              {org.owner_name ? `（${org.owner_name}）` : ''}
                            </div>
                          )}
                          <div className='text-xs text-muted-foreground'>
                            <span className='font-mono'>{org.slug}</span> ·{' '}
                            <CopyableText value={org.id} />
                          </div>
                          {org.kind === 'TEAM' &&
                            org.member_count !== undefined && (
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
                            {org.kind === 'TEAM' && (
                              <Button
                                type='button'
                                size='sm'
                                variant='outline'
                                onClick={() => setAllocationsOrg(org)}
                              >
                                <Users className='size-3.5' /> 成员配额
                              </Button>
                            )}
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
