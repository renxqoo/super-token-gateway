import { type Control, useFieldArray, useWatch } from 'react-hook-form'
import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ComboboxField, NumberField, TextField } from '@/components/form'
import { OperationAllowlistField } from '@/features/models/operation-allowlist-field'
import {
  useChannels,
  usePricingTemplates,
} from '@/features/shared/entity-options'
import {
  emptyDeployment,
  type OnboardingInput,
  type OnboardingValues,
} from './onboarding-form'

type DeploymentsFieldProps = {
  control: Control<OnboardingInput, unknown, OnboardingValues>
}

export function DeploymentsField({ control }: DeploymentsFieldProps) {
  const channels = useChannels()
  const costs = usePricingTemplates('SUPPLIER')
  const operations = useWatch({ control, name: 'operations' })
  const { fields, append, remove } = useFieldArray({
    control,
    name: 'deployments',
    keyName: 'key',
  })

  return (
    <div className='full space-y-4'>
      <div className='flex items-center justify-between'>
        <h3 className='font-medium'>上游部署</h3>
        <Button
          type='button'
          size='sm'
          variant='outline'
          disabled={fields.length >= 32}
          onClick={() => append(emptyDeployment())}
        >
          <Plus /> 添加部署
        </Button>
      </div>
      {fields.map((field, index) => (
        <fieldset
          key={field.key}
          className='grid gap-4 rounded-md border p-4 sm:grid-cols-2'
        >
          <legend className='px-1 text-sm'>部署 {index + 1}</legend>
          <ComboboxField
            control={control}
            name={`deployments.${index}.channel_id`}
            label='渠道'
            options={channels.options}
            loading={channels.loading}
          />
          <TextField
            control={control}
            name={`deployments.${index}.upstream_model`}
            label='上游模型名称'
          />
          <div className='sm:col-span-2'>
            <OperationAllowlistField
              control={control}
              name={`deployments.${index}.operation_allowlist`}
              operations={operations}
            />
          </div>
          <div className='sm:col-span-2'>
            <ComboboxField
              control={control}
              name={`deployments.${index}.cost_version_id`}
              label='上游成本版本'
              options={costs.priceOptions}
              loading={costs.loading}
            />
          </div>
          <NumberField
            control={control}
            name={`deployments.${index}.priority`}
            label='优先级'
          />
          <NumberField
            control={control}
            name={`deployments.${index}.weight`}
            label='权重'
            step='any'
          />
          <Button
            type='button'
            size='sm'
            variant='ghost'
            className='justify-self-start'
            disabled={fields.length === 1}
            onClick={() => remove(index)}
          >
            <Trash2 /> 删除部署 {index + 1}
          </Button>
        </fieldset>
      ))}
    </div>
  )
}
