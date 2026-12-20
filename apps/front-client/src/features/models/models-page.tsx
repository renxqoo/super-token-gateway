import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { marketplaceApi } from '@/api'
import { modelCapabilities } from '@gateway/ai/values'
import { ArrowRight, Search, Sparkles, Terminal } from 'lucide-react'
import { type MarketplaceModel } from '@/api/marketplace'
import { atomsToDecimal, billingUnitLabel } from '@/lib/money'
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
import { rateTables } from './model-pricing'

function formatPriceNumber(value: number) {
  if (value >= 1) return value.toFixed(2)
  if (value >= 0.01)
    return value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')
  return value.toPrecision(3)
}

function ratePerUnit(
  rate: { numerator: string; denominator: string },
  scale: number
) {
  const perAtom = Number(atomsToDecimal(rate.numerator))
  const den = Number(rate.denominator)
  if (!Number.isFinite(perAtom) || !Number.isFinite(den) || den === 0) {
    return null
  }
  return (perAtom / den) * scale
}

function priceRange(
  model: MarketplaceModel,
  dimension: string,
  scale = 1_000_000
) {
  if (!model.pricing) return null
  const values = rateTables(model.pricing).flatMap((rates) => {
    const rate = rates[dimension]
    const value = rate && ratePerUnit(rate, scale)
    return value == null ? [] : [value]
  })
  if (!values.length) return null
  const min = Math.min(...values)
  const max = Math.max(...values)
  const low = formatPriceNumber(min)
  const high = formatPriceNumber(max)
  return { min, label: low === high ? low : `${low}–${high}` }
}

function formatPerMillion(
  range: ReturnType<typeof priceRange>,
  currency?: string
) {
  if (!range) return '—'
  return `${range.label} ${currency ? billingUnitLabel(currency) : ''}/1M`.trim()
}

const nonTokenDimensions: {
  key: string
  modeLabel: string
  unitLabel: string
  scale: number
}[] = [
  { key: 'requests', modeLabel: '按次计费', unitLabel: '次', scale: 1 },
  { key: 'images', modeLabel: '按图计费', unitLabel: '张', scale: 1 },
  { key: 'video_seconds', modeLabel: '按视频时长', unitLabel: '秒', scale: 1 },
  { key: 'audio_seconds', modeLabel: '按音频时长', unitLabel: '秒', scale: 1 },
  {
    key: 'input_audio_seconds',
    modeLabel: '按输入音频',
    unitLabel: '秒',
    scale: 1,
  },
  {
    key: 'output_audio_seconds',
    modeLabel: '按输出音频',
    unitLabel: '秒',
    scale: 1,
  },
  {
    key: 'characters',
    modeLabel: '按字符计费',
    unitLabel: '1K 字符',
    scale: 1_000,
  },
]

function summarizeNonTokenPricing(model: MarketplaceModel) {
  const rates = model.pricing?.effective_rates
  if (!rates) return null
  const currency = model.pricing?.currency
  const unitText = currency ? billingUnitLabel(currency) : ''
  for (const dim of nonTokenDimensions) {
    const range = priceRange(model, dim.key, dim.scale)
    if (!range) continue
    return {
      modeLabel: dim.modeLabel,
      priceText: `${range.label} ${unitText}/${dim.unitLabel}`.trim(),
    }
  }
  const fallbackEntry = Object.entries(rates).find(
    ([key]) => key !== 'input_tokens' && key !== 'output_tokens'
  )
  if (!fallbackEntry) return null
  const [dimKey, rate] = fallbackEntry
  const value = ratePerUnit(rate, 1)
  if (value === null) return null
  return {
    modeLabel: `按 ${dimKey}`,
    priceText: `${formatPriceNumber(value)} ${unitText}`.trim(),
  }
}

