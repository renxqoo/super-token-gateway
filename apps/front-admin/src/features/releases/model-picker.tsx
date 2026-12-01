import { z } from 'zod'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { modelNameSchema } from '@/lib/validation'
import { Button } from '@/components/ui/button'
import { Form } from '@/components/ui/form'
import { ComboboxField } from '@/components/form'
import { useModels } from '@/features/shared/entity-options'

const schema = z.object({ model: modelNameSchema })

type ModelPickerProps = {
  value?: string
  onChange: (model: string) => void
}

function PickerForm({ value = '', onChange }: ModelPickerProps) {
  const models = useModels()
  const form = useForm({
    resolver: zodResolver(schema),
    defaultValues: { model: value },
  })
  return (
    <Form {...form}>
      <form
        className='flex items-end gap-2 [&>:first-child]:flex-1'
        onSubmit={(event) =>
          void form.handleSubmit(({ model }) => onChange(model))(event)
        }
      >
        <ComboboxField
          control={form.control}
          name='model'
          label='模型'
          options={models.options}
          loading={models.loading}
        />
        <Button type='submit' variant='outline'>
          查看路由
        </Button>
      </form>
    </Form>
  )
}

export function ModelPicker(props: ModelPickerProps) {
  return <PickerForm key={props.value ?? ''} {...props} />
}
