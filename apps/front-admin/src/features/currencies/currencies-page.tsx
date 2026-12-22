import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { CurrenciesPanel } from './currencies-panel'
import { FxRatesPanel } from './fx-rates-panel'

export function CurrenciesPage() {
  return (
    <TabbedPageLayout
      title='币种与汇率管理'
      description='维护平台动态多币种（CNY / USD / POINTS / 自定义法币或积分）以及精确有理数汇率版本。'
      defaultTab='currencies'
      tabs={[
        {
          value: 'currencies',
          label: '币种管理',
          content: <CurrenciesPanel />,
        },
        {
          value: 'fx-rates',
          label: '汇率版本',
          content: <FxRatesPanel />,
        },
      ]}
    />
  )
}
