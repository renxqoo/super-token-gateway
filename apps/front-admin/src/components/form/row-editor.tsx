import { type FieldValues } from 'react-hook-form'
import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { type FieldProps } from './fields'

type RowColumn = { key: string; label: string; prefix?: string }

type RowEditorProps<In extends FieldValues, Out> = FieldProps<In, Out> & {
  dimensions: readonly string[]
  columns: readonly RowColumn[]
  emptyRow: Record<string, string>
}

function firstMessage(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null
  if ('message' in error && typeof error.message === 'string')
    return error.message
  for (const [key, nested] of Object.entries(error)) {
    if (key === 'ref') continue
    const message = firstMessage(nested)
    if (message) return message
  }
  return null
}

export function RowEditor<In extends FieldValues, Out>({
  control,
  name,
  label,
  description,
  disabled,
  dimensions,
  columns,
  emptyRow,
}: RowEditorProps<In, Out>) {
  return (
    <FormField
      control={control}
      name={name}
      render={({ field, fieldState }) => {
        const rows = field.value as Record<string, string>[]
        const message = firstMessage(fieldState.error)
        const update = (index: number, key: string, value: string) =>
          field.onChange(
            rows.map((row, position) =>
              position === index ? { ...row, [key]: value } : row
            )
          )
        return (
          <FormItem>
            <div className='flex items-center justify-between gap-2'>
              <FormLabel asChild>
                <span>{label}</span>
              </FormLabel>
              <Button
                type='button'
                size='sm'
                variant='outline'
                disabled={disabled}
                onClick={() => field.onChange([...rows, { ...emptyRow }])}
              >
                <Plus /> 添加
              </Button>
            </div>
            {description && <FormDescription>{description}</FormDescription>}
            {rows.map((row, index) => (
              <div key={index} className='flex flex-wrap items-center gap-2'>
                <Select
                  value={row.dimension}
                  disabled={disabled}
                  onValueChange={(value) => update(index, 'dimension', value)}
                >
                  <SelectTrigger
                    className='min-w-48 flex-1'
                    aria-label={`第 ${index + 1} 行项目`}
                  >
                    <SelectValue placeholder='选择项目' />
                  </SelectTrigger>
                  <SelectContent>
                    {dimensions.map((dimension) => (
                      <SelectItem key={dimension} value={dimension}>
                        {dimension}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {columns.map((column) => (
                  <div key={column.key} className='flex items-center gap-2'>
                    {column.prefix && (
                      <span className='text-sm text-muted-foreground'>
                        {column.prefix}
                      </span>
                    )}
                    <Input
                      className='w-32'
                      inputMode='decimal'
                      disabled={disabled}
                      value={row[column.key]}
                      placeholder={column.label}
                      aria-label={`第 ${index + 1} 行${column.label}`}
                      onChange={(event) =>
                        update(index, column.key, event.target.value)
                      }
                    />
                  </div>
                ))}
                <Button
                  type='button'
                  size='icon'
                  variant='ghost'
                  disabled={disabled}
                  aria-label={`删除第 ${index + 1} 行`}
                  onClick={() =>
                    field.onChange(
                      rows.filter((_, position) => position !== index)
                    )
                  }
                >
                  <Trash2 />
                </Button>
              </div>
            ))}
            {message && (
              <p role='alert' className='text-sm text-destructive'>
                {message}
              </p>
            )}
          </FormItem>
        )
      }}
    />
  )
}
