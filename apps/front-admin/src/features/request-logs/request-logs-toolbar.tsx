import { cn } from '@gateway/console-ui/lib/utils'
import {
  FilterToolbar,
  type QuickViewItem,
} from '@gateway/console-ui/page/filter-toolbar'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { RefreshCw, X } from 'lucide-react'
import { CustomerFilterSelect } from '@/components/form/customer-filter-select'

export function RequestLogsToolbar({
  quickViews,
  hasActiveFilters,
  filtersValid,
  isFetching,
  orgFilter,
  modelFilter,
  channelFilter,
  statusFilter,
  errorCodeFilter,
  requestIdFilter,
  channels,
  onOrgChange,
  onModelChange,
  onChannelChange,
  onStatusChange,
  onErrorCodeChange,
  onRequestIdChange,
  onResetAll,
  onRefresh,
}: {
  quickViews: QuickViewItem[]
  hasActiveFilters: boolean
  filtersValid: boolean
  isFetching: boolean
  orgFilter: string
  modelFilter: string
  channelFilter: string
  statusFilter: string
  errorCodeFilter: string
  requestIdFilter: string
  channels: readonly { id: string; name: string }[]
  onOrgChange: (next: string) => void
  onModelChange: (next: string) => void
  onChannelChange: (next: string) => void
  onStatusChange: (next: string) => void
  onErrorCodeChange: (next: string) => void
  onRequestIdChange: (next: string) => void
  onResetAll: () => void
  onRefresh: () => void
}) {
  return (
    <FilterToolbar
      quickViews={quickViews}
      rightSlot={
        <>
          {hasActiveFilters && (
            <Button
              type='button'
              size='sm'
              variant='ghost'
              onClick={onResetAll}
            >
              <X className='size-3.5' /> 清空
            </Button>
          )}
          <Button
            type='button'
            size='sm'
            variant='outline'
            disabled={isFetching || !filtersValid}
            onClick={onRefresh}
          >
            <RefreshCw
              className={cn('size-3.5', isFetching && 'animate-spin')}
            />
            实时刷新
          </Button>
        </>
      }
    >
      <CustomerFilterSelect
        value={orgFilter}
        ariaLabel='按客户筛选请求日志'
        onChange={onOrgChange}
      />
      <Input
        value={modelFilter}
        onChange={(event) => onModelChange(event.target.value)}
        placeholder='模型 public_id'
        aria-label='模型 public_id'
        className='font-mono-tabular h-9 w-44 bg-[var(--bg-surface)] text-[12.5px]'
      />
      <Select value={channelFilter} onValueChange={onChannelChange}>
        <SelectTrigger
          aria-label='按渠道筛选'
          className='h-9 w-44 bg-[var(--bg-surface)] text-[12.5px]'
        >
          <SelectValue placeholder='全部渠道' />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value='all'>全部渠道</SelectItem>
          {channels.map((ch) => (
            <SelectItem key={ch.id} value={ch.id}>
              {ch.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Input
        value={statusFilter}
        onChange={(event) => onStatusChange(event.target.value)}
        placeholder='HTTP 状态码'
        aria-label='HTTP 状态码'
        className='font-mono-tabular h-9 w-28 bg-[var(--bg-surface)] text-[12.5px]'
      />
      <Input
        value={errorCodeFilter}
        onChange={(event) => onErrorCodeChange(event.target.value)}
        placeholder='错误码'
        aria-label='错误码'
        className='font-mono-tabular h-9 w-36 bg-[var(--bg-surface)] text-[12.5px]'
      />
      <Input
        value={requestIdFilter}
        onChange={(event) => onRequestIdChange(event.target.value)}
        placeholder='Request ID (UUID)'
        aria-label='Request ID'
        className='font-mono-tabular h-9 w-48 bg-[var(--bg-surface)] text-[12.5px]'
      />
    </FilterToolbar>
  )
}
