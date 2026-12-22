import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { PricingModifiersPanel } from './pricing-modifiers-panel'
import { PricingOverridesPanel } from './pricing-overrides-panel'
import { PricingSimulatorPanel } from './pricing-simulator-panel'
import { PricingSyncPanel } from './pricing-sync-panel'
import { PricingVersionsPanel } from './pricing-versions-panel'

export function PricingPage() {
  return (
    <TabbedPageLayout
      title='定价中心'
      description='可视化管理全模态标准价目表、峰谷与定向调价规则、大客户覆盖、实时毛利试算及社区价格同步。'
      defaultTab='versions'
      tabs={[
        {
          value: 'versions',
          label: '标准价目表',
          content: <PricingVersionsPanel />,
        },
        {
          value: 'modifiers',
          label: '峰谷与调价规则',
          content: <PricingModifiersPanel />,
        },
        {
          value: 'overrides',
          label: '客户专属覆盖',
          content: <PricingOverridesPanel />,
        },
        {
          value: 'simulator',
          label: '实时价格试算',
          content: <PricingSimulatorPanel />,
        },
        {
          value: 'sync',
          label: '社区价格同步',
          content: <PricingSyncPanel />,
        },
      ]}
    />
  )
}
