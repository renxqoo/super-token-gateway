import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { marketplaceApi } from '@/api'
import { type ModelCapability } from '@gateway/ai/values'
import { Terminal } from 'lucide-react'
import { generateSdkTabs } from '@/lib/sdk-snippets'
import { useWorkspace } from '@/hooks/use-workspace'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { SdkExamples } from '@/components/display/sdk-examples'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { modelCapabilityLabels } from './model-capabilities'
import {
  estimateModelCost,
  formatModelRate,
  rateDimensionMeta,
  resolveModelRates,
} from './model-pricing'

function capabilityLabel(value: string) {
  return Object.hasOwn(modelCapabilityLabels, value)
    ? modelCapabilityLabels[value as ModelCapability]
    : value
}

export function ModelDetailPage({ modelName }: { modelName: string }) {
  const workspace = useWorkspace()
  const [inputTokens, setInputTokens] = useState('100000')
  const [outputTokens, setOutputTokens] = useState('20000')
  const [cacheReadTokens, setCacheReadTokens] = useState('0')
  const [reasoningTokens, setReasoningTokens] = useState('0')

  const query = useQuery({
    queryKey: ['client-models'],
    queryFn: () => marketplaceApi.listModels(),
  })

  const model = useMemo(
    () =>
      (query.data?.items ?? []).find((item) => item.public_id === modelName) ??
      null,
    [query.data, modelName]
  )

  const baseUrl =
    import.meta.env.VITE_GATEWAY_PUBLIC_URL ?? 'http://127.0.0.1:8080'

  return (
    <PageLayout
      title={model?.display_name ?? modelName}
      description='查看模型规格、当前组织币种费率、费用估算与多语言 SDK 接入代码。'
      actions={
        <div className='flex flex-wrap gap-2'>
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
        {() => {
          if (!model) {
            return (
              <SectionCard title='未找到模型'>
                <p className='text-sm text-muted-foreground'>
                  模型 <code>{modelName}</code> 不存在或已下线。
                </p>
              </SectionCard>
            )
          }
          const { rates, effectiveCurrency, fallbackToUsd } = resolveModelRates(
            model,
            workspace.currency
          )
          const activeDimensions = rateDimensionMeta.filter(
            (dim) => rates?.[dim.key] !== undefined
          )
          const estimated = estimateModelCost(rates, effectiveCurrency, {
            inputTokens: Number(inputTokens) || 0,
            outputTokens: Number(outputTokens) || 0,
            cacheReadTokens: Number(cacheReadTokens) || 0,
            reasoningTokens: Number(reasoningTokens) || 0,
          })
          const sdkTabs = generateSdkTabs(baseUrl, model.public_id, [
            'chat',
            'responses',
            'messages',
            'gemini',
            ...(model.capabilities.includes('image') ? ['images'] : []),
            ...(model.capabilities.includes('video') ? ['videos'] : []),
            ...(model.capabilities.includes('audio') ? ['speech'] : []),
            ...(model.capabilities.includes('music') ? ['music'] : []),
            ...(model.capabilities.includes('embedding') ? ['embeddings'] : []),
            ...(model.capabilities.includes('rerank') ? ['rerank'] : []),
          ])

          return (
            <>
              <SectionCard title='基础规格'>
                <DetailList
                  items={[
                    { label: '显示名称', value: model.display_name },
                    {
                      label: '模型 ID',
                      value: <CopyableText value={model.public_id} />,
                    },
                    { label: '供应商家族', value: model.provider_family },
                    {
                      label: '上下文窗口',
                      value: `${model.context_window.toLocaleString()} tokens`,
                    },
                    {
                      label: '最大输出',
                      value: `${model.max_output_tokens.toLocaleString()} tokens`,
                    },
                    {
                      label: '可用上游路由',
                      value: `${model.available_routes} 条`,
                    },
                    {
                      label: '模型能力',
                      value: (
                        <div className='flex flex-wrap gap-1'>
                          {model.capabilities.map((cap) => (
                            <Badge key={cap} variant='secondary'>
                              {capabilityLabel(cap)}
                            </Badge>
                          ))}
                        </div>
                      ),
                    },
                  ]}
                />
              </SectionCard>

              <div className='grid grid-cols-1 items-start gap-6 xl:grid-cols-2'>
                <SectionCard
                  title={`价目表（${effectiveCurrency}）`}
                  description={
                    fallbackToUsd
                      ? '当前组织使用 POINTS 结算，该模型暂未配置独立积分价，展示 USD 基准价供参考。'
                      : model.pricing
                        ? `当前生效定价版本 v${model.pricing.version}`
                        : '暂未发布定价目录'
                  }
                >
                  {activeDimensions.length === 0 ? (
                    <p className='text-sm text-muted-foreground'>
                      暂未配置计费单价。
                    </p>
                  ) : (
                    <DetailList
                      items={activeDimensions.map((dim) => ({
                        label: `${dim.label}（${dim.perUnitLabel}）`,
                        value: (
                          <span className='font-mono font-medium'>
                            {formatModelRate(rates, dim.key, effectiveCurrency)}
                          </span>
                        ),
                      }))}
                    />
                  )}
                </SectionCard>

                <SectionCard
                  title='费用估算器'
                  description='输入预估 Token 数，快速计算按当前目录价目产生的推理费用。'
                >
                  <div className='grid gap-3 sm:grid-cols-2'>
                    <div className='grid gap-1.5'>
                      <Label htmlFor='est-in'>输入 Token</Label>
                      <Input
                        id='est-in'
                        value={inputTokens}
                        onChange={(event) => setInputTokens(event.target.value)}
                      />
                    </div>
                    <div className='grid gap-1.5'>
                      <Label htmlFor='est-out'>输出 Token</Label>
                      <Input
                        id='est-out'
                        value={outputTokens}
                        onChange={(event) =>
                          setOutputTokens(event.target.value)
                        }
                      />
                    </div>
                    <div className='grid gap-1.5'>
                      <Label htmlFor='est-cache'>缓存读取 Token</Label>
                      <Input
                        id='est-cache'
                        value={cacheReadTokens}
                        onChange={(event) =>
                          setCacheReadTokens(event.target.value)
                        }
                      />
                    </div>
                    <div className='grid gap-1.5'>
                      <Label htmlFor='est-reason'>推理 Token</Label>
                      <Input
                        id='est-reason'
                        value={reasoningTokens}
                        onChange={(event) =>
                          setReasoningTokens(event.target.value)
                        }
                      />
                    </div>
                  </div>
                  <div className='mt-4 flex items-center justify-between rounded-md border bg-muted/30 px-4 py-3'>
                    <span className='text-sm text-muted-foreground'>
                      预估费用
                    </span>
                    <span className='font-mono text-lg font-semibold'>
                      {estimated}
                    </span>
                  </div>
                </SectionCard>
              </div>

              <SectionCard title='SDK 快速接入代码'>
                <SdkExamples tabs={sdkTabs} />
              </SectionCard>
            </>
          )
        }}
      </QueryContent>
    </PageLayout>
  )
}
