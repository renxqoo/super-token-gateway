import { useQuery } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { type RedeemCode } from '@/api/billing'
import { formatDateTime } from '@/lib/datetime'
import { useCurrencies } from '@/hooks/use-currencies'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Amount } from '@/components/display/amount'
import { QueryContent } from '@/components/page/query-content'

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

  return (
    <Dialog
      open={Boolean(redeemCode)}
      onOpenChange={(open) => !open && onClose()}
    >
      <DialogContent className='sm:max-w-2xl'>
        <DialogHeader>
          <DialogTitle>
            兑换码领取明细：{redeemCode?.code_prefix}***
          </DialogTitle>
          <DialogDescription>
            已核销 {redeemCode?.used_count ?? 0} / {redeemCode?.max_uses ?? 0}{' '}
            次（每个组织限领一次）。
          </DialogDescription>
        </DialogHeader>
        <QueryContent query={claimsQuery}>
          {({ items }) =>
            items.length === 0 ? (
              <p className='rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground'>
                该兑换码尚未被任何组织领取。
              </p>
            ) : (
              <div className='max-h-96 overflow-auto rounded-md border'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>领取组织</TableHead>
                      <TableHead className='text-right'>发放面值</TableHead>
                      <TableHead className='text-right'>赠金剩余</TableHead>
                      <TableHead>领取时间</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((claim) => (
                      <TableRow
                        key={`${claim.code_id}:${claim.organization_id}`}
                      >
                        <TableCell className='text-xs'>
                          <div className='font-medium'>
                            {claim.organization_name}
                          </div>
                          <div className='font-mono text-muted-foreground'>
                            {claim.organization_slug}
                          </div>
                        </TableCell>
                        <TableCell className='text-right font-mono text-xs'>
                          <Amount
                            atoms={claim.grant_atoms}
                            currency={claim.currency}
                            registry={registry}
                          />
                        </TableCell>
                        <TableCell className='text-right font-mono text-xs text-muted-foreground'>
                          <Amount
                            atoms={claim.remaining_atoms}
                            currency={claim.currency}
                            registry={registry}
                          />
                        </TableCell>
                        <TableCell className='text-xs text-muted-foreground'>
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
      </DialogContent>
    </Dialog>
  )
}
