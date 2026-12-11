import { z } from 'zod'
import { upstreamApi } from '@/api'
import { type Channel, type UpstreamAccount } from '@/api/upstream'
import { prettyJson } from '@/lib/json'
import {
  httpUrlSchema,
  integer,
  jsonObjectText,
  requiredText,
  uuidSchema,
} from '@/lib/validation'
import {
  ComboboxField,
  FormDialog,
  NumberField,
  PasswordField,
  TextField,
  TextareaField,
} from '@/components/form'
import {
  useBindableProviderPlugins,
  usePlugins,
  useUpstreamAccounts,
} from '@/features/shared/entity-options'
import { OnboardingSteps } from './onboarding-steps'

const schema = z.object({
  account_id: uuidSchema,
  name: requiredText('渠道名称', 120),
  adapter_version_id: z.uuid('请选择已发布的适配器版本'),
  base_url: httpUrlSchema,
  api_key: z.string().max(16_384, 'API Key 不能超过 16384 个字符'),
  rpm: integer('RPM', 1, 10_000_000),
  concurrency: integer('并发数', 1, 100_000),
  routing_policy: jsonObjectText,
  adapter_config: jsonObjectText,
})

type ChannelDialogProps = {
  channel?: Channel
  account?: Pick<UpstreamAccount, 'id' | 'name'>
  initialAccountId?: string
  onConfigured?: (channel: Channel) => void
  onClose: () => void
}

export function ChannelDialog({
  channel,
  account,
  initialAccountId,
  onConfigured,
  onClose,
}: ChannelDialogProps) {
  const accounts = useUpstreamAccounts()
  const plugins = useBindableProviderPlugins()
  const revisions = usePlugins('PROVIDER')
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
      title={onConfigured ? '配置上游渠道' : channel ? '编辑渠道' : '新建渠道'}
      description={
        onConfigured ? (
          <>
            <OnboardingSteps current='配置渠道' />
            <p>保存渠道后进入连接测试，测试通过后可启用。</p>
          </>
        ) : channel ? (
          '更换上游地址或账户时，可能需要同时填写新的 API Key。绑定的供应商插件请在“插件发布”中更换。'
        ) : (
          '配置上游地址、凭据、限流和路由策略。'
        )
      }
      wide
      closeOnSuccess={!onConfigured}
      cancelText={onConfigured ? '稍后配置' : undefined}
      submitText={onConfigured ? '保存并测试' : undefined}
      schema={editSchema}
      defaultValues={{
        account_id: channel?.accountId ?? account?.id ?? initialAccountId ?? '',
        name: channel?.name ?? (onConfigured ? (account?.name ?? '') : ''),
        adapter_version_id: channel?.adapterVersionId ?? '',
        base_url: channel?.baseUrl ?? '',
        api_key: '',
        rpm: channel?.rpm ?? 1_000_000,
        concurrency: channel?.concurrency ?? 1000,
        routing_policy: prettyJson(channel?.routingPolicy),
        adapter_config: prettyJson(channel?.adapterConfig),
      }}
      successText='渠道已保存'
      refresh={['channels', 'channel-health', 'upstream-accounts']}
      onDone={({ data }: { data: Channel }) => onConfigured?.(data)}
      onSubmit={({ adapter_version_id, api_key, ...values }) => {
        const body = {
          ...values,
          ...(api_key ? { api_key } : {}),
        }
        return channel
          ? upstreamApi.updateChannel(channel.id, body)
          : upstreamApi.createChannel({
              ...body,
              adapter_version_id,
            })
      }}
      onClose={onClose}
    >
      {({ control, formState: { errors } }) => (
        <>
          <TextField control={control} name='name' label='渠道名称' />
          <ComboboxField
            control={control}
            name='account_id'
            label='上游账户'
            options={
              account
                ? [{ value: account.id, label: account.name }]
                : accounts.options
            }
            loading={!account && accounts.loading}
            disabled={!!account}
          />
          {channel ? (
            <div className='space-y-2'>
              <div className='text-sm font-medium'>绑定的适配器版本</div>
              <div className='rounded-md border px-3 py-2 text-sm break-all'>
                {revisions.options.find(
                  ({ value }) => value === channel.adapterVersionId
                )?.label ?? channel.adapterVersionId}
              </div>
            </div>
          ) : (
            <ComboboxField
              control={control}
              name='adapter_version_id'
              label='适配器版本'
              description='选择已发布并启用的版本。连接测试和实际请求都使用此版本。'
              options={plugins.options}
              loading={plugins.loading}
              allowCustom={false}
            />
          )}
          <div className='full'>
            <TextField
              control={control}
              name='base_url'
              label='上游地址'
              placeholder='https://'
              description='填写服务根地址。请求路径由适配器生成，可在连接测试结果中查看。'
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
          {!onConfigured && (
            <>
              <NumberField control={control} name='rpm' label='RPM' />
              <NumberField
                control={control}
                name='concurrency'
                label='并发数'
              />
            </>
          )}
          <details
            className='full rounded-md border px-3 py-2'
            open={
              errors.routing_policy ||
              errors.adapter_config ||
              errors.rpm ||
              errors.concurrency
                ? true
                : undefined
            }
          >
            <summary className='cursor-pointer text-sm font-medium'>
              高级配置
            </summary>
            <div className='mt-3 grid gap-4 sm:grid-cols-2'>
              {onConfigured && (
                <>
                  <NumberField control={control} name='rpm' label='RPM' />
                  <NumberField
                    control={control}
                    name='concurrency'
                    label='并发数'
                  />
                </>
              )}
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
                description='按所选适配器支持的字段覆盖渠道请求配置。'
                rows={6}
                code
              />
            </div>
          </details>
        </>
      )}
    </FormDialog>
  )
}
