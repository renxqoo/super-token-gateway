import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { PricingModifiersPage, PricingSimulator } from './modifiers-page'
import { PricingOverridesPage } from './overrides-page'
import { PricingTemplatesPage } from './templates-page'

export function PricingRulesHubPage() {
  return (
    <TabbedPageLayout
      title='价格与调价'
      description='统一维护基础价格模板、产品/商务层调价规则、客户专属价，并实时试算生效价格与毛利。'
      ariaLabel='价格与调价视图'
      defaultTab='templates'
      tabs={[
        {
          value: 'templates',
          label: '价格模板',
          content: <PricingTemplatesPage />,
        },
        {
          value: 'modifiers',
          label: '调价规则',
          content: <PricingModifiersPage hideSimulator />,
        },
        {
          value: 'overrides',
          label: '客户专属价',
          content: <PricingOverridesPage />,
        },
        {
          value: 'simulator',
          label: '价格与毛利试算器',
          content: <PricingSimulator />,
        },
      ]}
    />
  )
}
