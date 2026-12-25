import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useSearch } from '@tanstack/react-router'
import { currenciesApi } from '@/api'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Plus } from 'lucide-react'
import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { CurrenciesPanel } from './currencies-panel'
import { FxRatesPanel } from './fx-rates-panel'

export function CurrenciesPage() {
  const rawSearch = useSearch({ strict: false }) as { tab?: string }
  const isFxTab = rawSearch.tab === 'fx-rates'
  const [createCurrencyOpen, setCreateCurrencyOpen] = useState(false)
  const [createFxOpen, setCreateFxOpen] = useState(false)

  const currenciesQuery = useQuery({
    queryKey: ['admin-currencies'],
    queryFn: () => currenciesApi.listCurrencies(),
    retry: false,
  })
  const fxQuery = useQuery({
    queryKey: ['admin-fx-rates', 'all', 'all', false],
    queryFn: () => currenciesApi.listFxRates({ include_cancelled: false }),
    retry: false,
  })

  const currencyCount = currenciesQuery.data?.items.length
  const fxCount = fxQuery.data?.items.length

  return (
    <TabbedPageLayout
      title='币种与汇率管理'
      description='维护平台多币种结算体系及带生效窗口的精确有理数汇率版本。'
      ariaLabel='币种与汇率子视图'
      defaultTab='currencies'
      actions={
        isFxTab ? (
          <Button onClick={() => setCreateFxOpen(true)}>
            <Plus className='size-4' /> 新建汇率版本
          </Button>
        ) : (
          <Button onClick={() => setCreateCurrencyOpen(true)}>
            <Plus className='size-4' /> 新增币种
          </Button>
        )
      }
      tabs={[
        {
          value: 'currencies',
          label: '币种管理',
          badge:
            currencyCount !== undefined ? (
              <Badge
                variant={!isFxTab ? 'brand' : 'secondary'}
                className='font-mono-tabular px-1.5 py-0 text-[11px]'
              >
                {currencyCount}
              </Badge>
            ) : undefined,
          content: (
            <CurrenciesPanel
              createOpen={createCurrencyOpen}
              onCreateOpenChange={setCreateCurrencyOpen}
            />
          ),
        },
        {
          value: 'fx-rates',
          label: '汇率版本',
          badge:
            fxCount !== undefined ? (
              <Badge
                variant={isFxTab ? 'brand' : 'secondary'}
                className='font-mono-tabular px-1.5 py-0 text-[11px]'
              >
                {fxCount}
              </Badge>
            ) : undefined,
          content: (
            <FxRatesPanel
              createOpen={createFxOpen}
              onCreateOpenChange={setCreateFxOpen}
            />
          ),
        },
      ]}
    />
  )
}
