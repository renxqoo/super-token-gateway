import { useQuery } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import {
  formatCurrencyAtoms,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { EmptyState } from '@gateway/console-ui/page/empty-state'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@gateway/console-ui/ui/dialog'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { Download } from 'lucide-react'
import { toast } from 'sonner'
import { type RedeemCode, type RedeemCodeClaim } from '@/api/billing'
import { useCurrencies } from '@/hooks/use-currencies'

function escapeCsvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return `"${safe.replaceAll('"', '""')}"`
}

function downloadClaimsCsv(
  prefix: string,
  items: readonly RedeemCodeClaim[],
  registry: CurrencyRegistry
) {
  const header = [
    'organization_name',
    'organization_slug',
    'organization_id',
    'currency',
    'grant_amount',
    'remaining_amount',
    'claimed_at',
  ]
  const rows = items.map((claim) =>
    [
      claim.organization_name,
      claim.organization_slug,
      claim.organization_id,
      claim.currency,
      formatCurrencyAtoms(claim.grant_atoms, claim.currency, { registry }),
      formatCurrencyAtoms(claim.remaining_atoms, claim.currency, { registry }),
      claim.claimed_at,
    ]
      .map(escapeCsvCell)
      .join(',')
  )
  const csv = [header.join(','), ...rows].join('\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `redeem-claims-${prefix.toLowerCase()}.csv`
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
  toast.success('领取明细 CSV 已导出')
}

function remainingToneClass(
  remainingAtoms: string,
  grantAtoms: string
): string {
  const remaining = BigInt(remainingAtoms)
  if (remaining <= 0n) return 'text-[var(--text-muted)]'
  const grant = BigInt(grantAtoms)
  if (grant > 0n && remaining * 100n < grant * 30n) {
    return 'text-[var(--status-warning)]'
  }
  return 'text-[var(--status-success)]'
}

export function RedeemCodeClaimsDialog({
  redeemCode,
  onClose,
}: {
  redeemCode: RedeemCode | null
  onClose: () => void
}) {
  const { registry } = useCurrencies()
  const claimsQuery = useQuery({
    queryKey: ['admin-redeem-code-claims', redeemCode?.id],
    queryFn: () => billingApi.listRedeemCodeClaims(redeemCode!.id),
    enabled: Boolean(redeemCode),
  })

  const claimItems = claimsQuery.data?.items ?? []

  return (
    <Dialog
      open={Boolean(redeemCode)}
      onOpenChange={(open) => !open && onClose()}
    >
      <DialogContent className='gap-0 overflow-hidden p-0 sm:max-w-[580px]'>
        <DialogHeader className='border-b border-[var(--border-subtle)] px-6 py-4'>
          <DialogTitle className='text-[15px] font-semibold'>
            兑换码领取明细：
            <span className='font-mono-tabular text-[var(--brand-text)]'>
              {redeemCode?.code_prefix}***
            </span>
          </DialogTitle>
          <DialogDescription>
            已核销{' '}
            <span className='font-mono-tabular font-semibold text-[var(--text-primary)]'>
              {redeemCode?.used_count ?? 0} / {redeemCode?.max_uses ?? 0}
            </span>{' '}
            次（每个组织限领一次）
          </DialogDescription>
        </DialogHeader>

        <div className='px-6 py-5'>
          <QueryContent query={claimsQuery}>
            {({ items }) =>
              items.length === 0 ? (
                <EmptyState
                  title='暂无领取记录'
                  description='该兑换码尚未被任何组织领取。'
                />
              ) : (
                <div className='max-h-96 overflow-auto rounded-xl border border-[var(--border-subtle)]'>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>领取组织</TableHead>
                        <TableHead className='text-right'>发放面值</TableHead>
                        <TableHead className='text-right'>赠金剩余</TableHead>
                        <TableHead className='text-right'>领取时间</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {items.map((claim) => (
                        <TableRow
                          key={`${claim.code_id}:${claim.organization_id}`}
                        >
                          <TableCell className='space-y-0.5'>
                            <div className='text-[12.5px] font-medium text-[var(--text-primary)]'>
                              {claim.organization_name}
                            </div>
                            <div className='font-mono-tabular text-[11px] text-[var(--text-muted)]'>
                              {claim.organization_slug}
                            </div>
                          </TableCell>
                          <TableCell className='text-right text-[12.5px] font-semibold'>
                            <Amount
                              atoms={claim.grant_atoms}
                              currency={claim.currency}
                              registry={registry}
                            />
                          </TableCell>
                          <TableCell
                            className={cn(
                              'text-right text-[12.5px] font-medium',
                              remainingToneClass(
                                claim.remaining_atoms,
                                claim.grant_atoms
                              )
                            )}
                          >
                            <Amount
                              atoms={claim.remaining_atoms}
                              currency={claim.currency}
                              registry={registry}
                            />
                          </TableCell>
                          <TableCell className='font-mono-tabular text-right text-[12px] whitespace-nowrap text-[var(--text-secondary)]'>
                            {formatDateTime(claim.claimed_at)}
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

        <DialogFooter className='border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-6 py-3.5 sm:items-center sm:justify-between'>
          <span className='font-mono-tabular text-[12px] text-[var(--text-muted)]'>
            共 {claimItems.length} 条领取记录
          </span>
          <div className='flex items-center justify-end gap-2'>
            {redeemCode && claimItems.length > 0 && (
              <Button
                type='button'
                size='sm'
                variant='outline'
                onClick={() =>
                  downloadClaimsCsv(
                    redeemCode.code_prefix,
                    claimItems,
                    registry
                  )
                }
              >
                <Download className='size-3.5' />
                导出 CSV
              </Button>
            )}
            <Button type='button' variant='outline' onClick={onClose}>
              关闭
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
