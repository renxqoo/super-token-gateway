import { useState } from 'react'
import { useSearch } from '@tanstack/react-router'
import { Button } from '@gateway/console-ui/ui/button'
import { Plus } from 'lucide-react'
import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { PricingModifiersPanel } from './pricing-modifiers-panel'
import { PricingOverridesPanel } from './pricing-overrides-panel'
import { PricingSimulatorPanel } from './pricing-simulator-panel'
import { PricingSyncPanel } from './pricing-sync-panel'
import { PricingVersionsPanel } from './pricing-versions-panel'

export function PricingPage() {
  const rawSearch = useSearch({ strict: false }) as { tab?: string }
  const activeTab = rawSearch.tab ?? 'versions'
  const [createVersionOpen, setCreateVersionOpen] = useState(false)

  return (
    <TabbedPageLayout
      title='定价中心'
      description='统一管理全模态标准价目表、峰谷调价规则、客户专属覆盖、实时毛利试算与社区价格同步。'
      ariaLabel='定价中心子视图'
      defaultTab='versions'
      actions={
        activeTab === 'versions' ? (
          <Button onClick={() => setCreateVersionOpen(true)}>
            <Plus className='size-4' /> 新建价目版本
          </Button>
        ) : undefined
      }
      tabs={[
        {
          value: 'versions',
          label: '标准价目表',
          content: (
            <PricingVersionsPanel
              createOpen={createVersionOpen}
              onCreateOpenChange={setCreateVersionOpen}
            />
          ),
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
