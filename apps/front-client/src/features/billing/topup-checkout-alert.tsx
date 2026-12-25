import { Amount } from '@gateway/console-ui/display/amount'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { formatFxRateSnapshot } from '@gateway/console-ui/lib/money'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { ExternalLink } from 'lucide-react'
import { type PaymentOrder } from '@/api/commerce'

export type LatestCheckoutState = {
  order: PaymentOrder
  checkoutUrl: string
  kind: 'http' | 'wechat'
}

export function TopUpCheckoutAlert({
  checkout,
}: {
  checkout: LatestCheckoutState
}) {
  const latestFxLabel = formatFxRateSnapshot(
    checkout.order.fx_rate_snapshot,
    checkout.order.fiat_currency,
    checkout.order.credit_currency
  )
  const hasCrossCurrency =
    Boolean(latestFxLabel) ||
    Boolean(
      checkout.order.fiat_currency &&
      checkout.order.credit_currency &&
      checkout.order.fiat_currency !== checkout.order.credit_currency
    )

  return (
    <Alert data-testid='topup-checkout-alert'>
      <AlertTitle>
        {checkout.kind === 'wechat'
          ? '微信扫码支付链接已就绪'
          : '支付收银台已就绪'}
      </AlertTitle>
      <AlertDescription className='mt-2 space-y-2'>
        {hasCrossCurrency && (
          <div
            className='flex flex-wrap items-center gap-2 rounded-md bg-muted/50 px-2.5 py-1.5 text-xs'
            data-testid='topup-fx-summary'
          >
            <Badge variant='secondary' className='font-mono text-[11px]'>
              跨币种折算
            </Badge>
            {checkout.order.credit_atoms && checkout.order.credit_currency && (
              <span>
                预计入账{' '}
                <strong className='font-mono'>
                  <Amount
                    atoms={checkout.order.credit_atoms}
                    currency={checkout.order.credit_currency}
                  />
                </strong>
              </span>
            )}
            {latestFxLabel && (
              <span className='font-mono text-muted-foreground'>
                锁定汇率：{latestFxLabel}
              </span>
            )}
          </div>
        )}
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <CopyableText
            value={checkout.checkoutUrl}
            className='max-w-full font-mono text-xs break-all'
          />
          {checkout.kind === 'http' ? (
            <Button size='sm' asChild>
              <a
                href={checkout.checkoutUrl}
                target='_blank'
                rel='noopener noreferrer'
              >
                前往支付收银台 <ExternalLink className='size-3.5' />
              </a>
            </Button>
          ) : (
            <span className='text-xs text-muted-foreground'>
              请复制上方微信支付二维码链接，在微信客户端中完成支付
            </span>
          )}
        </div>
      </AlertDescription>
    </Alert>
  )
}
