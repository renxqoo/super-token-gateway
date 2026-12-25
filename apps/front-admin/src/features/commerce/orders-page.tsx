import { useState } from 'react'
import { Button } from '@gateway/console-ui/ui/button'
import { type SettlementCurrency } from '@gateway/kernel'
import { RotateCcw } from 'lucide-react'
import { type ChargeRefundResult } from '@/api/billing'
import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { ChargeRefundDialog } from '@/features/request-logs/charge-refund-dialog'
import { ConservationTab } from './conservation-tab'
import { InvoicesTab } from './invoices-tab'
import { OrdersTab } from './orders-tab'

export function OrdersPage() {
  const [chargeDialogOpen, setChargeDialogOpen] = useState(false)
  const [chargeDialogNonce, setChargeDialogNonce] = useState(0)
  const [lastChargeRefund, setLastChargeRefund] = useState<{
    currency: SettlementCurrency
    result: ChargeRefundResult
  } | null>(null)

  return (
    <>
      <TabbedPageLayout
        title='订单与退款'
        description='管理多渠道法币充值与订阅订单，执行部分或全额退款/拒付追回、全局发票作废与 I1–I6 资金守恒核账。'
        ariaLabel='订单与账务视图'
        defaultTab='orders'
        actions={
          <Button
            type='button'
            variant='outline'
            onClick={() => {
              setChargeDialogNonce((prev) => prev + 1)
              setChargeDialogOpen(true)
            }}
          >
            <RotateCcw className='size-4 text-[var(--text-muted)]' />
            单笔调用冲正
          </Button>
        }
        tabs={[
          {
            value: 'orders',
            label: '支付订单与退款',
            content: (
              <OrdersTab
                lastChargeRefund={lastChargeRefund}
                onDismissChargeRefund={() => setLastChargeRefund(null)}
              />
            ),
          },
          {
            value: 'invoices',
            label: '全局发票',
            content: <InvoicesTab />,
          },
          {
            value: 'conservation',
            label: '资金守恒核账',
            badge: (
              <span
                aria-hidden='true'
                className='font-mono-tabular rounded-full bg-[var(--brand-soft)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--brand-on-soft)]'
              >
                I1–I6
              </span>
            ),
            content: <ConservationTab />,
          },
        ]}
      />

      {chargeDialogOpen && (
        <ChargeRefundDialog
          key={chargeDialogNonce}
          open={chargeDialogOpen}
          onClose={() => setChargeDialogOpen(false)}
          onCompleted={(currency, result) =>
            setLastChargeRefund({ currency, result })
          }
        />
      )}
    </>
  )
}
