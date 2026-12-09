import { type ComponentType, useState } from 'react'
import { Search, X } from 'lucide-react'
import { isoToLocalInput, localInputToIso } from '@/lib/datetime'
import { type SearchPatch } from '@/lib/list-search'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

export type FilterField = {
  key: string
  label: string
  type?: 'text' | 'datetime'
  options?: { value: string; label: string }[]
  knownValues?: readonly string[]
  control?: ComponentType<{
    id: string
    value: string
    onValueChange: (value: string) => void
    knownValues?: readonly string[]
  }>
}

type FilterBarProps = {
  fields: FilterField[]
  value: Record<string, unknown>
  onApply: (patch: SearchPatch) => void
}

const allValue = '__all__'

function toDraft(fields: FilterField[], value: Record<string, unknown>) {
  return Object.fromEntries(
    fields.map(({ key, type }) => {
      const current = typeof value[key] === 'string' ? value[key] : ''
      return [key, type === 'datetime' ? isoToLocalInput(current) : current]
    })
  )
}

function toPatch(
  fields: FilterField[],
  draft: Record<string, string>,
  applied: Record<string, unknown>
) {
  return Object.fromEntries(
    fields.map(({ key, type }) => {
      const trimmed = draft[key].trim()
      const current = key === 'currency' ? trimmed.toUpperCase() : trimmed
      const original = applied[key]
      return [
        key,
        type === 'datetime'
          ? localInputToIso(
              current,
              typeof original === 'string' ? original : undefined
            )
          : current || undefined,
      ]
    })
  )
}

function FilterForm({ fields, value, onApply }: FilterBarProps) {
  const [draft, setDraft] = useState(() => toDraft(fields, value))
  const active = fields.some(({ key }) => value[key] !== undefined)

  function update(key: string, next: string) {
    setDraft((current) => ({ ...current, [key]: next }))
  }

  return (
    <form
      className='flex flex-wrap items-end gap-3'
      onSubmit={(event) => {
        event.preventDefault()
        onApply(toPatch(fields, draft, value))
      }}
    >
      {fields.map(
        ({ key, label, type, options, knownValues, control: Control }) => (
          <div key={key} className='grid gap-1.5'>
            <Label htmlFor={`filter-${key}`} className='text-xs'>
              {label}
            </Label>
            {Control ? (
              <Control
                id={`filter-${key}`}
                value={draft[key]}
                onValueChange={(next) => update(key, next)}
                knownValues={knownValues}
              />
            ) : options ? (
              <Select
                value={draft[key] || allValue}
                onValueChange={(next) =>
                  update(key, next === allValue ? '' : next)
                }
              >
                <SelectTrigger id={`filter-${key}`} size='sm' className='w-40'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={allValue}>全部</SelectItem>
                  {options.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input
                id={`filter-${key}`}
                type={type === 'datetime' ? 'datetime-local' : 'text'}
                step={type === 'datetime' ? 1 : undefined}
                value={draft[key]}
                onChange={(event) => update(key, event.target.value)}
                className='h-8 w-52'
              />
            )}
          </div>
        )
      )}
      <Button type='submit' size='sm'>
        <Search /> 查询
      </Button>
      {active && (
        <Button
          type='button'
          size='sm'
          variant='ghost'
          onClick={() =>
            onApply(
              Object.fromEntries(fields.map(({ key }) => [key, undefined]))
            )
          }
        >
          <X /> 清除
        </Button>
      )}
    </form>
  )
}

export function FilterBar(props: FilterBarProps) {
  const applied = JSON.stringify(
    props.fields.map(({ key }) => props.value[key])
  )
  return <FilterForm key={applied} {...props} />
}
