import { type Control, type FieldValues } from 'react-hook-form'
import {
  MultiSelectField,
  NumberField,
  SelectField,
  SwitchField,
  TextField,
  TextareaField,
} from '@/components/form'
import {
  operationOptions,
  routingStrategyOptions,
} from '@/features/shared/options'
import { type ModelValues } from './model-shape'

type ModelFieldsProps<In extends FieldValues, Out> = {
  control: Control<In, unknown, Out>
  nameDisabled?: boolean
}

export function ModelFields<In extends ModelValues, Out>({
  control: formControl,
  nameDisabled,
}: ModelFieldsProps<In, Out>) {
  const control = formControl as unknown as Control<ModelValues>
  return (
    <>
      <TextField
        control={control}
        name='name'
        label='模型名称'
        description='API 请求中使用的名称，创建后不能修改。'
        disabled={nameDisabled}
      />
      <TextField control={control} name='display_name' label='显示名称' />
      <TextField control={control} name='provider_brand' label='品牌' />
      <NumberField
        control={control}
        name='context_length'
        label='上下文长度'
        description='对话输入和输出共用的 Token 上限。留空时由上游判断。'
      />
      <NumberField
        control={control}
        name='max_output_tokens'
        label='最大输出 Token'
      />
      <MultiSelectField
        control={control}
        name='operations'
        label='开放的 API'
        options={operationOptions}
      />
      <SelectField
        control={control}
        name='routing_strategy'
        label='路由策略'
        options={routingStrategyOptions}
      />
      <MultiSelectField
        control={control}
        name='tags'
        label='标签'
        options={[]}
        allowCustom
      />
      <SwitchField control={control} name='is_public' label='在模型市场公开' />
      <div className='full'>
        <TextareaField control={control} name='description' label='描述' />
      </div>
    </>
  )
}
