import { CopyableText } from '@/components/display/copyable-text'
import {
  useBillingAccounts,
  useChannels,
  useUpstreamAccounts,
} from './entity-options'

type EntityNameProps = { id: string | null | undefined }

function NamedEntity({
  id,
  options,
}: EntityNameProps & { options: { value: string; label: string }[] }) {
  return (
    <CopyableText
      value={id}
      label={options.find(({ value }) => value === id)?.label}
    />
  )
}

export function BillingAccountName({ id }: EntityNameProps) {
  return <NamedEntity id={id} options={useBillingAccounts().options} />
}

export function ChannelName({ id }: EntityNameProps) {
  return <NamedEntity id={id} options={useChannels().options} />
}

export function UpstreamAccountName({ id }: EntityNameProps) {
  return <NamedEntity id={id} options={useUpstreamAccounts().options} />
}
