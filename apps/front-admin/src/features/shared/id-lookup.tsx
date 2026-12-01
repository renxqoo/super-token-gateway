import { z } from 'zod'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Search } from 'lucide-react'
import { uuidSchema } from '@/lib/validation'
import { Button } from '@/components/ui/button'
import { Form } from '@/components/ui/form'
import { TextField } from '@/components/form'

type IdLookupProps = {
  label: string
  value?: string
  onLookup: (id: string) => void
}

const schema = z.object({ id: z.string().trim().pipe(uuidSchema) })

function LookupForm({ label, value = '', onLookup }: IdLookupProps) {
  const form = useForm({
    resolver: zodResolver(schema),
    defaultValues: { id: value },
  })
  return (
    <Form {...form}>
      <form
        className='flex items-end gap-2 [&>:first-child]:flex-1'
        onSubmit={(event) =>
          void form.handleSubmit(({ id }) => onLookup(id))(event)
        }
      >
        <TextField control={form.control} name='id' label={label} />
        <Button type='submit' variant='outline'>
          <Search /> 查询
        </Button>
      </form>
    </Form>
  )
}

export function IdLookup(props: IdLookupProps) {
  return <LookupForm key={props.value ?? ''} {...props} />
}
