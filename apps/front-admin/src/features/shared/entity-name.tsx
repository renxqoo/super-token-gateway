import { Link } from '@tanstack/react-router'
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

function LinkedAccountLabel({ id, display }: { id: string; display: string }) {
  return (
    <div className='min-w-0'>
      <Link
        to='/billing-accounts/$accountId'
        params={{ accountId: id }}
        className='font-medium text-primary underline underline-offset-4'
      >
        {display}
      </Link>
      <div className='font-mono text-[11px] text-muted-foreground'>
        {id.slice(0, 8)}
      </div>
    </div>
  )
}

function BillingAccountFallbackName({ id }: { id: string }) {
  const fallback = useBillingAccounts().options.find(
    ({ value }) => value === id
  )?.label
  return fallback ? (
    <LinkedAccountLabel id={id} display={fallback} />
  ) : (
    <CopyableText value={id} />
  )
}

export function BillingAccountName({
  id,
  name,
  currency,
}: EntityNameProps & { name?: string | null; currency?: string | null }) {
  if (!id) return <CopyableText value={id} />
  if (name) {
    return (
      <LinkedAccountLabel
        id={id}
        display={currency ? `${name}（${currency}）` : name}
      />
    )
  }
  return <BillingAccountFallbackName id={id} />
}

export function ChannelName({ id }: EntityNameProps) {
  return <NamedEntity id={id} options={useChannels().options} />
}

export function UpstreamAccountName({ id }: EntityNameProps) {
  return <NamedEntity id={id} options={useUpstreamAccounts().options} />
}
