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
          label: '客户覆盖与试算器',
          content: (
            <div className='space-y-6'>
              <PricingSimulatorPanel />
              <PricingOverridesPanel />
            </div>
          ),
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