export function ModelsPage() {
  const workspace = useWorkspace()
  const [search, setSearch] = useState('')
  const [capability, setCapability] = useState('ALL')
  const [operation, setOperation] = useState('ALL')
  const [sortBy, setSortBy] = useState<'name' | 'price_asc' | 'context_desc'>(
    'name'
  )

  const query = useQuery({
    queryKey: ['client-models', workspace.billingAccountId],
    queryFn: () =>
      marketplaceApi.listModels({
        billing_account_id: workspace.billingAccountId ?? undefined,
      }),
  })

  const capabilities = useMemo(() => {
    const items = query.data?.items ?? []
    const available = new Set(items.flatMap((item) => item.capabilities))
    return modelCapabilities.filter((value) => available.has(value))
  }, [query.data])

  const operations = useMemo(() => {
    const items = query.data?.items ?? []
    return [...new Set(items.flatMap((item) => item.operations))].sort()
  }, [query.data])

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase()
    const list = (query.data?.items ?? []).filter((item) => {
      if (
        capability !== 'ALL' &&
        !item.capabilities.some((value) => value === capability)
      )
        return false
      if (operation !== 'ALL' && !item.operations.includes(operation))
        return false
      if (
        term &&
        !item.name.toLowerCase().includes(term) &&
        !item.display_name.toLowerCase().includes(term) &&
        !item.provider_brand.toLowerCase().includes(term) &&
        !item.tags.some((tag) => tag.toLowerCase().includes(term))
      ) {
        return false
      }
      return true
    })
    return [...list].sort((a, b) => {
      if (sortBy === 'price_asc') {
        const pa =
          priceRange(a, 'input_tokens')?.min ?? Number.POSITIVE_INFINITY
        const pb =
          priceRange(b, 'input_tokens')?.min ?? Number.POSITIVE_INFINITY
        return pa - pb
      }
      if (sortBy === 'context_desc') {
        return (b.context_length ?? 0) - (a.context_length ?? 0)
      }
      return a.name.localeCompare(b.name)
    })
  }, [query.data, search, capability, operation, sortBy])

  return (
    <PageLayout
      title='模型市场'
      description='浏览全部在线模型、实时生效价格（含账户专属折扣）、上下文窗口与支持协议，一键进入 Playground 测试。'
    >
      <div className='flex flex-wrap items-center gap-3'>
        <div className='relative min-w-64 flex-1'>
          <Search className='absolute top-2.5 left-3 size-4 text-muted-foreground' />
          <Input
            placeholder='搜索模型名称、厂商或标签…'
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className='pl-9'
          />
        </div>
        <Select value={capability} onValueChange={setCapability}>
          <SelectTrigger className='w-40'>
            <SelectValue placeholder='模型能力' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='ALL'>全部能力</SelectItem>
            {capabilities.map((value) => (
              <SelectItem key={value} value={value}>
                {modelCapabilityLabels[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={operation} onValueChange={setOperation}>
          <SelectTrigger className='w-40'>
            <SelectValue placeholder='API 接口' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='ALL'>全部协议</SelectItem>
            {operations.map((op) => (
              <SelectItem key={op} value={op}>
                {op}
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
          <SelectTrigger className='w-44'>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='name'>按名称排序</SelectItem>
            <SelectItem value='price_asc'>按输入价格从低到高</SelectItem>
            <SelectItem value='context_desc'>按上下文长度从大到小</SelectItem>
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
                const inputP = priceRange(model, 'input_tokens')
                const outputP = priceRange(model, 'output_tokens')
                const nonTokenPricing =
                  inputP === null && outputP === null
                    ? summarizeNonTokenPricing(model)
                    : null
                const currency = model.pricing?.currency
                return (
                  <Card key={model.name} className='flex flex-col'>
                    <CardHeader className='space-y-1.5'>
                      <div className='flex items-start justify-between gap-2'>
                        <div className='min-w-0'>
                          <CardTitle className='truncate text-base'>
                            {model.display_name || model.name}
                          </CardTitle>
                          <CardDescription className='truncate font-mono text-xs'>
                            {model.name}
                          </CardDescription>
                        </div>
                        <Badge variant='outline' className='shrink-0'>
                          {model.provider_brand}
                        </Badge>
                      </div>
                      {model.pricing?.tiered_rates && (
                        <Badge variant='secondary'>
                          {model.pricing.tiered_rates.kind === 'image_size'
                            ? '按图片尺寸分档'
                            : '按上下文分档'}
                        </Badge>
                      )}
                      {Boolean(model.pricing?.override_applied) && (
                        <div>
                          <Badge variant='secondary' className='gap-1'>
                            <Sparkles className='size-3' /> 专属折扣价
                          </Badge>
                        </div>
                      )}
                    </CardHeader>
                    <CardContent className='flex-1 space-y-3 text-sm'>
                      {model.description && (
                        <p className='line-clamp-2 text-xs text-muted-foreground'>
                          {model.description}
                        </p>
                      )}
                      <div className='grid grid-cols-2 gap-2 rounded-md bg-muted/40 p-2.5 text-xs wrap-anywhere'>
                        {nonTokenPricing ? (
                          <>
                            <div>
                              <div className='text-muted-foreground'>
                                计费方式
                              </div>
                              <div className='font-medium'>
                                {nonTokenPricing.modeLabel}
                              </div>
                            </div>
                            <div>
                              <div className='text-muted-foreground'>
                                生效单价
                              </div>
                              <div className='font-mono font-medium'>
                                {nonTokenPricing.priceText}
                              </div>
                            </div>
                          </>
                        ) : (
                          <>
                            <div>
                              <div className='text-muted-foreground'>
                                输入价格
                              </div>
                              <div className='font-mono font-medium'>
                                {formatPerMillion(inputP, currency)}
                              </div>
                            </div>
                            <div>
                              <div className='text-muted-foreground'>
                                输出价格
                              </div>
                              <div className='font-mono font-medium'>
                                {formatPerMillion(outputP, currency)}
                              </div>
                            </div>
                          </>
                        )}
                        <div>
                          <div className='text-muted-foreground'>
                            上下文窗口
                          </div>
                          <div className='font-mono'>
                            {model.context_length
                              ? `${Math.round(model.context_length / 1000)}K`
                              : '—'}
                          </div>
                        </div>
                        <div>
                          <div className='text-muted-foreground'>最大输出</div>
                          <div className='font-mono'>
                            {model.max_output_tokens
                              ? `${Math.round(model.max_output_tokens / 1000)}K`
                              : '—'}
                          </div>
                        </div>
                      </div>
                      <div className='flex flex-wrap gap-1'>
                        {model.operations.map((op) => (
                          <Badge
                            key={op}
                            variant='outline'
                            className='text-[10px]'
                          >
                            {op}
                          </Badge>
                        ))}
                        {model.tags.slice(0, 3).map((tag) => (
                          <Badge
                            key={tag}
                            variant='secondary'
                            className='text-[10px]'
                          >
                            {tag}
                          </Badge>
                        ))}
                      </div>
                    </CardContent>
                    <CardFooter className='flex justify-between gap-2 border-t pt-3'>
                      <Button size='sm' variant='outline' asChild>
                        <Link to='/playground' search={{ model: model.name }}>
                          <Terminal /> 试用
                        </Link>
                      </Button>
                      <Button size='sm' variant='ghost' asChild>
                        <Link
                          to='/models/$modelName'
                          params={{ modelName: model.name }}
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
