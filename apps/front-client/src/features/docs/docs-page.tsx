import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { marketplaceApi } from '@/api'
import { DetailList } from '@gateway/console-ui/display/detail-list'
import { resolveGatewayPublicOrigin } from '@gateway/console-ui/lib/gateway-origin'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import { Badge } from '@gateway/console-ui/ui/badge'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { generateSdkTabs, type SdkTab } from '@/lib/sdk-snippets'
import { useWorkspace } from '@/hooks/use-workspace'
import { SdkExamples } from '@/components/display/sdk-examples'
import { PageLayout } from '@/components/page/page-layout'

function buildMetadataAndAsyncTabs(baseUrl: string, modelId: string): SdkTab[] {
  const base = baseUrl.replace(/\/+$/, '')
  const encodedModel = encodeURIComponent(modelId)
  return [
    {
      id: 'v1-key',
      label: 'GET /v1/key',
      code: `curl -sS "${base}/v1/key" \\
  -H "Authorization: Bearer $STG_API_KEY"`,
    },
    {
      id: 'v1-credits',
      label: 'GET /v1/credits',
      code: `curl -sS "${base}/v1/credits" \\
  -H "Authorization: Bearer $STG_API_KEY"`,
    },
    {
      id: 'v1-generation',
      label: 'GET /v1/generation',
      code: `curl -sS "${base}/v1/generation?id=<REQUEST_ID>" \\
  -H "Authorization: Bearer $STG_API_KEY"`,
    },
    {
      id: 'v1-model-endpoints',
      label: 'GET /v1/models/:id/endpoints',
      code: `curl -sS "${base}/v1/models/${encodedModel}/endpoints" \\
  -H "Authorization: Bearer $STG_API_KEY"`,
    },
    {
      id: 'v1-videos-async',
      label: '/v1/videos 异步轮询',
      code: `TASK_ID=$(curl -sS -X POST "${base}/v1/videos" \\
  -H "Authorization: Bearer $STG_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"sora-2","prompt":"Ocean waves at golden hour","ratio":"16:9"}' \\
  | jq -r '.id')

curl -sS "${base}/v1/videos/$TASK_ID" \\
  -H "Authorization: Bearer $STG_API_KEY"

curl -sS -X POST "${base}/v1/videos/$TASK_ID/cancel" \\
  -H "Authorization: Bearer $STG_API_KEY"`,
    },
  ]
}

