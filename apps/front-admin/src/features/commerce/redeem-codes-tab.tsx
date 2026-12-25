import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { ConfirmDialog } from '@gateway/console-ui/chrome/confirm-dialog'
import { Amount } from '@gateway/console-ui/display/amount'
import { ProgressBar } from '@gateway/console-ui/display/progress-bar'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { formatCurrencyAtoms } from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { QueryContent } from '@gateway/console-ui/page/query-content'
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
import { Ban, Copy, KeyRound, Plus, Users, X } from 'lucide-react'
import { toast } from 'sonner'
import { type CreateRedeemCodeResult, type RedeemCode } from '@/api/billing'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'
import { RedeemCodeClaimsDialog } from './redeem-code-claims-dialog'

async function copyPlaintextCode(code: string) {
  try {
    await navigator.clipboard.writeText(code)
    toast.success('兑换码明文已复制')
  } catch {
    toast.error('复制失败，请手动选中复制')
  }
}

export function RedeemCodesTab({
  createdCode,
  onDismissCreatedCode,
  onOpenCreateDialog,
}: {
  createdCode: CreateRedeemCodeResult | null
  onDismissCreatedCode: () => void
  onOpenCreateDialog: () => void
}) {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const [claimsTarget, setClaimsTarget] = useState<RedeemCode | null>(null)
  const [expiringCode, setExpiringCode] = useState<RedeemCode | null>(null)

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

  return (
    <div className='space-y-4'>
      {createdCode && (
        <div className='flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-4 py-2.5 text-[12.5px] text-[var(--status-warning)]'>
          <div className='flex min-w-0 flex-wrap items-center gap-2.5'>
            <KeyRound aria-hidden='true' className='size-4 shrink-0' />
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
              onClick={onDismissCreatedCode}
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
              <Button type='button' size='sm' onClick={onOpenCreateDialog}>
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
                  <TableHead className='w-px text-right'>操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => {
                  const isExpired = Boolean(
                    item.expires_at &&
                    Date.parse(item.expires_at) <= codesQuery.dataUpdatedAt
                  )
                  const isExhausted =
                    item.max_uses > 0 && item.used_count >= item.max_uses
                  const inactive = isExpired || isExhausted
                  const percent =
                    item.max_uses > 0
                      ? Math.round((item.used_count / item.max_uses) * 100)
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
                              inactive && 'text-[var(--text-secondary)]'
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
                                  Math.max(0, Math.min(100, percent)) * 10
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
    </div>
  )
}
