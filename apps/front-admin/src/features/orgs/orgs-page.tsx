import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { billingApi, opsApi } from '@/api'
import { Gift, Pencil, Plus, Scale, Users } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminOrg } from '@/api/ops'
import { describeError } from '@/lib/api-error'
import { localInputToIso } from '@/lib/datetime'
import {
  atomsToDecimal,
  currencyUnitLabel,
  decimalToAtoms,
  formatCurrencyOptionLabel,
  isValidCurrencyAmount,
} from '@/lib/money'
import { createIdempotencyKey } from '@/lib/validation'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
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
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { CreateOrgDialog } from './create-org-dialog'
import { OrgAllocationsSheet } from './org-allocations-sheet'

function EditOrgDialog({
  org,
  onClose,
}: {
  org: AdminOrg
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { settlementCurrencies, currencies, registry } = useCurrencies()
  const [name, setName] = useState(org.name)
  const [settlementCurrency, setSettlementCurrency] = useState(
    org.settlement_currency
  )
  const [customerGroupId, setCustomerGroupId] = useState(
    org.customer_group_id ?? ''
  )
  const [minBalance, setMinBalance] = useState(
    atomsToDecimal(org.min_balance_atoms, org.settlement_currency, { registry })
  )
  const [maxConcurrency, setMaxConcurrency] = useState(
    String(org.max_concurrency)
  )
  const [disabled, setDisabled] = useState(org.disabled)
  const [error, setError] = useState<string | null>(null)

  const currencyOptions = useMemo(() => {
    const hasCurrent = settlementCurrencies.some(
      (item) => item.code === org.settlement_currency
    )
    if (hasCurrent) return settlementCurrencies
    const currentMeta = currencies.find(
      (item) => item.code === org.settlement_currency
    )
    return currentMeta
      ? [currentMeta, ...settlementCurrencies]
      : settlementCurrencies
  }, [settlementCurrencies, currencies, org.settlement_currency])

  const mutation = useMutation({
    mutationFn: () => {
      if (!name.trim()) throw new Error('请填写组织名称')
      if (
        !isValidCurrencyAmount(minBalance, settlementCurrency, {
          allowZero: true,
          allowNegative: true,
          registry,
        })
      ) {
        throw new Error(`最低余额阈值格式无效（${settlementCurrency}）`)
      }
      const conc = Number(maxConcurrency)
      if (!Number.isInteger(conc) || conc < 1 || conc > 100_000) {
        throw new Error('最大并发须为 1–100,000 整数')
      }
      const trimmedGroup = customerGroupId.trim()
      return opsApi.updateOrg(org.id, {
        name: name.trim(),
        ...(settlementCurrency !== org.settlement_currency
          ? { settlement_currency: settlementCurrency }
          : {}),
        customer_group_id: trimmedGroup ? trimmedGroup : null,
        min_balance_atoms: decimalToAtoms(minBalance, settlementCurrency, {
          allowZero: true,
          allowNegative: true,
          registry,
        }),
        max_concurrency: conc,
        disabled,
      })
    },
    onSuccess: () => {
      toast.success('组织配置已更新')
      void queryClient.invalidateQueries({ queryKey: ['admin-orgs'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>编辑组织：{org.name}</DialogTitle>
          <DialogDescription>
            零流水组织支持切换结算币种；已产生账务流水的组织将锁定结算币种（返回
            409 currency_locked）。
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='space-y-4'
        >
          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className='grid gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='eo-name'>组织名称</Label>
              <Input
                id='eo-name'
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='eo-currency'>结算币种</Label>
              <Select
                value={settlementCurrency}
                onValueChange={setSettlementCurrency}
              >
                <SelectTrigger id='eo-currency'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {currencyOptions.map((item) => (
                    <SelectItem key={item.code} value={item.code}>
                      {formatCurrencyOptionLabel(item)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className='grid gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='eo-min'>
                最低余额阈值（{currencyUnitLabel(settlementCurrency, registry)}
                ）
              </Label>
              <Input
                id='eo-min'
                value={minBalance}
                onChange={(event) => setMinBalance(event.target.value)}
                required
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='eo-conc'>最大并发数</Label>
              <Input
                id='eo-conc'
                type='number'
                value={maxConcurrency}
                onChange={(event) => setMaxConcurrency(event.target.value)}
                required
              />
            </div>
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='eo-group'>
              专属客户组 ID（customer_group_id，可选）
            </Label>
            <Input
              id='eo-group'
              value={customerGroupId}
              onChange={(event) => setCustomerGroupId(event.target.value)}
              placeholder='例如 vip-enterprise（留空表示不分组）'
              className='font-mono text-xs'
            />
          </div>
          <div className='flex items-center justify-between rounded-md border px-3 py-2'>
            <Label htmlFor='eo-disabled'>停用组织</Label>
            <Switch
              id='eo-disabled'
              checked={disabled}
              onCheckedChange={setDisabled}
            />
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '保存中…' : '保存'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function WalletAdjustDialog({
  org,
  onClose,
}: {
  org: AdminOrg
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const [delta, setDelta] = useState('')
  const [reason, setReason] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    createIdempotencyKey('wallet_adjust')
  )
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      if (
        !isValidCurrencyAmount(delta, org.settlement_currency, {
          allowNegative: true,
          registry,
        })
      ) {
        throw new Error(
          `调账金额格式无效（支持非零正负 ${org.settlement_currency}）`
        )
      }
      if (!reason.trim()) throw new Error('请填写调账原因')
      if (!idempotencyKey.trim()) throw new Error('请填写幂等键')
      return billingApi.adjustOrgWallet(org.id, {
        cash_delta_atoms: decimalToAtoms(delta, org.settlement_currency, {
          allowNegative: true,
          registry,
        }),
        reason: reason.trim(),
        idempotency_key: idempotencyKey.trim(),
      })
    },
    onSuccess: () => {
      toast.success('钱包现金调账已生效并写入审计日志')
      void queryClient.invalidateQueries({ queryKey: ['admin-orgs'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>钱包现金调账（Adjust）</DialogTitle>
          <DialogDescription>
            组织：{org.name} · 结算币种：{org.settlement_currency}
            （正数增加现金，负数扣减现金）
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='space-y-4'
        >
          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className='grid gap-1.5'>
            <Label htmlFor='wa-delta'>
              现金变动额（{currencyUnitLabel(org.settlement_currency, registry)}
              ，支持负值）
            </Label>
            <Input
              id='wa-delta'
              value={delta}
              onChange={(event) => setDelta(event.target.value)}
              placeholder='例如 50.00 或 -10.50'
              required
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='wa-reason'>调账原因</Label>
            <Input
              id='wa-reason'
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder='线下对公转账入账 / 异常费用冲正'
              required
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='wa-idem'>幂等键</Label>
            <Input
              id='wa-idem'
              value={idempotencyKey}
              onChange={(event) => setIdempotencyKey(event.target.value)}
              className='font-mono text-xs'
              required
            />
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '提交中…' : '确认调账'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function WalletGrantDialog({
  org,
  onClose,
}: {
  org: AdminOrg
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const [amount, setAmount] = useState('')
  const [expiresAt, setExpiresAt] = useState('')
  const [reason, setReason] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    createIdempotencyKey('wallet_grant')
  )
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      if (
        !isValidCurrencyAmount(amount, org.settlement_currency, { registry })
      ) {
        throw new Error(`赠金额度格式无效（正数 ${org.settlement_currency}）`)
      }
      if (!reason.trim()) throw new Error('请填写发放原因')
      if (!idempotencyKey.trim()) throw new Error('请填写幂等键')
      const expiresIso = expiresAt ? localInputToIso(expiresAt) : null
      return billingApi.grantOrgWallet(org.id, {
        amount_atoms: decimalToAtoms(amount, org.settlement_currency, {
          registry,
        }),
        expires_at: expiresIso ?? null,
        reason: reason.trim(),
        idempotency_key: idempotencyKey.trim(),
      })
    },
    onSuccess: () => {
      toast.success('管理员赠金已发放')
      void queryClient.invalidateQueries({ queryKey: ['admin-orgs'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>发放管理员赠金（Grant）</DialogTitle>
          <DialogDescription>
            组织：{org.name} · 结算币种：{org.settlement_currency}
            （赠金优先消耗，支持设置有效期）
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='space-y-4'
        >
          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className='grid gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='wg-amount'>
                赠金额度（{currencyUnitLabel(org.settlement_currency, registry)}
                ）
              </Label>
              <Input
                id='wg-amount'
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                placeholder='例如 100'
                required
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='wg-exp'>到期时间（可选）</Label>
              <Input
                id='wg-exp'
                type='datetime-local'
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
              />
            </div>
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='wg-reason'>发放原因</Label>
            <Input
              id='wg-reason'
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder='大客户试点额度 / 活动赠金'
              required
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='wg-idem'>幂等键</Label>
            <Input
              id='wg-idem'
              value={idempotencyKey}
              onChange={(event) => setIdempotencyKey(event.target.value)}
              className='font-mono text-xs'
              required
            />
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '发放中…' : '确认发放'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function OrgsPage() {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const [search, setSearch] = useState('')
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<AdminOrg | null>(null)
  const [adjusting, setAdjusting] = useState<AdminOrg | null>(null)
  const [granting, setGranting] = useState<AdminOrg | null>(null)
  const [allocationsOrg, setAllocationsOrg] = useState<AdminOrg | null>(null)

  const orgsQuery = useQuery({
    queryKey: ['admin-orgs'],
    queryFn: () => opsApi.listOrgs({ limit: 100 }),
  })

  const toggleMutation = useMutation({
    mutationFn: ({ id, disabled }: { id: string; disabled: boolean }) =>
      opsApi.updateOrg(id, { disabled }),
    onSuccess: () => {
      toast.success('组织状态已更新')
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
          onChange={(event) => setSearch(event.target.value)}
          placeholder='按组织名称、slug 或 UUID 筛选…'
          className='max-w-sm'
        />
      </div>

      <QueryContent query={orgsQuery}>
        {({ items }) => {
          const term = search.trim().toLowerCase()
          const filtered = term
            ? items.filter(
                (org) =>
                  org.name.toLowerCase().includes(term) ||
                  org.slug.toLowerCase().includes(term) ||
                  org.id.toLowerCase().includes(term)
              )
            : items

          if (filtered.length === 0) {
            return (
              <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
                暂无匹配的组织记录。
              </div>
            )
          }

          return (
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
                  {filtered.map((org) => (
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
                          <Badge variant='destructive' className='text-[11px]'>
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
                              toggleMutation.mutate({
                                id: org.id,
                                disabled: !enabled,
                              })
                            }
                          />
                          <StatusBadge domain='disabled' value={org.disabled} />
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
          )
        }}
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

      <OrgAllocationsSheet
        org={allocationsOrg}
        onClose={() => setAllocationsOrg(null)}
      />
    </PageLayout>
  )
}
