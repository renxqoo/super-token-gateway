import { SearchSelect } from '@/components/form/search-select'
import {
  useBillingAccounts,
  useChannels,
  useModels,
  useUpstreamAccounts,
} from './entity-options'

type FilterControlProps = {
  id: string
  value: string
  onValueChange: (value: string) => void
}

export function BillingAccountFilter(props: FilterControlProps) {
  const accounts = useBillingAccounts()
  return (
    <SearchSelect
      {...props}
      options={accounts.options}
      loading={accounts.loading}
      allowCustom
      emptyLabel='全部账户'
      className='h-8 w-56'
    />
  )
}

export function ChannelFilter(props: FilterControlProps) {
  const channels = useChannels()
  return (
    <SearchSelect
      {...props}
      options={channels.options}
      loading={channels.loading}
      allowCustom
      emptyLabel='全部渠道'
      className='h-8 w-52'
    />
  )
}

export function UpstreamAccountFilter(props: FilterControlProps) {
  const accounts = useUpstreamAccounts()
  return (
    <SearchSelect
      {...props}
      options={accounts.options}
      loading={accounts.loading}
      allowCustom
      emptyLabel='全部上游账户'
      className='h-8 w-52'
    />
  )
}

export function ModelFilter(props: FilterControlProps) {
  const models = useModels()
  return (
    <SearchSelect
      {...props}
      options={models.options}
      loading={models.loading}
      allowCustom
      emptyLabel='全部模型'
      className='h-8 w-56'
    />
  )
}
