import { type Control, useFieldArray, useWatch } from 'react-hook-form'
import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  ComboboxField,
  NumberField,
  SelectField,
  SwitchField,
} from '@/components/form'
import {
  useChannels,
  usePlugins,
  useRoutes,
} from '@/features/shared/entity-options'
import {
  emptyStep,
  emptyTarget,
  type PluginReleaseFormInput,
  type PluginReleaseValues,
} from './plugin-release-form'

type ReleaseControl = Control<
  PluginReleaseFormInput,
  unknown,
  PluginReleaseValues
>

const targetKinds = [
  { value: 'PLUGIN', label: '启用插件版本' },
  { value: 'CHANNEL', label: '更换渠道的供应商插件' },
  { value: 'ROUTE', label: '设置路由的内容插件' },
]

const chargePolicies = [
  { value: 'DEFAULT', label: '不指定' },
  { value: 'CHARGE_CUSTOMER', label: '向客户收费' },
  { value: 'PLATFORM_ABSORB', label: '平台承担' },
]

type TargetProps = { control: ReleaseControl; index: number }

function PipelineField({ control, index }: TargetProps) {
  const plugins = usePlugins('CONTENT')
  const name = `targets.${index}.pipeline` as const
  const { fields, append, remove } = useFieldArray({ control, name })
  return (
    <div className='space-y-3 sm:col-span-2'>
      <p className='text-sm text-muted-foreground'>
        发布后会替换该路由现有的全部内容插件。不添加任何插件，表示全部移除。
      </p>
      {fields.map((field, step) => (
        <div
          key={field.id}
          className='grid gap-3 rounded-md border p-3 sm:grid-cols-2'
        >
          <ComboboxField
            control={control}
            name={`${name}.${step}.plugin_id`}
            label='内容插件'
            options={plugins.options}
            loading={plugins.loading}
          />
          <NumberField
            control={control}
            name={`${name}.${step}.priority`}
            label='优先级'
          />
          <SelectField
            control={control}
            name={`${name}.${step}.charge_policy`}
            label='费用承担方式'
            options={chargePolicies}
          />
          <SwitchField
            control={control}
            name={`${name}.${step}.enabled`}
            label='启用'
          />
          <Button
            type='button'
            size='sm'
            variant='ghost'
            className='justify-self-start'
            onClick={() => remove(step)}
          >
            <Trash2 /> 移除插件
          </Button>
        </div>
      ))}
      <Button
        type='button'
        size='sm'
        variant='outline'
        disabled={fields.length >= 20}
        onClick={() => append({ ...emptyStep })}
      >
        <Plus /> 添加插件
      </Button>
    </div>
  )
}

function TargetFields({ control, index }: TargetProps) {
  const kind = useWatch({ control, name: `targets.${index}.kind` })
  const channels = useChannels()
  const routes = useRoutes()
  const plugins = usePlugins(kind === 'CHANNEL' ? 'PROVIDER' : undefined)
  return (
    <>
      <SelectField
        control={control}
        name={`targets.${index}.kind`}
        label='发布类型'
        options={targetKinds}
      />
      {kind === 'CHANNEL' && (
        <ComboboxField
          control={control}
          name={`targets.${index}.channel_id`}
          label='渠道'
          options={channels.options}
          loading={channels.loading}
        />
      )}
      {kind === 'ROUTE' ? (
        <>
          <ComboboxField
            control={control}
            name={`targets.${index}.route_id`}
            label='路由'
            options={routes.options}
            loading={routes.loading}
          />
          <PipelineField control={control} index={index} />
        </>
      ) : (
        <ComboboxField
          control={control}
          name={`targets.${index}.plugin_id`}
          label='插件版本'
          options={plugins.options}
          loading={plugins.loading}
        />
      )}
    </>
  )
}

export function ReleaseTargetsField({ control }: { control: ReleaseControl }) {
  const { fields, append, remove } = useFieldArray({
    control,
    name: 'targets',
  })
  return (
    <div className='full space-y-4'>
      {fields.map((field, index) => (
        <fieldset
          key={field.id}
          className='grid gap-4 rounded-md border p-4 sm:grid-cols-2'
        >
          <legend className='px-1 text-sm'>目标 {index + 1}</legend>
          <TargetFields control={control} index={index} />
          <Button
            type='button'
            size='sm'
            variant='ghost'
            className='justify-self-start'
            disabled={fields.length === 1}
            onClick={() => remove(index)}
          >
            <Trash2 /> 删除目标 {index + 1}
          </Button>
        </fieldset>
      ))}
      <Button
        type='button'
        variant='outline'
        disabled={fields.length >= 50}
        onClick={() => append({ ...emptyTarget })}
      >
        <Plus /> 添加发布目标
      </Button>
    </div>
  )
}