export function DocsPage() {
  const workspace = useWorkspace()
  const baseUrl = resolveGatewayPublicOrigin(
    import.meta.env.VITE_GATEWAY_PUBLIC_URL
  )
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null)

  const modelsQuery = useQuery({
    queryKey: ['client-models', workspace.currency],
    queryFn: () => marketplaceApi.listModels({ currency: workspace.currency }),
    enabled: !workspace.loading,
  })

  const availableModels = useMemo(
    () => (modelsQuery.data?.items ?? []).filter((item) => item.enabled),
    [modelsQuery.data]
  )

  const defaultModelId = useMemo(() => {
    const firstPriced = availableModels.find(
      (item) => item.pricing && item.pricing.rate_cards.length > 0
    )
    return firstPriced?.public_id ?? availableModels[0]?.public_id ?? 'gpt-4o'
  }, [availableModels])

  const activeModelId = useMemo(() => {
    if (
      selectedModelId &&
      availableModels.some((item) => item.public_id === selectedModelId)
    ) {
      return selectedModelId
    }
    return defaultModelId
  }, [selectedModelId, availableModels, defaultModelId])

  const catalogEmbeddingModel = useMemo(
    () =>
      availableModels.find(
        (item) =>
          item.capabilities.includes('embedding') ||
          item.capabilities.includes('embeddings') ||
          Boolean(item.allowed_operations?.includes('embeddings'))
      ) ?? null,
    [availableModels]
  )
  const embeddingModelId =
    catalogEmbeddingModel?.public_id ?? 'text-embedding-3-small'

  const tabs = useMemo(
    () =>
      generateSdkTabs(
        baseUrl,
        activeModelId,
        ['chat', 'responses', 'messages', 'gemini', 'embeddings'],
        { embeddingModel: embeddingModelId }
      ),
    [baseUrl, activeModelId, embeddingModelId]
  )
  const metadataTabs = useMemo(
    () => buildMetadataAndAsyncTabs(baseUrl, activeModelId),
    [baseUrl, activeModelId]
  )

  const keyScopeLabel = workspace.isPersonal ? '个人' : '组织'
  const accountScopeLabel = workspace.isPersonal ? '个人账户' : '组织'

  return (
    <PageLayout
      title='API 接入文档'
      description={`使用${keyScopeLabel} API Key 调用统一多协议推理网关，查看标准端点、元数据查询、异步任务轮询与多语言 SDK 示例。`}
      actions={
        availableModels.length > 0 ? (
          <div className='flex items-center gap-2'>
            <span className='text-xs font-medium text-[var(--text-muted)]'>
              示例模型
            </span>
            <Select value={activeModelId} onValueChange={setSelectedModelId}>
              <SelectTrigger
                aria-label='选择示例模型'
                className='w-60 font-mono text-xs'
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {availableModels.map((item) => (
                  <SelectItem key={item.id} value={item.public_id}>
                    {item.display_name && item.display_name !== item.public_id
                      ? `${item.display_name} (${item.public_id})`
                      : item.public_id}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : undefined
      }
    >
      <SectionCard title='接入端点与认证方式'>
        <DetailList
          items={[
            {
              label: '网关基础地址',
              value: <code className='font-mono'>{baseUrl}</code>,
            },
            {
              label: 'OpenAI Chat Completions',
              value: (
                <code className='font-mono'>
                  POST {baseUrl}/v1/chat/completions (Authorization: Bearer
                  $STG_API_KEY)
                </code>
              ),
            },
            {
              label: 'OpenAI Responses',
              value: (
                <code className='font-mono'>
                  POST {baseUrl}/v1/responses (Authorization: Bearer
                  $STG_API_KEY)
                </code>
              ),
            },
            {
              label: 'Anthropic Messages',
              value: (
                <code className='font-mono'>
                  POST {baseUrl}/v1/messages (x-api-key: $STG_API_KEY,
                  anthropic-version: 2023-06-01)
                </code>
              ),
            },
            {
              label: 'Google Gemini',
              value: (
                <code className='font-mono'>
                  POST {baseUrl}/v1beta/models/&#123;model&#125;:generateContent
                  (x-goog-api-key: $STG_API_KEY)
                </code>
              ),
            },
          ]}
        />
      </SectionCard>

      <SectionCard
        title='多语言 SDK 快速上手'
        description={`以下示例均已自动填充当前示例模型 ${activeModelId}，切换上方模型可实时更新全部代码片段。`}
      >
        <div className='space-y-3'>
          <SdkExamples tabs={tabs} />
          {!catalogEmbeddingModel && (
            <p
              data-testid='docs-embedding-fallback-hint'
              className='text-xs text-[var(--text-muted)]'
            >
              提示：当前在线模型目录未检测到向量嵌入模型，Embeddings
              示例已使用占位模型 <code>text-embedding-3-small</code>
              ，实际调用前请替换为已启用的 Embedding 模型 ID。
            </p>
          )}
        </div>
      </SectionCard>

      <SectionCard
        title='元数据查询与异步任务接口'
        description='使用同一 API Key 自助查询密钥限额、钱包余额、单笔账单、模型可用上游端点以及视频异步任务状态。'
      >
        <div className='space-y-4'>
          <DetailList
            items={[
              {
                label: '密钥与成员配额',
                value: (
                  <code className='font-mono'>
                    GET {baseUrl}/v1/key — 返回限流、消费上限与绑定成员剩余配额
                  </code>
                ),
              },
              {
                label: `${accountScopeLabel}余额与赠金`,
                value: (
                  <code className='font-mono'>
                    GET {baseUrl}/v1/credits —
                    返回可用现金、赠金、订阅额度与累计用量
                  </code>
                ),
              },
              {
                label: '单笔请求计费查询',
                value: (
                  <code className='font-mono'>
                    GET {baseUrl}/v1/generation?id=&#123;request_id&#125; —
                    返回结算费用、Token 与延迟
                  </code>
                ),
              },
              {
                label: '模型上游端点列表',
                value: (
                  <code className='font-mono'>
                    GET {baseUrl}/v1/models/&#123;id&#125;/endpoints —
                    含斜杠模型 ID 请 URL 编码为 %2F
                  </code>
                ),
              },
              {
                label: '视频异步生成与轮询',
                value: (
                  <code className='font-mono'>
                    POST {baseUrl}/v1/videos → GET {baseUrl}
                    /v1/videos/&#123;task_id&#125; → POST /cancel
                  </code>
                ),
              },
            ]}
          />
          <SdkExamples tabs={metadataTabs} />
        </div>
      </SectionCard>

      <SectionCard
        title='智能路由与扩展能力'
        description={`无需修改业务代码，仅通过模型后缀、请求参数或${accountScopeLabel}路由偏好即可启用按价/按吞吐路由与故障回退。`}
      >
        <div className='grid gap-4 md:grid-cols-2'>
          <div className='space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-4'>
            <div className='flex items-center gap-2'>
              <Badge variant='brand'>模型后缀</Badge>
              <code className='font-mono text-xs'>:floor / :nitro</code>
            </div>
            <p className='text-sm text-[var(--text-secondary)]'>
              使用 <code>model:floor</code> 按最低成本路由，使用{' '}
              <code>model:nitro</code> 优先选择输出吞吐最高的健康上游渠道。
            </p>
          </div>
          <div className='space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-4'>
            <div className='flex items-center gap-2'>
              <Badge variant='brand'>动态多币种结算</Badge>
              <code className='font-mono text-xs'>CNY / USD / POINTS</code>
            </div>
            <p className='text-sm text-[var(--text-secondary)]'>
              每个{accountScopeLabel}
              绑定独立结算币种（零流水前可切换），扣费按订阅额度 → 有效赠金 →
              现金余额的优先级原子执行。
            </p>
          </div>
        </div>
      </SectionCard>
    </PageLayout>
  )
}
