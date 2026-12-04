import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { marketplaceApi } from '@/api'
import { formatDateTime } from '@/lib/datetime'
import { useWorkspace } from '@/hooks/use-workspace'
import { Badge } from '@/components/ui/badge'
import { DetailList } from '@/components/display/detail-list'
import {
  ApiForm,
  SelectField,
  SwitchField,
  TextareaField,
} from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'

const schema = z.object({
  default_provider_sort: z.enum(['default', 'price', 'latency', 'throughput']),
  allowed_providers_text: z.string(),
  ignored_providers_text: z.string(),
  fallback_models_text: z.string(),
  zdr_only: z.boolean(),
})

function splitList(raw: string) {
  return raw
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

export function PreferencesPage() {
  const workspace = useWorkspace()
  const accountId = workspace.billingAccountId
  const canEdit = ['OWNER', 'ADMIN', 'DEVELOPER'].includes(
    workspace.org?.role ?? ''
  )
  const query = useQuery({
    queryKey: ['client-preferences', accountId],
    queryFn: () => marketplaceApi.getPreferences(accountId!),
    enabled: Boolean(accountId),
  })

  return (
    <PageLayout
      title='路由与隐私偏好'
      description='为当前计费账户配置 OpenRouter 风格的默认供应商排序、允许/屏蔽列表、跨模型回退以及零数据留存（ZDR）偏好，并实时同步至推理网关生效。'
    >
      <SectionCard title='默认路由偏好'>
        <QueryContent query={query}>
          {(prefs) => (
            <div className='space-y-4'>
              <div className='flex flex-wrap items-center gap-2 text-xs text-muted-foreground'>
                <Badge variant={prefs.gateway_synced ? 'secondary' : 'outline'}>
                  {prefs.gateway_synced
                    ? '已同步至网关实时生效'
                    : '待同步（计费账户首次激活后自动同步）'}
                </Badge>
                <span>最近更新：{formatDateTime(prefs.updated_at)}</span>
              </div>

              {canEdit ? (
                <ApiForm
                  key={prefs.updated_at ?? 'init'}
                  schema={schema}
                  defaultValues={{
                    default_provider_sort: prefs.default_provider_sort,
                    allowed_providers_text: prefs.allowed_providers.join('\n'),
                    ignored_providers_text: prefs.ignored_providers.join('\n'),
                    fallback_models_text: prefs.fallback_models.join('\n'),
                    zdr_only: prefs.zdr_only,
                  }}
                  submitText='保存并同步至网关'
                  successText='路由偏好已保存并同步至网关'
                  refresh={['client-preferences']}
                  onSubmit={(values) =>
                    marketplaceApi.updatePreferences(accountId!, {
                      default_provider_sort: values.default_provider_sort,
                      allowed_providers: splitList(
                        values.allowed_providers_text
                      ),
                      ignored_providers: splitList(
                        values.ignored_providers_text
                      ),
                      fallback_models: splitList(values.fallback_models_text),
                      zdr_only: values.zdr_only,
                    })
                  }
                >
                  {({ control }) => (
                    <>
                      <div className='full'>
                        <SelectField
                          control={control}
                          name='default_provider_sort'
                          label='默认供应商排序策略'
                          options={[
                            {
                              value: 'default',
                              label: '网关默认（权重 + 健康）',
                            },
                            {
                              value: 'price',
                              label: '最低价格优先（price / :floor）',
                            },
                            {
                              value: 'latency',
                              label: '最低延迟优先（latency）',
                            },
                            {
                              value: 'throughput',
                              label: '最高吞吐优先（throughput / :nitro）',
                            },
                          ]}
                        />
                      </div>
                      <TextareaField
                        control={control}
                        name='allowed_providers_text'
                        label='仅允许的供应商（每行一个，留空表示不限）'
                        description='例如每行填写 deepseek、minimax。'
                        rows={4}
                      />
                      <TextareaField
                        control={control}
                        name='ignored_providers_text'
                        label='屏蔽的供应商（每行一个）'
                        rows={4}
                      />
                      <div className='full'>
                        <TextareaField
                          control={control}
                          name='fallback_models_text'
                          label='默认回退模型列表（最多 10 个，每行一个）'
                          description='例如每行填写一个备选模型 ID。'
                          rows={3}
                        />
                      </div>
                      <div className='full'>
                        <SwitchField
                          control={control}
                          name='zdr_only'
                          label='仅使用零数据留存（Zero Data Retention）端点'
                        />
                      </div>
                    </>
                  )}
                </ApiForm>
              ) : (
                <div className='space-y-3'>
                  <DetailList
                    items={[
                      {
                        label: '默认供应商排序',
                        value: prefs.default_provider_sort,
                      },
                      {
                        label: '仅允许的供应商',
                        value:
                          prefs.allowed_providers.length > 0
                            ? prefs.allowed_providers.join(', ')
                            : '不限',
                      },
                      {
                        label: '屏蔽的供应商',
                        value:
                          prefs.ignored_providers.length > 0
                            ? prefs.ignored_providers.join(', ')
                            : '无',
                      },
                      {
                        label: '默认回退模型',
                        value:
                          prefs.fallback_models.length > 0
                            ? prefs.fallback_models.join(', ')
                            : '无',
                      },
                      {
                        label: '仅使用 ZDR 端点',
                        value: prefs.zdr_only ? '是' : '否',
                      },
                    ]}
                  />
                  <p className='text-xs text-muted-foreground'>
                    仅 OWNER / ADMIN / DEVELOPER 角色可修改路由偏好。
                  </p>
                </div>
              )}
            </div>
          )}
        </QueryContent>
      </SectionCard>
    </PageLayout>
  )
}
