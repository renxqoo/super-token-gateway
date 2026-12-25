import { useState } from 'react'
import { useSearch } from '@tanstack/react-router'
import { Button } from '@gateway/console-ui/ui/button'
import { Plus } from 'lucide-react'
import { type CreateRedeemCodeResult } from '@/api/billing'
import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { CreateRedeemCodeDialog } from './create-redeem-code-dialog'
import { RedeemCodesTab } from './redeem-codes-tab'
import { ReferralsTab } from './referrals-tab'

export function GrowthPage() {
  const search = useSearch({ strict: false }) as { tab?: string }
  const activeTab = search.tab === 'referrals' ? 'referrals' : 'codes'
  const [dialogOpen, setDialogOpen] = useState(false)
  const [createdCode, setCreatedCode] = useState<CreateRedeemCodeResult | null>(
    null
  )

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
            content: (
              <RedeemCodesTab
                createdCode={createdCode}
                onDismissCreatedCode={() => setCreatedCode(null)}
                onOpenCreateDialog={() => setDialogOpen(true)}
              />
            ),
          },
          {
            value: 'referrals',
            label: '推广返佣记录',
            content: <ReferralsTab enabled={activeTab === 'referrals'} />,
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
    </>
  )
}
