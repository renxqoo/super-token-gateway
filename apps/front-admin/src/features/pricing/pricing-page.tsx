import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { PricingCatalogPanel } from './pricing-catalog-panel'
import { PricingSyncPanel } from './pricing-sync-panel'

export function PricingPage() {
  return (
    <TabbedPageLayout
      title='定价目录与社区价格同步'
      description='支持 OpenRouter / LiteLLM 价格差异预览、原子更新及手动多币种费率版本管理。'
      defaultTab='sync'
      tabs={[
        {
          value: 'sync',
          label: '社区价格同步',
          content: <PricingSyncPanel />,
        },
        {
          value: 'catalog',
          label: '定价目录版本',
          content: <PricingCatalogPanel />,
        },
      ]}
    />
  )
}
