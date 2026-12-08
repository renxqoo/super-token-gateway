import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { PricingModifiersPage, PricingSimulator } from './modifiers-page'
import { PricingOverridesPage } from './overrides-page'

export function PricingRulesHubPage() {
  return (
    <TabbedPageLayout
      title='调价与专属价'
      description='统一配置产品层/商务层调价规则、客户专属价格覆写，并实时试算生效价格与毛利。'
      ariaLabel='调价与专属价视图'
      defaultTab='modifiers'
      tabs={[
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
