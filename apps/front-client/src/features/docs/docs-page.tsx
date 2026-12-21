import { generateSdkTabs } from '@/lib/sdk-snippets'
import { Badge } from '@/components/ui/badge'
import { DetailList } from '@/components/display/detail-list'
import { SdkExamples } from '@/components/display/sdk-examples'
import { PageLayout } from '@/components/page/page-layout'
import { SectionCard } from '@/components/page/section-card'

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

  return (
    <PageLayout
      title='API 接入文档'
      description='使用组织 API Key 调用统一多协议推理网关，查看标准端点、鉴权头与多语言 SDK 示例。'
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
        title='智能路由与扩展能力'
        description='无需修改业务代码，仅通过模型后缀或请求参数即可启用按价/按吞吐路由与故障回退。'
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
              <Badge>双币种结算</Badge>
              <code className='font-mono text-xs'>USD / POINTS</code>
            </div>
            <p className='text-sm text-muted-foreground'>
              每个组织绑定不可变结算币种，扣费按订阅额度 → 有效赠金 →
              现金余额的优先级原子执行。
            </p>
          </div>
        </div>
      </SectionCard>
    </PageLayout>
  )
}
