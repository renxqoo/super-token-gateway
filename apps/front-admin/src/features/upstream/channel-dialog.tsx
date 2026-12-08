import { z } from 'zod'
import { upstreamApi } from '@/api'
import { type Channel } from '@/api/upstream'
import { prettyJson } from '@/lib/json'
import {
  httpUrlSchema,
  identifier,
  integer,
  jsonObjectText,
  optionalUuid,
  requiredText,
  uuidSchema,
} from '@/lib/validation'
import {
  ComboboxField,
  FormDialog,
  NumberField,
  PasswordField,
  SwitchField,
  TextField,
  TextareaField,
} from '@/components/form'
import {
  useBindableProviderPlugins,
  useUpstreamAccounts,
} from '@/features/shared/entity-options'

const schema = z.object({
  account_id: uuidSchema,
  name: requiredText('渠道名称', 120),
  kind: identifier('供应商类型'),
  provider_plugin_id: optionalUuid,
  base_url: httpUrlSchema,
  api_key: z.string().max(16_384, 'API Key 不能超过 16384 个字符'),
  rpm: integer('RPM', 1, 10_000_000),
  concurrency: integer('并发数', 1, 100_000),
  enabled: z.boolean(),
  routing_policy: jsonObjectText,
  adapter_config: jsonObjectText,
})

type ChannelDialogProps = { channel?: Channel; onClose: () => void }

export function ChannelDialog({ channel, onClose }: ChannelDialogProps) {
  const accounts = useUpstreamAccounts()
  const plugins = useBindableProviderPlugins()
  const needsKey =
    !!channel && (channel.secretSyncPending || channel.syncedRevision === 0)
  const editSchema = needsKey
    ? schema.refine(({ api_key }) => api_key !== '', {
        path: ['api_key'],
        error: '渠道密钥尚未同步，请重新填写 API Key',
      })
    : schema

  return (
    <FormDialog
      title={channel ? '编辑渠道' : '新建渠道'}
      description={
        channel
          ? '更换上游地址或账户时，可能需要同时填写新的 API Key。绑定的供应商插件请在“插件发布”中更换。'
          : '配置上游地址、凭据、限流和路由策略。'
      }
      wide
      schema={editSchema}
      defaultValues={{
        account_id: channel?.accountId ?? '',
        name: channel?.name ?? '',
        kind: channel?.kind ?? '',
        provider_plugin_id: channel?.providerPluginId ?? '',
        base_url: channel?.baseUrl ?? '',
        api_key: '',
        rpm: channel?.rpm ?? 1_000_000,
        concurrency: channel?.concurrency ?? 1000,
        enabled: channel?.enabled ?? true,
        routing_policy: prettyJson(channel?.routingPolicy),
        adapter_config: prettyJson(channel?.adapterConfig),
      }}
      successText='渠道已保存'
      refresh={['channels', 'channel-health']}
      onSubmit={({ provider_plugin_id, api_key, ...values }) => {
        const body = { ...values, ...(api_key ? { api_key } : {}) }
        return channel
          ? upstreamApi.updateChannel(channel.id, body)
          : upstreamApi.createChannel({
              ...body,
              ...(provider_plugin_id ? { provider_plugin_id } : {}),
            })
      }}
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <TextField control={control} name='name' label='渠道名称' />
          <ComboboxField
            control={control}
            name='account_id'
            label='上游账户'
            options={accounts.options}
            loading={accounts.loading}
          />
          <TextField
            control={control}
            name='kind'
            label='供应商类型'
            placeholder='例如 openai'
          />
          <ComboboxField
            control={control}
            name='provider_plugin_id'
            label='供应商插件'
            description='仅列出已发布启用的插件，草稿需先在“插件发布”中发布'
            options={plugins.options}
            loading={plugins.loading}
            allowCustom={false}
            disabled={!!channel}
            emptyLabel='不指定'
          />
          <div className='full'>
            <TextField
              control={control}
              name='base_url'
              label='上游地址'
              placeholder='https://'
              description='填写服务根地址。OpenAI 的 /v1 前缀只拼接一次；保存后可用上游模型测试最终请求地址。'
            />
          </div>
          <div className='full'>
            <PasswordField
              control={control}
              name='api_key'
              label='API Key'
              autoComplete='new-password'
              description={
                channel
                  ? `当前密钥：${channel.keyHint || '未设置'}。留空则保持不变。`
                  : '提交后不会再显示完整密钥。无需认证时可留空。'
              }
            />
          </div>
          <NumberField control={control} name='rpm' label='RPM' />
          <NumberField control={control} name='concurrency' label='并发数' />
          <div className='full'>
            <SwitchField control={control} name='enabled' label='启用渠道' />
          </div>
          <TextareaField
            control={control}
            name='routing_policy'
            label='路由策略（JSON）'
            description='支持 zdr、data_collection、quantization、tags，以及 timeouts (connect_timeout_ms / first_content_timeout_ms / stream_idle_timeout_ms)、health_probe (enabled / mode / interval_ms / upstream_model)、quarantine、cache_affinity。'
            rows={6}
            code
          />
          <TextareaField
            control={control}
            name='adapter_config'
            label='适配器配置（JSON）'
            rows={6}
            code
          />
        </>
      )}
    </FormDialog>
  )
}
