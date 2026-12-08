import { type ComponentProps } from 'react'
import { type FieldValues } from 'react-hook-form'
import { useQuery } from '@tanstack/react-query'
import { currenciesApi } from '@/api'
import { ComboboxField } from '@/components/form'
import { type FieldProps } from '@/components/form/fields'
import { SearchSelect } from '@/components/form/search-select'

type CurrencyOptions = {
  existingCodes?: readonly string[]
  emptyLabel?: string
}

function useCurrencyOptions(existingCodes: readonly string[] = []) {
  const query = useQuery({
    queryKey: ['currencies'],
    queryFn: currenciesApi.list,
  })
  const options = new Map<string, string>()
  for (const { code, name } of query.data?.items ?? [])
    options.set(code, `${code} · ${name}`)
  for (const code of existingCodes)
    if (code && !options.has(code)) options.set(code, code)
  return {
    options: Array.from(options, ([value, label]) => ({ value, label })),
    loading: query.isPending,
  }
}

export function CurrencyField<In extends FieldValues, Out>({
  existingCodes,
  ...props
}: FieldProps<In, Out> & CurrencyOptions) {
  const options = useCurrencyOptions(existingCodes)
  return <ComboboxField {...props} {...options} allowCustom={false} />
}

type CurrencySelectProps = Pick<
  ComponentProps<typeof SearchSelect>,
  'id' | 'aria-label' | 'className' | 'value' | 'onValueChange'
> &
  CurrencyOptions

export function CurrencySelect({
  existingCodes,
  ...props
}: CurrencySelectProps) {
  const options = useCurrencyOptions(existingCodes)
  return <SearchSelect {...props} {...options} />
}

export function CurrencyFilter({
  knownValues,
  ...props
}: Pick<CurrencySelectProps, 'id' | 'value' | 'onValueChange'> & {
  knownValues?: readonly string[]
}) {
  return (
    <CurrencySelect
      {...props}
      existingCodes={knownValues}
      emptyLabel='全部币种'
      className='h-8 w-48'
    />
  )
}
