import { useQuery } from '@tanstack/react-query'
import { authApi } from '@/api'
import { generateSdkTabs } from '@/lib/sdk-snippets'
import { Badge } from '@/components/ui/badge'
import { DetailList } from '@/components/display/detail-list'
import { SdkExamples } from '@/components/display/sdk-examples'
import { PageLayout } from '@/components/page/page-layout'
import { SectionCard } from '@/components/page/section-card'

export function DocsPage() {
  const metaQuery = useQuery({
    queryKey: ['portal-meta'],
    queryFn: authApi.getMeta,
  })
  const baseUrl = metaQuery.data?.gateway_public_url ?? 'http://127.0.0.1:8080'
  const tabs = generateSdkTabs(baseUrl, 'gpt-4o', [
    'chat',
    'responses',
    'messages',
    'gemini',
    'embeddings',
  ])
  return (
    <PageLayout
      title='API 接入文档'
      description='一个 API Key 同时兼容 OpenAI Chat、OpenAI Responses、Anthropic Messages 与 Google Gemini 四大主流协议，并支持跨协议自动转换。'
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
                  $KEY)
                </code>
              ),
            },
            {
              label: 'OpenAI Responses',
              value: (
                <code className='font-mono'>
                  POST {baseUrl}/v1/responses (Authorization: Bearer $KEY)
                </code>
              ),
            },
            {
              label: 'Anthropic Messages',
              value: (
                <code className='font-mono'>
                  POST {baseUrl}/v1/messages (x-api-key: $KEY,
                  anthropic-version: 2023-06-01)
                </code>
              ),
            },
            {
              label: 'Google Gemini',
              value: (
                <code className='font-mono'>
                  POST {baseUrl}/v1beta/models/&#123;model&#125;:generateContent
                  (x-goog-api-key: $KEY)
                </code>
              ),
            },
            {
              label: 'Token 估算与元数据',
              value: (
                <span className='font-mono text-xs'>
                  GET /v1/models · GET /v1/key · GET /v1/credits · GET
                  /v1/generations/:id · POST /v1/messages/count_tokens · POST
                  /v1/responses/input_tokens · POST
                  /v1beta/models/:model:countTokens
                </span>
              ),
            },
          ]}
        />
      </SectionCard>

      <SectionCard title='多语言 SDK 快速上手'>
        <SdkExamples tabs={tabs} />
      </SectionCard>

      <SectionCard
        title='OpenRouter / LiteLLM 高级路由扩展'
        description='无需修改业务代码，仅通过模型后缀、请求体参数或 Header 即可启用智能路由与容灾。'
      >
        <div className='grid gap-4 md:grid-cols-2'>
          <div className='space-y-2 rounded-lg border p-4'>
            <div className='flex items-center gap-2'>
              <Badge>模型后缀</Badge>
              <code className='font-mono text-xs'>:floor / :nitro</code>
            </div>
            <p className='text-sm text-muted-foreground'>
              使用 <code>model:floor</code> 自动按最低成本路由，使用{' '}
              <code>model:nitro</code> 优先选择输出 Token 吞吐率最高的健康渠道。
            </p>
          </div>
          <div className='space-y-2 rounded-lg border p-4'>
            <div className='flex items-center gap-2'>
              <Badge>跨模型回退</Badge>
              <code className='font-mono text-xs'>models: [...]</code>
            </div>
            <p className='text-sm text-muted-foreground'>
              在请求体传入 <code>models</code>{' '}
              数组，主模型失败且执行状态允许回退时依次尝试备选模型，并在响应头{' '}
              <code>x-gateway-routed-model</code> 返回实际路由模型。
            </p>
          </div>
          <div className='space-y-2 rounded-lg border p-4'>
            <div className='flex items-center gap-2'>
              <Badge>供应商偏好</Badge>
              <code className='font-mono text-xs'>
                provider: &#123; order, only, ignore, sort &#125;
              </code>
            </div>
            <p className='text-sm text-muted-foreground'>
              精确指定优先供应商顺序、白名单、黑名单、排序策略（
              <code>price</code> / <code>latency</code> /{' '}
              <code>throughput</code>）以及是否允许回退。
            </p>
          </div>
          <div className='space-y-2 rounded-lg border p-4'>
            <div className='flex items-center gap-2'>
              <Badge>缓存亲和性</Badge>
              <code className='font-mono text-xs'>
                prompt_cache_key / x-session-id
              </code>
            </div>
            <p className='text-sm text-muted-foreground'>
              相同会话自动粘滞路由到上次命中的健康渠道，最大化 Prompt Cache
              命中率并降低推理成本。
            </p>
          </div>
        </div>
      </SectionCard>
    </PageLayout>
  )
}
