import { z } from 'zod'
import { pluginsApi } from '@/api'
import { type BuiltinPlugin, type Plugin } from '@/api/plugins'
import { jsonObjectText, optionalText } from '@/lib/validation'
import {
  FileField,
  FormDialog,
  ReasonDialog,
  SelectField,
  TextField,
  TextareaField,
} from '@/components/form'
import {
  pluginFormDefaults,
  pluginFormSchema,
  toPluginInput,
} from './plugin-form'
import { capabilityOptions, pluginKindOptions } from './plugin-options'

const installSchema = z.object({
  signature: optionalText('签名', 1024),
  signing_key_id: optionalText('签名密钥 ID', 120),
  manifest: jsonObjectText,
  provider_config: jsonObjectText,
})

type PluginDialogProps = { source?: Plugin; onClose: () => void }

export function PluginDialog({ source, onClose }: PluginDialogProps) {
  return (
    <FormDialog
      title={source ? '复制为新版本' : '登记插件版本'}
      description='版本登记后不能修改，更新时请使用新的版本号。登记后不会自动启用，需要到“插件发布”中发布。'
      wide
      schema={pluginFormSchema}
      defaultValues={pluginFormDefaults(source)}
      submitText='登记版本'
      successText='插件版本已登记'
      refresh={['plugins']}
      onSubmit={async (values) => pluginsApi.save(await toPluginInput(values))}
      onClose={onClose}
    >
      {({ control, watch }) => {
        const capability = watch('capability')
        const kind = watch('kind')
        return (
          <>
            <TextField control={control} name='name' label='插件名称' />
            <TextField
              control={control}
              name='version'
              label='版本'
              placeholder='例如 1.0.0'
            />
            <SelectField
              control={control}
              name='capability'
              label='插件能力'
              options={capabilityOptions}
            />
            <SelectField
              control={control}
              name='kind'
              label='实现方式'
              options={pluginKindOptions}
            />
            {kind === 'WASM' && (
              <div className='full'>
                <FileField
                  control={control}
                  name='wasm'
                  label='WASM 文件'
                  accept='.wasm,application/wasm'
                  description='最大 3 MB。'
                />
              </div>
            )}
            {kind === 'WEBHOOK' && (
              <div className='full'>
                <TextareaField
                  control={control}
                  name='webhook_config'
                  label='Webhook 配置（JSON）'
                  description='必须包含 url。'
                  rows={8}
                  code
                />
              </div>
            )}
            {capability === 'PROVIDER' && (
              <div className='full'>
                <TextareaField
                  control={control}
                  name='provider_config'
                  label='供应商配置（JSON）'
                  rows={10}
                  code
                />
              </div>
            )}
            <div className='full'>
              <TextareaField
                control={control}
                name='manifest'
                label='Manifest（JSON）'
                rows={8}
                code
              />
            </div>
            <TextField
              control={control}
              name='signature'
              label='签名（选填）'
            />
            <TextField
              control={control}
              name='signing_key_id'
              label='签名密钥 ID（选填）'
            />
          </>
        )
      }}
    </FormDialog>
  )
}

type InstallDialogProps = { plugin: BuiltinPlugin; onClose: () => void }

export function InstallBuiltinDialog({ plugin, onClose }: InstallDialogProps) {
  return (
    <FormDialog
      title={`安装 ${plugin.name}@${plugin.version}`}
      description='安装后不会自动启用。下方配置会覆盖默认配置中的同名字段，留空则使用默认值。'
      wide
      schema={installSchema}
      defaultValues={{
        signature: '',
        signing_key_id: '',
        manifest: '{}',
        provider_config: '{}',
      }}
      submitText='安装'
      successText='内置插件已安装'
      refresh={['plugins']}
      onSubmit={({ manifest, provider_config, ...values }) =>
        pluginsApi.installBuiltin(plugin.name, {
          ...values,
          ...(Object.keys(manifest).length > 0 ? { manifest } : {}),
          ...(Object.keys(provider_config).length > 0
            ? { provider_config }
            : {}),
        })
      }
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <TextField control={control} name='signature' label='签名（选填）' />
          <TextField
            control={control}
            name='signing_key_id'
            label='签名密钥 ID（选填）'
          />
          <div className='full'>
            <TextareaField
              control={control}
              name='manifest'
              label='覆盖 Manifest（JSON）'
              rows={6}
              code
            />
          </div>
          {plugin.capability === 'PROVIDER' && (
            <div className='full'>
              <TextareaField
                control={control}
                name='provider_config'
                label='覆盖供应商配置（JSON）'
                rows={6}
                code
              />
            </div>
          )}
        </>
      )}
    </FormDialog>
  )
}

type RevokeDialogProps = { plugin: Plugin; onClose: () => void }

export function RevokePluginDialog({ plugin, onClose }: RevokeDialogProps) {
  return (
    <ReasonDialog
      title='吊销插件版本'
      description={`${plugin.name}@${plugin.version} 吊销后无法再发布，也不能作为回滚目标。正在使用该版本的请求可能会失败。`}
      submitText='吊销'
      destructive
      maxLength={1024}
      successText='插件版本已吊销'
      refresh={['plugins']}
      onSubmit={(reason) => pluginsApi.revoke(plugin.id, reason)}
      onClose={onClose}
    />
  )
}
