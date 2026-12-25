import { useMemo } from 'react'
import { z } from 'zod'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery } from '@tanstack/react-query'
import { enterpriseApi, marketplaceApi } from '@/api'
import { ErrorAlert } from '@gateway/console-ui/display/error-alert'
import {
  MultiSelectField,
  SelectField,
  SwitchField,
  TagInputField,
} from '@gateway/console-ui/form'
import { useApiMutation } from '@gateway/console-ui/hooks/use-api-mutation'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { formatTagList, parseTagList } from '@gateway/console-ui/lib/tags'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { Form } from '@gateway/console-ui/ui/form'
import { Loader2, Lock } from 'lucide-react'
import {
  type OrgProviderSort,
  type OrgRoutingPreferences,
} from '@/api/enterprise'
import { useWorkspace } from '@/hooks/use-workspace'
import { PageLayout } from '@/components/page/page-layout'

const providerListSchema = (label: string) =>
  z.string().superRefine((raw, ctx) => {
    const items = parseTagList(raw)
    if (items.length > 64) {
      ctx.addIssue({
        code: 'custom',
        message: `${label}最多配置 64 项`,
      })
    }
    if (items.some((item) => item.length > 120)) {
      ctx.addIssue({
        code: 'custom',
        message: `${label}每项长度不能超过 120 个字符`,
      })
    }
  })

const preferencesFormSchema = z.object({
  default_provider_sort: z.enum(['default', 'price', 'latency', 'throughput']),
  zdr_only: z.boolean(),
  allowed_providers_text: providerListSchema('允许的上游列表'),
  ignored_providers_text: providerListSchema('屏蔽的上游列表'),
  fallback_models: z
    .array(z.string().trim().min(1).max(150))
    .max(16, '默认回退模型最多配置 16 个'),
})

type PreferencesFormValues = z.infer<typeof preferencesFormSchema>

const sortOptions: { value: OrgProviderSort; label: string }[] = [
  { value: 'default', label: '默认排序（平台优先级与权重）' },
  { value: 'price', label: '最低价格优先（price）' },
  { value: 'latency', label: '最低延迟优先（latency）' },
  { value: 'throughput', label: '最高吞吐优先（throughput）' },
]

function PreferencesForm({
  orgId,
  preferences,
  canEdit,
  modelOptions,
}: {
  orgId: string
  preferences: OrgRoutingPreferences
  canEdit: boolean
  modelOptions: { value: string; label: string }[]
}) {
  const form = useForm<PreferencesFormValues>({
    resolver: zodResolver(preferencesFormSchema),
    defaultValues: {
      default_provider_sort: preferences.default_provider_sort,
      zdr_only: preferences.zdr_only,
      allowed_providers_text: formatTagList(preferences.allowed_providers),
      ignored_providers_text: formatTagList(preferences.ignored_providers),
      fallback_models: preferences.fallback_models,
    },
  })

  const mutation = useApiMutation({
    mutationFn: (values: PreferencesFormValues) =>
      enterpriseApi.updatePreferences(orgId, {
        default_provider_sort: values.default_provider_sort,
        zdr_only: values.zdr_only,
        allowed_providers: parseTagList(values.allowed_providers_text),
        ignored_providers: parseTagList(values.ignored_providers_text),
        fallback_models: [...new Set(values.fallback_models)],
        playground_presets: preferences.playground_presets,
      }),
    successText: '路由偏好已保存并即时生效',
    refresh: ['client-org-preferences'],
    inlineError: true,
  })

  return (
    <Form {...form}>
      <form
        noValidate
        className='space-y-4'
        onSubmit={(event) => {
          event.stopPropagation()
          void form.handleSubmit((values) => {
            if (canEdit && !mutation.isPending) mutation.mutate(values)
          })(event)
        }}
      >
        <fieldset
          disabled={!canEdit || mutation.isPending}
          className='grid min-w-0 gap-4 sm:grid-cols-2 [&>.full]:sm:col-span-2'
        >
          <SelectField
            control={form.control}
            name='default_provider_sort'
            label='默认路由策略'
            description='当推理请求未显式指定路由排序参数时使用的默认上游选择策略。'
            options={sortOptions}
          />
          <div className='flex items-start pt-6'>
            <div className='w-full'>
              <SwitchField
                control={form.control}
                name='zdr_only'
                label='仅使用零数据保留（ZDR）上游'
                description='开启后将过滤非 ZDR 上游端点，确保请求数据不被上游留存或用于训练。'
              />
            </div>
          </div>
          <div className='full'>
            <TagInputField
              control={form.control}
              name='allowed_providers_text'
              label='允许的上游列表（白名单，逗号分隔）'
              placeholder='例如：openai, anthropic（留空表示允许全部上游）'
              description='填写渠道标签或提供商预设名，多个值用英文逗号分隔；留空时不限制允许上游。'
            />
          </div>
          <div className='full'>
            <TagInputField
              control={form.control}
              name='ignored_providers_text'
              label='屏蔽的上游列表（黑名单，逗号分隔）'
              placeholder='例如：azure-east, legacy-proxy'
              description='路由调度时将跳过列表中指定的上游渠道标签或提供商。'
            />
          </div>
          <div className='full'>
            <MultiSelectField
              control={form.control}
              name='fallback_models'
              label='默认回退模型列表（最多 16 个）'
              description='主模型所有健康路由不可用时，按所选顺序自动尝试的备用模型。'
              options={modelOptions}
              allowCustom
            />
          </div>
        </fieldset>

        {mutation.isError && <ErrorAlert error={mutation.error} write />}

        <div className='flex flex-wrap items-center justify-between gap-2 pt-2'>
          <span className='text-xs text-muted-foreground'>
            最近更新：{formatDateTime(preferences.updated_at)}
          </span>
          {canEdit && (
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending && <Loader2 className='animate-spin' />}
              保存路由偏好
            </Button>
          )}
        </div>
      </form>
    </Form>
  )
}

