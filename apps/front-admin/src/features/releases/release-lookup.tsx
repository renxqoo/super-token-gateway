import { z } from 'zod'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Search } from 'lucide-react'
import { modelNameSchema, uuidSchema } from '@/lib/validation'
import { Button } from '@/components/ui/button'
import { Form } from '@/components/ui/form'
import { ComboboxField, TextField } from '@/components/form'
import { useModels } from '@/features/shared/entity-options'

const schema = z.object({
  model: modelNameSchema,
  release: z.string().trim().pipe(uuidSchema),
})

type ReleaseLookupProps = {
  model?: string
  release?: string
  onLookup: (model: string, release: string) => void
}

function LookupForm({
  model = '',
  release = '',
  onLookup,
}: ReleaseLookupProps) {
  const models = useModels()
  const form = useForm({
    resolver: zodResolver(schema),
    defaultValues: { model, release },
  })
  return (
    <Form {...form}>
      <form
        className='grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]'
        onSubmit={(event) =>
          void form.handleSubmit((values) =>
            onLookup(values.model, values.release)
          )(event)
        }
      >
        <ComboboxField
          control={form.control}
          name='model'
          label='模型'
          options={models.options}
          loading={models.loading}
        />
        <TextField control={form.control} name='release' label='发布 ID' />
        <Button type='submit' variant='outline'>
          <Search /> 查询
        </Button>
      </form>
    </Form>
  )
}

export function ReleaseLookup(props: ReleaseLookupProps) {
  return <LookupForm key={`${props.model}:${props.release}`} {...props} />
}
