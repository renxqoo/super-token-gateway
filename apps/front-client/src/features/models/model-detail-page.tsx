import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { authApi, marketplaceApi } from '@/api'
import { Check, Copy, Terminal } from 'lucide-react'
import { atomsToDecimal } from '@/lib/money'
import { generateSdkTabs } from '@/lib/sdk-snippets'
import { useWorkspace } from '@/hooks/use-workspace'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'

function rateUnitValue(
  rates: Record<string, { numerator: string; denominator: string }>,
  dim: string
) {
  const r = rates[dim]
  if (!r) return 0
  const n = Number(atomsToDecimal(r.numerator))
  const d = Number(r.denominator)
  return Number.isFinite(n) && Number.isFinite(d) && d > 0 ? n / d : 0
}

export function ModelDetailPage({ modelName }: { modelName: string }) {
  const workspace = useWorkspace()
  const [inputTokens, setInputTokens] = useState('100000')
  const [outputTokens, setOutputTokens] = useState('20000')
  const [cachedTokens, setCachedTokens] = useState('0')
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const metaQuery = useQuery({
    queryKey: ['portal-meta'],
    queryFn: authApi.getMeta,
  })
  const query = useQuery({
    queryKey: ['client-model-detail', modelName, workspace.billingAccountId],
    queryFn: () =>
      marketplaceApi.getModel(modelName, {
        billing_account_id: workspace.billingAccountId ?? undefined,
      }),
  })
  const endpointsQuery = useQuery({
    queryKey: ['client-model-endpoints', modelName],
    queryFn: () => marketplaceApi.getModelEndpoints(modelName),
  })

  async function copy(id: string, code: string) {
    await navigator.clipboard?.writeText(code).catch(() => undefined)
    setCopiedId(id)
    setTimeout(() => setCopiedId(null), 1500)
  }

  return (
    <PageLayout
      title={modelName}
      description='模型规格、实时计费价目、费用估算与多协议 SDK 接入示例。'
      actions={
        <div className='flex gap-2'>
          <Button variant='outline' asChild>
            <Link to='/models'>返回模型市场</Link>
          </Button>
          <Button asChild>
            <Link to='/playground' search={{ model: modelName }}>
              <Terminal /> 在 Playground 中试用
            </Link>
          </Button>
        </div>
      }
    >
      <QueryContent query={query}>
        {(model) => {
          const baseUrl =
            metaQuery.data?.gateway_public_url ?? 'http://127.0.0.1:8080'
          const sdkTabs = generateSdkTabs(baseUrl, model.name, model.operations)
          const effectiveRates = model.pricing?.effective_rates ?? {}
          const currency = model.pricing?.currency ?? 'USD'
          const inCount = Math.max(0, Number(inputTokens) || 0)
          const outCount = Math.max(0, Number(outputTokens) || 0)
          const cacheCount = Math.max(0, Number(cachedTokens) || 0)
          const estimated =
            inCount * rateUnitValue(effectiveRates, 'input_tokens') +
            outCount * rateUnitValue(effectiveRates, 'output_tokens') +
            cacheCount * rateUnitValue(effectiveRates, 'cached_input_tokens')

          return (
            <>
              <SectionCard title='基础规格'>
                <DetailList
                  items={[
                    { label: '显示名称', value: model.display_name },
                    {
                      label: '模型 ID',
                      value: <CopyableText value={model.name} />,
                    },
                    { label: '厂商', value: model.provider_brand },
                    { label: '分类', value: model.category },
                    {
                      label: '上下文窗口',
                      value: model.context_length
                        ? `${model.context_length.toLocaleString()} tokens`
                        : '—',
                    },
                    {
                      label: '最大输出',
                      value: model.max_output_tokens
                        ? `${model.max_output_tokens.toLocaleString()} tokens`
                        : '—',
                    },
                    {
                      label: '支持操作',
                      value: (
                        <div className='flex flex-wrap gap-1'>
                          {model.operations.map((op) => (
                            <Badge key={op} variant='secondary'>
                              {op}
                            </Badge>
                          ))}
                        </div>
                      ),
                    },
                  ]}
                />
                {model.description && (
                  <p className='text-sm text-muted-foreground'>
                    {model.description}
                  </p>
                )}
              </SectionCard>

              <div className='grid items-start gap-6 xl:grid-cols-2'>
                <SectionCard
                  title='生效价格矩阵'
                  description={
                    model.pricing?.override_applied
                      ? '已应用当前计费账户专属定价。'
                      : '当前展示平台标准公开价格。'
                  }
                >
                  <div className='space-y-4'>
                    {Object.entries(model.pricing_by_operation).map(
                      ([op, pricing]) => (
                        <div
                          key={op}
                          className='space-y-2 rounded-md border p-3'
                        >
                          <div className='flex items-center justify-between'>
                            <span className='font-medium'>{op}</span>
                            <Badge variant='outline'>{pricing.currency}</Badge>
                          </div>
                          <div className='space-y-1 text-xs'>
                            {Object.entries(pricing.effective_rates).map(
                              ([dim, rate]) => (
                                <div
                                  key={dim}
                                  className='flex items-center justify-between font-mono'
                                >
                                  <span className='text-muted-foreground'>
                                    {dim}
                                  </span>
                                  <span>
                                    {atomsToDecimal(rate.numerator)}{' '}
                                    {pricing.currency} / {rate.denominator}
                                  </span>
                                </div>
                              )
                            )}
                          </div>
                        </div>
                      )
                    )}
                  </div>
                </SectionCard>

                <SectionCard
                  title='实时成本估算器'
                  description='按当前账户生效费率估算典型调用成本。'
                >
                  <div className='grid gap-3'>
                    <div className='grid gap-1.5'>
                      <Label htmlFor='calc-in'>输入 Token 数</Label>
                      <Input
                        id='calc-in'
                        value={inputTokens}
                        onChange={(event) => setInputTokens(event.target.value)}
                      />
                    </div>
                    <div className='grid gap-1.5'>
                      <Label htmlFor='calc-out'>输出 Token 数</Label>
                      <Input
                        id='calc-out'
                        value={outputTokens}
                        onChange={(event) =>
                          setOutputTokens(event.target.value)
                        }
                      />
                    </div>
                    <div className='grid gap-1.5'>
                      <Label htmlFor='calc-cache'>缓存命中 Token 数</Label>
                      <Input
                        id='calc-cache'
                        value={cachedTokens}
                        onChange={(event) =>
                          setCachedTokens(event.target.value)
                        }
                      />
                    </div>
                    <div className='rounded-lg border bg-muted/40 p-4'>
                      <div className='text-xs text-muted-foreground'>
                        预估总费用
                      </div>
                      <div className='mt-1 font-mono text-2xl font-semibold'>
                        {estimated.toFixed(6).replace(/\.?0+$/, '')} {currency}
                      </div>
                    </div>
                  </div>
                </SectionCard>
              </div>

              <SectionCard
                title='上游端点与实时健康'
                description='展示当前模型可用的上游供应商端点、实时熔断状态、延迟与吞吐及零数据留存（ZDR）标识。'
              >
                <QueryContent query={endpointsQuery}>
                  {({ endpoints }) =>
                    endpoints.length === 0 ? (
                      <p className='text-sm text-muted-foreground'>
                        暂无在线上游端点。
                      </p>
                    ) : (
                      <div className='grid gap-3 md:grid-cols-2'>
                        {endpoints.map((ep) => (
                          <div
                            key={ep.id}
                            className='space-y-2 rounded-md border p-3 text-xs'
                          >
                            <div className='flex items-center justify-between gap-2'>
                              <div className='font-medium'>
                                {ep.channel_name}{' '}
                                <span className='font-mono text-muted-foreground'>
                                  ({ep.provider})
                                </span>
                              </div>
                              <Badge
                                variant={
                                  ep.status === 'CLOSED'
                                    ? 'secondary'
                                    : 'destructive'
                                }
                              >
                                {ep.status === 'CLOSED' ? '健康' : ep.status}
                              </Badge>
                            </div>
                            <div className='font-mono text-muted-foreground'>
                              上游模型：{ep.upstream_model} · 优先级{' '}
                              {ep.priority} · 权重 {ep.weight}
                            </div>
                            <div className='flex flex-wrap gap-1.5'>
                              {ep.ewma_latency_ms !== null && (
                                <Badge variant='outline'>
                                  延迟 {Math.round(ep.ewma_latency_ms)} ms
                                </Badge>
                              )}
                              {ep.ewma_tokens_per_sec !== null && (
                                <Badge variant='outline'>
                                  吞吐 {ep.ewma_tokens_per_sec.toFixed(1)} tok/s
                                </Badge>
                              )}
                              {ep.zdr && <Badge variant='secondary'>ZDR</Badge>}
                              {ep.quantization && (
                                <Badge variant='outline'>
                                  {ep.quantization}
                                </Badge>
                              )}
                              {ep.data_collection === 'deny' && (
                                <Badge variant='secondary'>不收集数据</Badge>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )
                  }
                </QueryContent>
              </SectionCard>

              <SectionCard title='SDK 快速接入代码'>
                <Tabs defaultValue={sdkTabs[0]?.id} className='gap-3'>
                  <TabsList className='flex-wrap'>
                    {sdkTabs.map((tab) => (
                      <TabsTrigger key={tab.id} value={tab.id}>
                        {tab.label}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                  {sdkTabs.map((tab) => (
                    <TabsContent key={tab.id} value={tab.id}>
                      <div className='relative rounded-lg border bg-muted/40 p-4'>
                        <Button
                          size='sm'
                          variant='ghost'
                          className='absolute top-2 right-2'
                          onClick={() => void copy(tab.id, tab.code)}
                        >
                          {copiedId === tab.id ? <Check /> : <Copy />}
                          {copiedId === tab.id ? '已复制' : '复制'}
                        </Button>
                        <pre className='overflow-x-auto font-mono text-xs leading-relaxed'>
                          {tab.code}
                        </pre>
                      </div>
                    </TabsContent>
                  ))}
                </Tabs>
              </SectionCard>
            </>
          )
        }}
      </QueryContent>
    </PageLayout>
  )
}