export function PreferencesPage() {
  const workspace = useWorkspace()
  const orgId = workspace.orgId

  const prefsQuery = useQuery({
    queryKey: ['client-org-preferences', orgId],
    queryFn: () => enterpriseApi.getPreferences(orgId!),
    enabled: Boolean(orgId),
  })

  const modelsQuery = useQuery({
    queryKey: ['client-models', workspace.currency],
    queryFn: () => marketplaceApi.listModels({ currency: workspace.currency }),
  })

  const modelOptions = useMemo(
    () =>
      (modelsQuery.data?.items ?? []).map((item) => ({
        value: item.public_id,
        label: `${item.display_name || item.public_id} (${item.public_id})`,
      })),
    [modelsQuery.data]
  )

  return (
    <PageLayout
      title='路由偏好设置'
      description={
        workspace.isPersonal
          ? '为当前账户配置默认上游路由排序策略、零数据保留（ZDR）要求、上游黑白名单与默认回退模型。保存后通过配置纪元即时集群热生效。'
          : '为当前组织配置默认上游路由排序策略、零数据保留（ZDR）要求、上游黑白名单与默认回退模型。保存后通过配置纪元即时集群热生效。'
      }
    >
      {!workspace.isOrgAdmin && orgId && (
        <Alert data-testid='preferences-readonly-alert'>
          <Lock className='size-4' />
          <AlertTitle>当前为只读视图</AlertTitle>
          <AlertDescription>
            你当前在组织中的角色为成员（MEMBER），仅组织所有者（OWNER）或管理员（ADMIN）可修改路由偏好。
          </AlertDescription>
        </Alert>
      )}

      {orgId ? (
        <SectionCard
          title={
            workspace.isPersonal ? '账户级默认路由规则' : '组织级默认路由规则'
          }
        >
          <QueryContent query={prefsQuery}>
            {({ preferences }) => (
              <PreferencesForm
                key={`${orgId}:${preferences.updated_at}`}
                orgId={orgId}
                preferences={preferences}
                canEdit={workspace.isOrgAdmin}
                modelOptions={modelOptions}
              />
            )}
          </QueryContent>
        </SectionCard>
      ) : (
        <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
          正在加载当前工作空间…
        </div>
      )}
    </PageLayout>
  )
}
