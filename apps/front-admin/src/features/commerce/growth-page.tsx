import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { Ban, Gift, Plus, Users } from 'lucide-react'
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
import { uuidSchema } from '@/lib/validation'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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
import { StatusBadge } from '@/components/display/status-badge'
import { QueryContent } from '@/components/page/query-content'
import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { RedeemCodeClaimsDialog } from './redeem-code-claims-dialog'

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
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>新建兑换码</DialogTitle>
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
          className='space-y-4'
        >
          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className='grid gap-1.5'>
            <Label htmlFor='rc-code'>自定义兑换码（可选，留空自动生成）</Label>
            <Input
              id='rc-code'
              value={customCode}
              onChange={(event) => setCustomCode(event.target.value)}
              placeholder='LAUNCH2026'
            />
          </div>
          <div className='grid gap-4 sm:grid-cols-3'>
            <div className='grid gap-1.5'>
              <Label htmlFor='rc-currency'>币种</Label>
              <Select
                value={currency}
                onValueChange={(value) =>
                  setCurrency(value as SettlementCurrency)
                }
              >
                <SelectTrigger id='rc-currency'>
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
            <div className='grid gap-1.5'>
              <Label htmlFor='rc-amount'>
                面值（{currencyUnitLabel(currency, registry)}）
              </Label>
              <Input
                id='rc-amount'
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                required
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='rc-uses'>最大可用次数</Label>
              <Input
                id='rc-uses'
                type='number'
                value={maxUses}
                onChange={(event) => setMaxUses(event.target.value)}
                required
              />
            </div>
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='rc-exp'>过期时间（可选）</Label>
            <Input
              id='rc-exp'
              type='datetime-local'
              value={expiresAt}
              onChange={(event) => setExpiresAt(event.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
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

  return (
    <>
      <TabbedPageLayout
        title='兑换码与推广返佣'
        description='发行一次性/多用兑换码并追踪组织邀请返佣及退款追回明细。'
        defaultTab='codes'
        tabs={[
          {
            value: 'codes',
            label: '兑换码管理',
            content: (
              <div className='space-y-4'>
                <div className='flex justify-end'>
                  <Button onClick={() => setDialogOpen(true)}>
                    <Plus className='size-4' /> 新建兑换码
                  </Button>
                </div>

                {createdCode && (
                  <Alert>
                    <Gift className='size-4' />
                    <AlertTitle>
                      新兑换码已生成（仅展示一次，请立即复制保存）
                    </AlertTitle>
                    <AlertDescription className='mt-2 flex flex-wrap items-center gap-3'>
                      <CopyableText
                        value={createdCode.code}
                        className='max-w-full rounded border bg-background px-2 py-1 font-mono text-sm font-semibold'
                      />
                      <span className='text-xs text-muted-foreground'>
                        面值：
                        {formatCurrencyAtoms(
                          createdCode.redeem_code.grant_atoms,
                          createdCode.redeem_code.currency,
                          { registry }
                        )}{' '}
                        · 上限 {createdCode.redeem_code.max_uses} 次
                      </span>
                    </AlertDescription>
                  </Alert>
                )}

                <QueryContent query={codesQuery}>
                  {({ items }) =>
                    items.length === 0 ? (
                      <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
                        暂无兑换码记录。
                      </div>
                    ) : (
                      <div className='overflow-x-auto rounded-md border'>
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>前缀</TableHead>
                              <TableHead>币种</TableHead>
                              <TableHead>面值</TableHead>
                              <TableHead>使用进度</TableHead>
                              <TableHead>过期时间</TableHead>
                              <TableHead>创建时间</TableHead>
                              <TableHead className='text-right'>操作</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {items.map((item) => (
                              <TableRow key={item.id}>
                                <TableCell className='font-mono text-xs font-medium'>
                                  {item.code_prefix}***
                                </TableCell>
                                <TableCell>
                                  <StatusBadge
                                    domain='currency'
                                    value={item.currency}
                                  />
                                </TableCell>
                                <TableCell>
                                  <Amount
                                    atoms={item.grant_atoms}
                                    currency={item.currency}
                                  />
                                </TableCell>
                                <TableCell className='tabular-nums'>
                                  {item.used_count} / {item.max_uses}
                                </TableCell>
                                <TableCell className='text-xs text-muted-foreground'>
                                  {item.expires_at
                                    ? formatDateTime(item.expires_at)
                                    : '永不过期'}
                                </TableCell>
                                <TableCell className='text-xs text-muted-foreground'>
                                  {formatDateTime(item.created_at)}
                                </TableCell>
                                <TableCell className='text-right'>
                                  <div className='inline-flex items-center gap-1'>
                                    <Button
                                      type='button'
                                      size='sm'
                                      variant='outline'
                                      onClick={() => setClaimsTarget(item)}
                                    >
                                      <Users className='size-3.5' /> 领取明细
                                    </Button>
                                    {!(
                                      item.expires_at &&
                                      Date.parse(item.expires_at) <=
                                        codesQuery.dataUpdatedAt
                                    ) && (
                                      <Button
                                        type='button'
                                        size='sm'
                                        variant='destructive'
                                        onClick={() => setExpiringCode(item)}
                                      >
                                        <Ban className='size-3.5' /> 立即失效
                                      </Button>
                                    )}
                                  </div>
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    )
                  }
                </QueryContent>
              </div>
            ),
          },
          {
            value: 'referrals',
            label: '推广返佣记录',
            content: (
              <div className='space-y-4'>
                <div className='flex flex-wrap items-center gap-3'>
                  <Input
                    value={referrerFilter}
                    onChange={(event) => setReferrerFilter(event.target.value)}
                    placeholder='按推荐人组织 UUID 筛选…'
                    className='max-w-sm font-mono text-xs'
                  />
                  {!referrerValid && (
                    <span className='text-xs text-destructive'>
                      请输入完整有效的组织 UUID
                    </span>
                  )}
                </div>

                {!referrerValid ? (
                  <div className='rounded-lg border border-dashed p-8 text-center text-sm text-destructive'>
                    请修正无效的组织 UUID 筛选条件后再查询返佣记录。
                  </div>
                ) : (
                  <QueryContent query={referralsQuery}>
                    {({ items }) =>
                      items.length === 0 ? (
                        <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
                          暂无返佣发放记录。
                        </div>
                      ) : (
                        <div className='overflow-x-auto rounded-md border'>
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead>推荐组织</TableHead>
                                <TableHead>受邀组织</TableHead>
                                <TableHead>触发类型</TableHead>
                                <TableHead>奖励金额</TableHead>
                                <TableHead>已追回</TableHead>
                                <TableHead>时间</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {items.map((reward) => (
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
                                    />
                                  </TableCell>
                                  <TableCell>
                                    <Amount
                                      atoms={reward.reward_atoms}
                                      currency={reward.currency}
                                    />
                                  </TableCell>
                                  <TableCell>
                                    <Amount
                                      atoms={reward.clawed_back_atoms}
                                      currency={reward.currency}
                                    />
                                  </TableCell>
                                  <TableCell className='text-xs text-muted-foreground'>
                                    {formatDateTime(reward.created_at)}
                                  </TableCell>
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table>
                        </div>
                      )
                    }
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
