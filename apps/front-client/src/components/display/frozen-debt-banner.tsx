import { Amount } from '@gateway/console-ui/display/amount'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { AlertTriangle } from 'lucide-react'
import { type ClientWallet } from '@/api/billing'

type FrozenDebtBannerProps = {
  wallet:
    | Pick<ClientWallet, 'frozen_debt' | 'debt_atoms' | 'currency'>
    | null
    | undefined
  onTopUp?: () => void
  topUpHref?: string
}

export function FrozenDebtBanner({
  wallet,
  onTopUp,
  topUpHref = '/billing?tab=topup',
}: FrozenDebtBannerProps) {
  if (!wallet?.frozen_debt) return null

  return (
    <Alert
      variant='destructive'
      data-testid='frozen-debt-banner'
      className='mb-4'
    >
      <AlertTriangle className='size-4' />
      <AlertTitle className='font-semibold'>
        账户欠款冻结：推理服务已暂停
      </AlertTitle>
      <AlertDescription className='mt-1 flex flex-wrap items-center justify-between gap-3'>
        <span className='text-sm'>
          当前现金欠款为{' '}
          <strong className='font-mono'>
            <Amount atoms={wallet.debt_atoms} currency={wallet.currency} />
          </strong>
          。请立即充值使现金余额恢复至 0 或以上，系统将自动解冻推理服务。
        </span>
        {onTopUp ? (
          <Button size='sm' variant='destructive' onClick={onTopUp}>
            前往充值解冻
          </Button>
        ) : (
          <Button size='sm' variant='destructive' asChild>
            <a href={topUpHref}>前往充值解冻</a>
          </Button>
        )}
      </AlertDescription>
    </Alert>
  )
}
