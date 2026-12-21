import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { marketplaceApi } from '@/api'
import { modelCapabilities, type ModelCapability } from '@gateway/ai/values'
import { ArrowRight, Search, Terminal } from 'lucide-react'
import { currencyBadgeLabel, parseRatePerMillionNumber } from '@/lib/money'
import { useWorkspace } from '@/hooks/use-workspace'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { modelCapabilityLabels } from './model-capabilities'
import { formatModelRate, resolveModelRates } from './model-pricing'

function capabilityLabel(value: string) {
  return Object.hasOwn(modelCapabilityLabels, value)
    ? modelCapabilityLabels[value as ModelCapability]
    : value
}

export function ModelsPage() {
  const workspace = useWorkspace()
  const [search, setSearch] = useState('')
  const [capability, setCapability] = useState('ALL')
  const [sortBy, setSortBy] = useState<'name' | 'price_asc' | 'context_desc'>(
    'name'
  )

  const query = useQuery({
    queryKey: ['client-models'],
    queryFn: () => marketplaceApi.listModels(),
  })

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
        const ra = resolveModelRates(a, workspace.currency).rates
        const rb = resolveModelRates(b, workspace.currency).rates
        const pa =
          parseRatePerMillionNumber(ra?.input) ?? Number.POSITIVE_INFINITY
        const pb =
          parseRatePerMillionNumber(rb?.input) ?? Number.POSITIVE_INFINITY
        return pa - pb
      }
      if (sortBy === 'context_desc') {
        return b.context_window - a.context_window
      }
      return a.public_id.localeCompare(b.public_id)
    })
  }, [query.data, search, capability, sortBy, workspace.currency])

  return (
    <PageLayout
      title='模型市场'
      description={
        <span className='inline-flex flex-wrap items-center gap-2'>
          <span>
            浏览所有在线模型、上下文窗口、能力标签与当前组织币种定价，一键进入
            Playground 试用。
          </span>
          <Badge variant='outline' className='font-mono text-xs'>
            {currencyBadgeLabel(workspace.currency)}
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
            <SelectItem value='price_asc'>按输入价格从低到高</SelectItem>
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
                const { rates, effectiveCurrency, fallbackToUsd } =
                  resolveModelRates(model, workspace.currency)
                return (
                  <Card key={model.id} className='flex flex-col'>
                    <CardHeader className='space-y-1.5'>
                      <div className='flex items-start justify-between gap-2'>
                        <div className='min-w-0'>
                          <CardTitle className='truncate text-base'>
                            {model.display_name || model.public_id}
                          </CardTitle>
                          <CardDescription className='truncate font-mono text-xs'>
                            {model.public_id}
                          </CardDescription>
                        </div>
                        <Badge variant='outline' className='shrink-0'>
                          {model.provider_family}
                        </Badge>
                      </div>
                      <div className='flex flex-wrap gap-1'>
                        <Badge variant='secondary' className='text-[10px]'>
                          {model.available_routes} 条可用路由
                        </Badge>
                        {fallbackToUsd && (
                          <Badge variant='outline' className='text-[10px]'>
                            USD 基准价折算
                          </Badge>
                        )}
                      </div>
                    </CardHeader>
                    <CardContent className='flex-1 space-y-3 text-sm'>
                      <div className='grid grid-cols-2 gap-2 rounded-md bg-muted/40 p-2.5 text-xs wrap-anywhere'>
                        <div>
                          <div className='text-muted-foreground'>输入价格</div>
                          <div className='font-mono font-medium'>
                            {formatModelRate(rates, 'input', effectiveCurrency)}
                          </div>
                        </div>
                        <div>
                          <div className='text-muted-foreground'>输出价格</div>
                          <div className='font-mono font-medium'>
                            {formatModelRate(
                              rates,
                              'output',
                              effectiveCurrency
                            )}
                          </div>
                        </div>
                        <div>
                          <div className='text-muted-foreground'>
                            上下文窗口
                          </div>
                          <div className='font-mono'>
                            {model.context_window >= 1000
                              ? `${Math.round(model.context_window / 1000)}K`
                              : model.context_window}
                          </div>
                        </div>
                        <div>
                          <div className='text-muted-foreground'>最大输出</div>
                          <div className='font-mono'>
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
                    <CardFooter className='flex justify-between gap-2 border-t pt-3'>
                      <Button size='sm' variant='outline' asChild>
                        <Link
                          to='/playground'
                          search={{ model: model.public_id }}
                        >
                          <Terminal /> 试用
                        </Link>
                      </Button>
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
