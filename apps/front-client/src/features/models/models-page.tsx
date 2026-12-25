import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { marketplaceApi } from '@/api'
import { modelCapabilities, type ModelCapability } from '@gateway/ai/values'
import {
  currencyBadgeLabel,
  toCurrencyMap,
  type CurrencyMetadata,
} from '@gateway/console-ui/lib/money'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@gateway/console-ui/ui/card'
import { Input } from '@gateway/console-ui/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { ArrowRight, Search, Sparkles, Terminal } from 'lucide-react'
import { useCurrencies } from '@/hooks/use-currencies'
import { useWorkspace } from '@/hooks/use-workspace'
import { PageLayout } from '@/components/page/page-layout'
import { modelCapabilityLabels } from './model-capabilities'
import {
  getActiveTimeWindowModifiers,
  isDiscountModifier,
  summarizeModelPricing,
} from './model-pricing'
import { formatModifierMultiplier } from './model-pricing-format'

function capabilityLabel(value: string) {
  return Object.hasOwn(modelCapabilityLabels, value)
    ? modelCapabilityLabels[value as ModelCapability]
    : value
}

export function ModelsPage() {
  const workspace = useWorkspace()
  const { byCode } = useCurrencies()
  const [search, setSearch] = useState('')
  const [capability, setCapability] = useState('ALL')
  const [sortBy, setSortBy] = useState<'name' | 'price_asc' | 'context_desc'>(
    'name'
  )

  const query = useQuery({
    queryKey: ['client-models', workspace.currency],
    queryFn: () => marketplaceApi.listModels({ currency: workspace.currency }),
    enabled: !workspace.loading,
  })

  const currencies = useMemo(() => {
    const merged: Record<string, CurrencyMetadata> = { ...byCode }
    for (const item of query.data?.currencies ?? []) {
      merged[item.code.toUpperCase()] = item
    }
    return toCurrencyMap(merged)
  }, [byCode, query.data])

  const capabilities = useMemo(() => {
    const items = query.data?.items ?? []
    const available = new Set(items.flatMap((item) => item.capabilities))
    return modelCapabilities.filter((value) => available.has(value))
  }, [query.data])

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase()
    const list = (query.data?.items ?? []).filter((item) => {
      if (capability !== 'ALL' && !item.capabilities.includes(capability)) {
        return false
      }
      if (
        term &&
        !item.public_id.toLowerCase().includes(term) &&
        !item.display_name.toLowerCase().includes(term) &&
        !item.provider_family.toLowerCase().includes(term)
      ) {
        return false
      }
      return true
    })
    return [...list].sort((a, b) => {
      if (sortBy === 'price_asc') {
        const pa = summarizeModelPricing(
          a,
          workspace.currency,
          currencies
        ).primarySortPrice
        const pb = summarizeModelPricing(
          b,
          workspace.currency,
          currencies
        ).primarySortPrice
        return pa - pb
      }
      if (sortBy === 'context_desc') {
        return b.context_window - a.context_window
      }
      return a.public_id.localeCompare(b.public_id)
    })
  }, [query.data, search, capability, sortBy, workspace.currency, currencies])

  return (
    <PageLayout
      title='模型市场'
      description={
        <span className='inline-flex flex-wrap items-center gap-2'>
          <span>
            浏览所有在线模型、多模态定价、实时峰谷折扣与上下文规格，一键进入
            Playground 试用。
          </span>
          <Badge variant='outline' className='font-mono text-xs'>
            {currencyBadgeLabel(workspace.currency, currencies)}
          </Badge>
        </span>
      }
    >
      <div className='flex flex-wrap items-center gap-3'>
        <div className='relative min-w-64 flex-1'>
          <Search className='absolute top-2.5 left-3 size-4 text-muted-foreground' />
          <Input
            placeholder='搜索模型 ID、显示名称或供应商家族…'
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className='pl-9'
          />
        </div>
        <Select value={capability} onValueChange={setCapability}>
          <SelectTrigger className='w-40' aria-label='按能力筛选'>
            <SelectValue placeholder='模型能力' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='ALL'>全部能力</SelectItem>
            {capabilities.map((value) => (
              <SelectItem key={value} value={value}>
                {capabilityLabel(value)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={sortBy}
          onValueChange={(value) =>
            setSortBy(value as 'name' | 'price_asc' | 'context_desc')
          }
        >
          <SelectTrigger className='w-48' aria-label='排序方式'>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='name'>按模型 ID 排序</SelectItem>
            <SelectItem value='price_asc'>按参考单价从低到高</SelectItem>
            <SelectItem value='context_desc'>按上下文窗口从大到小</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <QueryContent query={query}>
        {() =>
          filtered.length === 0 ? (
            <div className='rounded-lg border border-dashed p-12 text-center text-sm text-muted-foreground'>
              没有匹配的在线模型。
            </div>
          ) : (
            <div className='grid gap-4 md:grid-cols-2 xl:grid-cols-3'>
              {filtered.map((model) => {
                const summary = summarizeModelPricing(
                  model,
                  workspace.currency,
                  currencies
                )
                const hasPricing = Boolean(
                  model.pricing && model.pricing.rate_cards.length > 0
                )
                const activeModifiers = getActiveTimeWindowModifiers(model)
                const primaryActiveModifier =
                  activeModifiers.find((mod) => isDiscountModifier(mod)) ??
                  activeModifiers[0] ??
                  null

                return (
                  <Card key={model.id} className='flex flex-col'>
                    <CardHeader className='space-y-1.5'>
                      <div className='flex items-start justify-between gap-2'>
                        <div className='min-w-0'>
                          <CardTitle className='truncate text-base'>
                            {model.display_name || model.public_id}
                          </CardTitle>
                          {model.display_name &&
                            model.display_name !== model.public_id && (
                              <CardDescription className='truncate font-mono text-xs'>
                                {model.public_id}
                              </CardDescription>
                            )}
                        </div>
                        <Badge variant='outline' className='shrink-0'>
                          {model.provider_family}
                        </Badge>
                      </div>
                      <div className='flex flex-wrap gap-1'>
                        <Badge variant='secondary' className='text-[10px]'>
                          {model.available_routes} 条可用路由
                        </Badge>
                        {summary.isFormula && (
                          <Badge
                            variant='brand'
                            data-testid={`formula-badge-${model.public_id}`}
                            className='text-[10px]'
                          >
                            公式计价
                          </Badge>
                        )}
                        {primaryActiveModifier && (
                          <Badge
                            variant='success'
                            data-testid={`active-modifier-badge-${model.public_id}`}
                            className='gap-1 text-[10px]'
                          >
                            <Sparkles className='size-3' />
                            {isDiscountModifier(primaryActiveModifier)
                              ? '闲时优惠'
                              : '时段调价'}{' '}
                            {formatModifierMultiplier(primaryActiveModifier)}
                          </Badge>
                        )}
                        {summary.fxApplied && (
                          <Badge variant='outline' className='text-[10px]'>
                            {summary.displayCurrency} 汇率折算
                          </Badge>
                        )}
                      </div>
                    </CardHeader>
                    <CardContent className='flex-1 space-y-3 text-sm'>
                      <div className='grid grid-cols-2 gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-2.5 text-xs wrap-anywhere'>
                        {summary.items.length > 0 ? (
                          summary.items.slice(0, 4).map((item) => (
                            <div
                              key={item.key}
                              className={
                                item.key === 'formula'
                                  ? 'col-span-2'
                                  : undefined
                              }
                            >
                              <div className='text-[var(--text-muted)]'>
                                {item.label}
                              </div>
                              <div className='font-mono-tabular font-medium text-[var(--text-primary)]'>
                                {item.value}
                              </div>
                            </div>
                          ))
                        ) : (
                          <div className='col-span-2 text-[var(--text-muted)]'>
                            暂未发布公开单价
                          </div>
                        )}
                        <div>
                          <div className='text-[var(--text-muted)]'>
                            上下文窗口
                          </div>
                          <div className='font-mono-tabular'>
                            {model.context_window >= 1000
                              ? `${Math.round(model.context_window / 1000)}K`
                              : model.context_window}
                          </div>
                        </div>
                        <div>
                          <div className='text-[var(--text-muted)]'>
                            最大输出
                          </div>
                          <div className='font-mono-tabular'>
                            {model.max_output_tokens >= 1000
                              ? `${Math.round(model.max_output_tokens / 1000)}K`
                              : model.max_output_tokens}
                          </div>
                        </div>
                      </div>
                      <div className='flex flex-wrap gap-1'>
                        {model.capabilities.map((cap) => (
                          <Badge
                            key={cap}
                            variant='outline'
                            className='text-[10px]'
                          >
                            {capabilityLabel(cap)}
                          </Badge>
                        ))}
                      </div>
                    </CardContent>
                    <CardFooter className='flex justify-between gap-2 border-t border-[var(--border-subtle)] pt-3'>
                      {hasPricing ? (
                        <Button size='sm' variant='outline' asChild>
                          <Link
                            to='/playground'
                            search={{ model: model.public_id }}
                          >
                            <Terminal /> 试用
                          </Link>
                        </Button>
                      ) : (
                        <Button
                          size='sm'
                          variant='outline'
                          disabled
                          title='暂未发布定价，暂不可调用'
                          className='opacity-60'
                        >
                          <Terminal /> 试用
                        </Button>
                      )}
                      <Button size='sm' variant='ghost' asChild>
                        <Link
                          to='/models/$modelName'
                          params={{ modelName: model.public_id }}
                        >
                          详情与 SDK <ArrowRight className='size-3.5' />
                        </Link>
                      </Button>
                    </CardFooter>
                  </Card>
                )
              })}
            </div>
          )
        }
      </QueryContent>
    </PageLayout>
  )
}
