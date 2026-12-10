import { type ComponentProps } from 'react'
import { type FieldValues } from 'react-hook-form'
import { useQuery } from '@tanstack/react-query'
import { currenciesApi } from '@/api'
import { SERVICE_POINTS } from '@gateway/kernel'
import { ComboboxField } from '@/components/form'
import { type FieldProps } from '@/components/form/fields'
import { SearchSelect } from '@/components/form/search-select'

type CurrencyOptions = {
  existingCodes?: readonly string[]
  emptyLabel?: string
  includePoints?: boolean
}

function useCurrencyOptions(
  existingCodes: readonly string[] = [],
  includePoints = false
) {
  const query = useQuery({
    queryKey: ['currencies'],
    queryFn: currenciesApi.list,
  })
  const options = new Map<string, string>()
  for (const { code, name } of query.data?.items ?? [])
    options.set(code, `${code} · ${name}`)
  if (includePoints || existingCodes.includes(SERVICE_POINTS))
    options.set(SERVICE_POINTS, '积分')
  for (const code of existingCodes)
    if (code && !options.has(code)) options.set(code, code)
  return {
    options: Array.from(options, ([value, label]) => ({ value, label })),
    loading: query.isPending,
  }
}

export function CurrencyField<In extends FieldValues, Out>({
  existingCodes,
  includePoints,
  ...props
}: FieldProps<In, Out> & CurrencyOptions) {
  const options = useCurrencyOptions(existingCodes, includePoints)
  return <ComboboxField {...props} {...options} allowCustom={false} />
}

type CurrencySelectProps = Pick<
  ComponentProps<typeof SearchSelect>,
  'id' | 'aria-label' | 'className' | 'value' | 'onValueChange'
> &
  CurrencyOptions

export function CurrencySelect({
  existingCodes,
  includePoints,
  ...props
}: CurrencySelectProps) {
  const options = useCurrencyOptions(existingCodes, includePoints)
  return <SearchSelect {...props} {...options} />
}

export function BillingUnitFilter({
  knownValues,
  ...props
}: Pick<CurrencySelectProps, 'id' | 'value' | 'onValueChange'> & {
  knownValues?: readonly string[]
}) {
  return (
    <CurrencySelect
      {...props}
      existingCodes={knownValues}
      includePoints
      emptyLabel='全部计费单位'
      className='h-8 w-48'
    />
  )
}

export function FiatCurrencyFilter({
  knownValues,
  ...props
}: Pick<CurrencySelectProps, 'id' | 'value' | 'onValueChange'> & {
  knownValues?: readonly string[]
}) {
  return (
    <CurrencySelect
      {...props}
      existingCodes={knownValues}
      includePoints={false}
      emptyLabel='全部原币种'
      className='h-8 w-44'
    />
  )
}
