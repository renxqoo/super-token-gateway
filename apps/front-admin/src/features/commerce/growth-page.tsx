import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { Ban, Copy, KeyRound, Plus, Users, X } from 'lucide-react'
import { toast } from 'sonner'
import { type CreateRedeemCodeResult, type RedeemCode } from '@/api/billing'
import { describeError } from '@/lib/api-error'
import { formatDateTime, localInputToIso } from '@/lib/datetime'
import {
  currencyUnitLabel,
  decimalToAtoms,
  formatCurrencyAtoms,
  formatCurrencyOptionLabel,
  isValidCurrencyAmount,
} from '@/lib/money'
import { cn } from '@/lib/utils'
import { uuidSchema } from '@/lib/validation'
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
import { ProgressBar } from '@/components/display/progress-bar'
import { StatusBadge } from '@/components/display/status-badge'
import { DataTableCard } from '@/components/page/data-table-card'
import { EmptyState } from '@/components/page/empty-state'
import { FilterToolbar } from '@/components/page/filter-toolbar'
import { QueryContent } from '@/components/page/query-content'
import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { RedeemCodeClaimsDialog } from './redeem-code-claims-dialog'

async function copyPlaintextCode(code: string) {
  try {
    await navigator.clipboard.writeText(code)
    toast.success('兑换码明文已复制')
  } catch {
    toast.error('复制失败，请手动选中复制')
  }
}

function CreateRedeemCodeDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean
  onClose: () => void
  onCreated: (created: CreateRedeemCodeResult) => void
}) {
  const queryClient = useQueryClient()
  const { settlementCurrencies, registry } = useCurrencies()
  const [customCode, setCustomCode] = useState('')
  const [currency, setCurrency] = useState<SettlementCurrency>('USD')
  const [amount, setAmount] = useState('10')
  const [maxUses, setMaxUses] = useState('1')
  const [expiresAt, setExpiresAt] = useState('')
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      if (!isValidCurrencyAmount(amount, currency, { registry })) {
        throw new Error(`赠金额度格式无效（${currency} 正数）`)
      }
      const uses = Number(maxUses)
      if (!Number.isInteger(uses) || uses < 1 || uses > 1_000_000) {
        throw new Error('最大兑换次数必须为正整数')
      }
      if (customCode.trim() && customCode.trim().length < 6) {
        throw new Error('自定义兑换码长度至少 6 位')
      }
      const expiresIso = expiresAt ? localInputToIso(expiresAt) : null
      return billingApi.createRedeemCode({
        ...(customCode.trim() ? { code: customCode.trim() } : {}),
        currency,
        grant_atoms: decimalToAtoms(amount, currency, { registry }),
        max_uses: uses,
        expires_at: expiresIso ?? null,
      })
    },
    onSuccess: ({ data }) => {
      toast.success('兑换码已创建')
      void queryClient.invalidateQueries({ queryKey: ['admin-redeem-codes'] })
      onCreated(data)
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='gap-0 overflow-hidden p-0 sm:max-w-[580px]'>
        <DialogHeader className='border-b border-[var(--border-subtle)] px-6 py-4'>
          <DialogTitle className='text-[15px] font-semibold'>
            新建兑换码
          </DialogTitle>
          <DialogDescription>
            完整兑换码明文仅在创建成功时展示一次，请妥善保存并分发。
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
        >
          <div className='space-y-4 px-6 py-5'>
            {error && (
              <Alert variant='destructive'>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            <div className='space-y-1.5'>
              <Label htmlFor='rc-code'>
                自定义兑换码（可选，留空自动生成）
              </Label>
              <Input
                id='rc-code'
                value={customCode}
                onChange={(event) => setCustomCode(event.target.value)}
                placeholder='STG-LAUNCH-2026'
                className='font-mono-tabular text-[12.5px]'
                spellCheck={false}
              />
            </div>

            <div className='grid gap-3.5 sm:grid-cols-[1.45fr_1fr_1fr]'>
              <div className='space-y-1.5'>
                <Label htmlFor='rc-currency'>币种</Label>
                <Select
                  value={currency}
                  onValueChange={(value) =>
                    setCurrency(value as SettlementCurrency)
                  }
                >
                  <SelectTrigger id='rc-currency' className='w-full'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {settlementCurrencies.map((item) => (
                      <SelectItem key={item.code} value={item.code}>
                        {formatCurrencyOptionLabel(item)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className='space-y-1.5'>
                <Label htmlFor='rc-amount'>
                  面值（{currencyUnitLabel(currency, registry)}）
                </Label>
                <Input
                  id='rc-amount'
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  className='font-mono-tabular text-[13px] font-semibold'
                  spellCheck={false}
                  required
                />
              </div>

              <div className='space-y-1.5'>
                <Label htmlFor='rc-uses'>最大可用次数</Label>
                <Input
                  id='rc-uses'
                  type='number'
                  min={1}
                  max={1_000_000}
                  value={maxUses}
                  onChange={(event) => setMaxUses(event.target.value)}
                  className='font-mono-tabular text-[13px] font-semibold'
                  required
                />
              </div>
            </div>

            <div className='space-y-1.5'>
              <Label htmlFor='rc-exp'>过期时间（可选）</Label>
              <Input
                id='rc-exp'
                type='datetime-local'
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
                className='font-mono-tabular text-[12.5px]'
              />
            </div>
          </div>

          <DialogFooter className='border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-6 py-3.5'>
            <Button
              type='button'
              variant='outline'
              disabled={mutation.isPending}
              onClick={onClose}
            >
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '创建中…' : '创建兑换码'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function GrowthPage() {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const [dialogOpen, setDialogOpen] = useState(false)
  const [createdCode, setCreatedCode] = useState<CreateRedeemCodeResult | null>(
    null
  )
  const [claimsTarget, setClaimsTarget] = useState<RedeemCode | null>(null)
  const [expiringCode, setExpiringCode] = useState<RedeemCode | null>(null)
  const [referrerFilter, setReferrerFilter] = useState('')

  const trimmedReferrer = referrerFilter.trim()
  const referrerValid =
    !trimmedReferrer || uuidSchema.safeParse(trimmedReferrer).success

  const codesQuery = useQuery({
    queryKey: ['admin-redeem-codes'],
    queryFn: () => billingApi.listRedeemCodes(),
  })

  const expireMutation = useMutation({
    mutationFn: (code: RedeemCode) => billingApi.expireRedeemCode(code.id),
    onSuccess: () => {
      toast.success('兑换码已立即失效，后续领取将被拒绝')
      setExpiringCode(null)
      void queryClient.invalidateQueries({ queryKey: ['admin-redeem-codes'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const referralsQuery = useQuery({
    queryKey: ['admin-referrals', trimmedReferrer],
    enabled: referrerValid,
    queryFn: () =>
      billingApi.listReferrals({
        limit: 100,
        ...(trimmedReferrer ? { referrer_org_id: trimmedReferrer } : {}),
      }),
  })

  const codesCount = codesQuery.data?.items.length
  const referralsCount = referralsQuery.data?.items.length

  return (
    <>
      <TabbedPageLayout
        title='兑换码与推广返佣'
        description='签发单次或多次赠金兑换码、审计领取明细，并追踪组织推广返佣与追回。'
        ariaLabel='兑换码与返佣视图'
        defaultTab='codes'
        actions={
          <Button type='button' onClick={() => setDialogOpen(true)}>
            <Plus className='size-4' />
            新建兑换码
          </Button>
        }
        tabs={[
          {
            value: 'codes',
            label: '兑换码管理',
            badge:
              codesCount !== undefined ? (
                <span
                  aria-hidden='true'
                  className='font-mono-tabular rounded-full bg-[var(--brand-soft)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--brand-on-soft)]'
                >
                  {codesCount}
                </span>
              ) : undefined,
            content: (
              <div className='space-y-4'>
                {createdCode && (
                  <div className='flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-4 py-2.5 text-[12.5px] text-[var(--status-warning)]'>
                    <div className='flex min-w-0 flex-wrap items-center gap-2.5'>
                      <KeyRound
                        aria-hidden='true'
                        className='size-4 shrink-0'
                      />
                      <span className='font-semibold'>
                        新兑换码已生成（仅展示一次，请立即复制保存）：
                      </span>
                      <span className='font-mono-tabular rounded-md border border-[var(--status-warning-border)] bg-[var(--bg-surface)] px-2 py-0.5 font-bold text-[var(--text-primary)]'>
                        {createdCode.code}
                      </span>
                      <span aria-hidden='true' className='opacity-50'>
                        ·
                      </span>
                      <span className='font-mono-tabular font-medium'>
                        面值{' '}
                        {formatCurrencyAtoms(
                          createdCode.redeem_code.grant_atoms,
                          createdCode.redeem_code.currency,
                          { registry }
                        )}
                      </span>
                      <span aria-hidden='true' className='opacity-50'>
                        ·
                      </span>
                      <span className='font-mono-tabular font-medium'>
                        最大可用 {createdCode.redeem_code.max_uses} 次
                      </span>
                    </div>
                    <div className='flex shrink-0 items-center gap-1.5'>
                      <Button
                        type='button'
                        size='sm'
                        variant='outline'
                        className='h-7 border-[var(--status-warning-border)] bg-[var(--bg-surface)] text-[var(--status-warning)] hover:bg-[var(--status-warning-bg)] hover:text-[var(--status-warning)]'
                        onClick={() => void copyPlaintextCode(createdCode.code)}
                      >
                        <Copy className='size-3.5' />
                        复制
                      </Button>
                      <Button
                        type='button'
                        size='icon'
                        variant='outline'
                        aria-label='收起一次性兑换码提示'
                        className='size-7 border-[var(--status-warning-border)] bg-[var(--bg-surface)] text-[var(--status-warning)] hover:bg-[var(--status-warning-bg)] hover:text-[var(--status-warning)]'
                        onClick={() => setCreatedCode(null)}
                      >
                        <X className='size-3.5' />
                      </Button>
                    </div>
                  </div>
                )}

                <QueryContent query={codesQuery}>
                  {({ items }) => (
                    <DataTableCard
                      isEmpty={items.length === 0}
                      emptyTitle='暂无兑换码记录'
                      emptyDescription='点击右上角「新建兑换码」签发面向组织的赠金兑换码。'
                      emptyAction={
                        <Button
                          type='button'
                          size='sm'
                          onClick={() => setDialogOpen(true)}
                        >
                          <Plus className='size-4' />
                          新建兑换码
                        </Button>
                      }
                      countLabel={`共 ${items.length} 条兑换码`}
                    >
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>前缀</TableHead>
                            <TableHead>币种 / 面值</TableHead>
                            <TableHead className='w-60'>使用进度</TableHead>
                            <TableHead>过期时间</TableHead>
                            <TableHead>创建时间</TableHead>
                            <TableHead className='w-px text-right'>
                              操作
                            </TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {items.map((item) => {
                            const isExpired = Boolean(
                              item.expires_at &&
                              Date.parse(item.expires_at) <=
                                codesQuery.dataUpdatedAt
                            )
                            const isExhausted =
                              item.max_uses > 0 &&
                              item.used_count >= item.max_uses
                            const inactive = isExpired || isExhausted
                            const percent =
                              item.max_uses > 0
                                ? Math.round(
                                    (item.used_count / item.max_uses) * 100
                                  )
                                : 0
                            const progressTone =
                              percent >= 80
                                ? 'warning'
                                : percent >= 50
                                  ? 'brand'
                                  : 'success'
                            const isSelected = claimsTarget?.id === item.id
                            return (
                              <TableRow
                                key={item.id}
                                data-state={isSelected ? 'selected' : undefined}
                              >
                                <TableCell>
                                  <span
                                    className={cn(
                                      'font-mono-tabular text-[12.5px] font-semibold',
                                      isSelected
                                        ? 'text-[var(--brand-on-soft)]'
                                        : inactive
                                          ? 'text-[var(--text-muted)]'
                                          : 'text-[var(--text-primary)]'
                                    )}
                                  >
                                    {item.code_prefix}***
                                  </span>
                                </TableCell>

                                <TableCell>
                                  <div className='flex items-center gap-2'>
                                    <Amount
                                      atoms={item.grant_atoms}
                                      currency={item.currency}
                                      registry={registry}
                                      className={cn(
                                        'text-[13px] font-semibold',
                                        inactive &&
                                          'text-[var(--text-secondary)]'
                                      )}
                                    />
                                    <Badge
                                      variant='outline'
                                      className='font-mono-tabular text-[11px]'
                                    >
                                      {item.currency}
                                    </Badge>
                                  </div>
                                </TableCell>

                                <TableCell>
                                  <div className='flex items-center gap-3'>
                                    {inactive ? (
                                      <div
                                        role='progressbar'
                                        aria-valuemin={0}
                                        aria-valuemax={100}
                                        aria-valuenow={
                                          Math.round(
                                            Math.max(
                                              0,
                                              Math.min(100, percent)
                                            ) * 10
                                          ) / 10
                                        }
                                        className='h-2 flex-1 overflow-hidden rounded-full bg-[var(--bg-surface-muted)]'
                                      >
                                        <div
                                          className='h-full rounded-full bg-[var(--chart-series-neutral)] transition-all'
                                          style={{
                                            width: `${Math.max(0, Math.min(100, percent))}%`,
                                          }}
                                        />
                                      </div>
                                    ) : (
                                      <ProgressBar
                                        percent={percent}
                                        tone={progressTone}
                                        heightClassName='h-2'
                                        className='flex-1'
                                      />
                                    )}
                                    <span
                                      className={cn(
                                        'font-mono-tabular shrink-0 text-[12px] font-medium whitespace-nowrap',
                                        inactive
                                          ? 'text-[var(--text-muted)]'
                                          : 'text-[var(--text-secondary)]'
                                      )}
                                    >
                                      {item.used_count} / {item.max_uses}
                                    </span>
                                  </div>
                                </TableCell>

                                <TableCell
                                  className={cn(
                                    'font-mono-tabular text-[12.5px] whitespace-nowrap',
                                    inactive
                                      ? 'text-[var(--text-muted)]'
                                      : 'text-[var(--text-secondary)]'
                                  )}
                                >
                                  {item.expires_at
                                    ? formatDateTime(item.expires_at)
                                    : '永不过期'}
                                </TableCell>

                                <TableCell className='font-mono-tabular text-[12.5px] whitespace-nowrap text-[var(--text-muted)]'>
                                  {formatDateTime(item.created_at)}
                                </TableCell>

                                <TableCell className='w-px text-right whitespace-nowrap'>
                                  <div className='inline-flex items-center justify-end gap-1'>
                                    <Button
                                      type='button'
                                      size='sm'
                                      variant='ghost'
                                      className='font-medium text-[var(--brand-text)] hover:bg-[var(--brand-soft)] hover:text-[var(--brand-on-soft)]'
                                      onClick={() => setClaimsTarget(item)}
                                    >
                                      <Users className='size-3.5' />
                                      领取明细
                                    </Button>
                                    {isExpired ? (
                                      <span className='px-2 text-[12px] text-[var(--text-muted)]'>
                                        已过期
                                      </span>
                                    ) : isExhausted ? (
                                      <span className='px-2 text-[12px] text-[var(--text-muted)]'>
                                        已耗尽
                                      </span>
                                    ) : (
                                      <Button
                                        type='button'
                                        size='sm'
                                        variant='ghost'
                                        className='font-medium text-[var(--status-danger)] hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)]'
                                        onClick={() => setExpiringCode(item)}
                                      >
                                        <Ban className='size-3.5' />
                                        立即失效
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
              </div>
            ),
          },
          {
            value: 'referrals',
            label: '推广返佣记录',
            badge:
              referralsCount !== undefined ? (
                <span
                  aria-hidden='true'
                  className='font-mono-tabular rounded-full bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]'
                >
                  {referralsCount}
                </span>
              ) : undefined,
            content: (
              <div className='space-y-4'>
                <FilterToolbar>
                  <Input
                    value={referrerFilter}
                    onChange={(event) => setReferrerFilter(event.target.value)}
                    placeholder='按推荐人组织 UUID 筛选…'
                    aria-label='按推荐人组织 UUID 筛选'
                    className='font-mono-tabular w-72 text-[12.5px]'
                    spellCheck={false}
                  />
                  {!referrerValid && (
                    <span className='text-[12px] font-medium text-[var(--status-danger)]'>
                      请输入完整有效的组织 UUID
                    </span>
                  )}
                </FilterToolbar>

                {!referrerValid ? (
                  <EmptyState
                    title='组织 UUID 格式无效'
                    description='请修正无效的组织 UUID 筛选条件后再查询返佣记录。'
                  />
                ) : (
                  <QueryContent query={referralsQuery}>
                    {({ items }) => (
                      <DataTableCard
                        isEmpty={items.length === 0}
                        emptyTitle='暂无返佣发放记录'
                        emptyDescription='当前筛选条件下未找到组织推广返佣或追回流水。'
                        countLabel={`共 ${items.length} 条返佣记录`}
                      >
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>推荐组织</TableHead>
                              <TableHead>受邀组织</TableHead>
                              <TableHead>触发类型</TableHead>
                              <TableHead className='text-right'>
                                奖励金额
                              </TableHead>
                              <TableHead className='text-right'>
                                已追回
                              </TableHead>
                              <TableHead className='text-right'>时间</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {items.map((reward) => {
                              const clawedBack =
                                BigInt(reward.clawed_back_atoms) > 0n
                              return (
                                <TableRow key={reward.id}>
                                  <TableCell>
                                    <CopyableText
                                      value={reward.referrer_org_id}
                                    />
                                  </TableCell>
                                  <TableCell>
                                    <CopyableText
                                      value={reward.referee_org_id}
                                    />
                                  </TableCell>
                                  <TableCell>
                                    <StatusBadge
                                      domain='referralTrigger'
                                      value={reward.trigger_type}
                                      dot
                                    />
                                  </TableCell>
                                  <TableCell className='text-right'>
                                    <Amount
                                      atoms={reward.reward_atoms}
                                      currency={reward.currency}
                                      registry={registry}
                                      className='font-semibold text-[var(--status-success)]'
                                    />
                                  </TableCell>
                                  <TableCell className='text-right'>
                                    <Amount
                                      atoms={reward.clawed_back_atoms}
                                      currency={reward.currency}
                                      registry={registry}
                                      className={
                                        clawedBack
                                          ? 'font-medium text-[var(--status-danger)]'
                                          : 'text-[var(--text-muted)]'
                                      }
                                    />
                                  </TableCell>
                                  <TableCell className='font-mono-tabular text-right text-[12.5px] whitespace-nowrap text-[var(--text-muted)]'>
                                    {formatDateTime(reward.created_at)}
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
              </div>
            ),
          },
        ]}
      />

      {dialogOpen && (
        <CreateRedeemCodeDialog
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          onCreated={setCreatedCode}
        />
      )}

      <RedeemCodeClaimsDialog
        redeemCode={claimsTarget}
        onClose={() => setClaimsTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(expiringCode)}
        onOpenChange={(open) => !open && setExpiringCode(null)}
        title='立即失效兑换码'
        desc={
          expiringCode
            ? `确认立即将前缀为「${expiringCode.code_prefix}***」的兑换码设为已过期吗？已发放赠金不受影响，但任何组织将无法再领取此兑换码。`
            : ''
        }
        cancelBtnText='取消'
        confirmText='确认失效'
        destructive
        isLoading={expireMutation.isPending}
        handleConfirm={() =>
          expiringCode && expireMutation.mutate(expiringCode)
        }
      />
    </>
  )
}
