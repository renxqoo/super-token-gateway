import { generateSdkTabs, type SdkTab } from '@/lib/sdk-snippets'
import { Badge } from '@/components/ui/badge'
import { DetailList } from '@/components/display/detail-list'
import { SdkExamples } from '@/components/display/sdk-examples'
import { PageLayout } from '@/components/page/page-layout'
import { SectionCard } from '@/components/page/section-card'

function buildMetadataAndAsyncTabs(baseUrl: string): SdkTab[] {
  const base = baseUrl.replace(/\/+$/, '')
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
      code: `curl -sS "${base}/v1/models/openai%2Fgpt-4o/endpoints" \\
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
  const baseUrl =
    import.meta.env.VITE_GATEWAY_PUBLIC_URL ?? 'http://127.0.0.1:8080'
  const tabs = generateSdkTabs(baseUrl, 'gpt-4o', [
    'chat',
    'responses',
    'messages',
    'gemini',
    'embeddings',
  ])
  const metadataTabs = buildMetadataAndAsyncTabs(baseUrl)

  return (
    <PageLayout
      title='API 接入文档'
      description='使用组织 API Key 调用统一多协议推理网关，查看标准端点、元数据查询、异步任务轮询与多语言 SDK 示例。'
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

      <SectionCard title='多语言 SDK 快速上手'>
        <SdkExamples tabs={tabs} />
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
                label: '组织余额与赠金',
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
        description='无需修改业务代码，仅通过模型后缀、请求参数或组织路由偏好即可启用按价/按吞吐路由与故障回退。'
      >
        <div className='grid gap-4 md:grid-cols-2'>
          <div className='space-y-2 rounded-lg border p-4'>
            <div className='flex items-center gap-2'>
              <Badge>模型后缀</Badge>
              <code className='font-mono text-xs'>:floor / :nitro</code>
            </div>
            <p className='text-sm text-muted-foreground'>
              使用 <code>model:floor</code> 按最低成本路由，使用{' '}
              <code>model:nitro</code> 优先选择输出吞吐最高的健康上游渠道。
            </p>
          </div>
          <div className='space-y-2 rounded-lg border p-4'>
            <div className='flex items-center gap-2'>
              <Badge>动态多币种结算</Badge>
              <code className='font-mono text-xs'>CNY / USD / POINTS</code>
            </div>
            <p className='text-sm text-muted-foreground'>
              每个组织绑定独立结算币种（零流水前可切换），扣费按订阅额度 →
              有效赠金 → 现金余额的优先级原子执行。
            </p>
          </div>
        </div>
      </SectionCard>
    </PageLayout>
  )
}
