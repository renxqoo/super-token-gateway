import { Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { CurrenciesPage } from './currencies-page'
import { FxRatesPage } from './fx-rates-page'

export function PricingFxHubPage() {
  return (
    <TabbedPageLayout
      title='币种与汇率'
      description='维护平台法币目录与法币间生效汇率；法币兑换积分的比例请前往「积分商品与锚定价」配置。'
      ariaLabel='币种与汇率视图'
      defaultTab='rates'
      actions={
        <Button variant='outline' asChild>
          <Link to='/pricing/points' search={{ tab: 'anchors' } as never}>
            查看积分兑换锚定价
          </Link>
        </Button>
      }
      tabs={[
        {
          value: 'rates',
          label: '法币汇率',
          content: <FxRatesPage />,
        },
        {
          value: 'currencies',
          label: '币种管理',
          content: <CurrenciesPage />,
        },
      ]}
    />
  )
}
