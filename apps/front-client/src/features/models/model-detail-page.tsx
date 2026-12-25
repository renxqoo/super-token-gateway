import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { marketplaceApi } from '@/api'
import { type ModelCapability } from '@gateway/ai/values'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { DetailList } from '@gateway/console-ui/display/detail-list'
import { resolveGatewayPublicOrigin } from '@gateway/console-ui/lib/gateway-origin'
import {
  toCurrencyMap,
  type CurrencyMetadata,
} from '@gateway/console-ui/lib/money'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Sparkles, Terminal } from 'lucide-react'
import { generateSdkTabs } from '@/lib/sdk-snippets'
import { useCurrencies } from '@/hooks/use-currencies'
import { useWorkspace } from '@/hooks/use-workspace'
import { SdkExamples } from '@/components/display/sdk-examples'
import { PageLayout } from '@/components/page/page-layout'
import { modelCapabilityLabels } from './model-capabilities'
import { ModelCostEstimate } from './model-cost-estimate'
import { ModelEndpointsCard } from './model-endpoints-card'
import { ModelPriceMatrix } from './model-price-matrix'
import { getActiveTimeWindowModifiers } from './model-pricing'
import { formatModifierMultiplier } from './model-pricing-format'

function capabilityLabel(value: string) {
  return Object.hasOwn(modelCapabilityLabels, value)
    ? modelCapabilityLabels[value as ModelCapability]
    : value
}

export function ModelDetailPage({ modelName }: { modelName: string }) {
  const workspace = useWorkspace()
  const { byCode } = useCurrencies()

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

  const model = useMemo(
    () =>
      (query.data?.items ?? []).find((item) => item.public_id === modelName) ??
      null,
    [query.data, modelName]
  )

  const baseUrl = resolveGatewayPublicOrigin(
    import.meta.env.VITE_GATEWAY_PUBLIC_URL
  )

  const hasPricing = Boolean(
    model?.pricing && model.pricing.rate_cards.length > 0
  )

  return (
    <PageLayout
      title={model?.display_name ?? modelName}
      description='查看模型规格、多模态价格矩阵、实时峰谷折扣、在线费用估算器与多语言 SDK 接入代码。'
      actions={
        <div className='flex flex-wrap gap-2'>
          <Button variant='outline' asChild>
            <Link to='/models'>返回模型市场</Link>
          </Button>
          {model && !hasPricing ? (
            <Button
              disabled
              title='暂未发布定价，暂不可调用'
              className='opacity-60'
            >
              <Terminal /> 在 Playground 中试用
            </Button>
          ) : (
            <Button asChild>
              <Link to='/playground' search={{ model: modelName }}>
                <Terminal /> 在 Playground 中试用
              </Link>
            </Button>
          )}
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

          const activeModifiers = getActiveTimeWindowModifiers(model)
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
                    ...(activeModifiers.length > 0
                      ? [
                          {
                            label: '实时峰谷状态',
                            value: (
                              <div className='flex flex-wrap gap-1.5'>
                                {activeModifiers.map((mod) => (
                                  <Badge
                                    key={mod.id}
                                    className='gap-1 bg-emerald-600 text-white hover:bg-emerald-600'
                                  >
                                    <Sparkles className='size-3' />
                                    {mod.name} · {formatModifierMultiplier(mod)}
                                  </Badge>
                                ))}
                              </div>
                            ),
                          },
                        ]
                      : []),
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
                <ModelPriceMatrix
                  pricing={model.pricing}
                  orgCurrency={workspace.currency}
                  currencies={currencies}
                  isPersonal={workspace.isPersonal}
                />

                <ModelCostEstimate
                  pricing={model.pricing}
                  orgCurrency={workspace.currency}
                  currencies={currencies}
                  modelPublicId={model.public_id}
                />
              </div>

              <ModelEndpointsCard
                modelPublicId={model.public_id}
                currency={workspace.currency}
                enabled={!workspace.loading}
              />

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
