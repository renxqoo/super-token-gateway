import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { channelsApi, observabilityApi } from '@/api'
import { Download, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import {
  type AdminUsageCharge,
  type UsageChargeStatus,
} from '@/api/observability'
import { type KeysetCursor } from '@/api/shared'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { uuidSchema } from '@/lib/validation'
import { useCurrencies } from '@/hooks/use-currencies'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'
import { QueryContent } from '@/components/page/query-content'
import { ChargeRefundDialog } from './charge-refund-dialog'

function isoDateDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)
}

function triggerCsvDownload(csv: string, filename: string) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export function ChargesTab() {
  const { registry } = useCurrencies()
  const [fromDate, setFromDate] = useState(() => isoDateDaysAgo(30))
  const [toDate, setToDate] = useState(() => isoDateDaysAgo(0))
  const [orgFilter, setOrgFilter] = useState('')
  const [channelFilter, setChannelFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState<'all' | UsageChargeStatus>(
    'all'
  )
  const [cursorStack, setCursorStack] = useState<(KeysetCursor | null)[]>([
    null,
  ])
  const [refundTarget, setRefundTarget] = useState<AdminUsageCharge | null>(
    null
  )

  const currentCursor = cursorStack[cursorStack.length - 1] ?? null
  const trimmedOrg = orgFilter.trim()
  const orgValid = !trimmedOrg || uuidSchema.safeParse(trimmedOrg).success

  const fromIso = `${fromDate}T00:00:00.000Z`
  const toIso = `${toDate}T23:59:59.999Z`

  const channelsQuery = useQuery({
    queryKey: ['admin-channels'],
    queryFn: () => channelsApi.list(),
    retry: false,
  })

  const chargesQuery = useQuery({
    queryKey: [
      'admin-charges',
      fromIso,
      toIso,
      trimmedOrg,
      channelFilter,
      statusFilter,
      currentCursor,
    ],
    enabled: orgValid,
    queryFn: () =>
      observabilityApi.listCharges({
        limit: 50,
        from: fromIso,
        to: toIso,
        ...(trimmedOrg ? { organization_id: trimmedOrg } : {}),
        ...(channelFilter !== 'all' ? { channel_id: channelFilter } : {}),
        ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
        ...(currentCursor
          ? {
              before_created_at: currentCursor.before_created_at,
              before_id: currentCursor.before_id,
            }
          : {}),
      }),
  })

  const exportMutation = useMutation({
    mutationFn: () =>
      observabilityApi.exportChargesCsv({
        from: fromIso,
        to: toIso,
        ...(orgValid && trimmedOrg ? { organization_id: trimmedOrg } : {}),
        ...(channelFilter !== 'all' ? { channel_id: channelFilter } : {}),
        ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
      }),
    onSuccess: (csv) => {
      triggerCsvDownload(csv, `charges-${fromDate}-${toDate}.csv`)
      toast.success('账单明细 CSV 已导出')
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  function resetPagination() {
    setCursorStack([null])
  }

  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex flex-wrap items-center gap-2'>
          <Input
            type='date'
            aria-label='开始日期'
            value={fromDate}
            onChange={(event) => {
              setFromDate(event.target.value)
              resetPagination()
            }}
            className='w-36'
          />
          <Input
            type='date'
            aria-label='结束日期'
            value={toDate}
            onChange={(event) => {
              setToDate(event.target.value)
              resetPagination()
            }}
            className='w-36'
          />
          <Input
            value={orgFilter}
            onChange={(event) => {
              setOrgFilter(event.target.value)
              resetPagination()
            }}
            placeholder='组织 UUID'
            className='w-48 font-mono text-xs'
          />
          <Select
            value={channelFilter}
            onValueChange={(value) => {
              setChannelFilter(value)
              resetPagination()
            }}
          >
            <SelectTrigger className='w-40'>
              <SelectValue placeholder='全部渠道' />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='all'>全部渠道</SelectItem>
              {(channelsQuery.data?.items ?? []).map((ch) => (
                <SelectItem key={ch.id} value={ch.id}>
                  {ch.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={statusFilter}
            onValueChange={(value) => {
              setStatusFilter(value as 'all' | UsageChargeStatus)
              resetPagination()
            }}
          >
            <SelectTrigger className='w-32'>
              <SelectValue placeholder='状态' />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='all'>全部状态</SelectItem>
              <SelectItem value='SETTLED'>已结算</SelectItem>
              <SelectItem value='ERROR'>异常</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <Button
          type='button'
          variant='outline'
          disabled={exportMutation.isPending || !orgValid}
          onClick={() => exportMutation.mutate()}
        >
          <Download className='size-4' />
          {exportMutation.isPending ? '导出中…' : '导出 CSV'}
        </Button>
      </div>

      {!orgValid && (
        <p className='text-xs text-destructive'>请输入完整有效的组织 UUID</p>
      )}

      {!orgValid ? (
        <div className='rounded-lg border border-dashed p-8 text-center text-sm text-destructive'>
          请修正无效的组织 UUID 筛选条件后再查询账单明细。
        </div>
      ) : (
        <QueryContent query={chargesQuery}>
          {({ items, next_cursor }) => (
            <div className='space-y-3'>
              {items.length === 0 ? (
                <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
                  暂无匹配的账单明细。
                </div>
              ) : (
                <div className='overflow-x-auto rounded-md border'>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>时间 / Charge ID</TableHead>
                        <TableHead>组织 / 模型</TableHead>
                        <TableHead>Tokens（入/出）</TableHead>
                        <TableHead className='text-right'>
                          客户扣费 / 已退
                        </TableHead>
                        <TableHead className='text-right'>上游成本</TableHead>
                        <TableHead>状态</TableHead>
                        <TableHead className='text-right'>操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {items.map((charge) => {
                        const refundable =
                          BigInt(charge.customer_cost_atoms) -
                            BigInt(charge.refunded_atoms) >
                          0n
                        return (
                          <TableRow key={charge.id}>
                            <TableCell className='space-y-0.5'>
                              <div className='text-xs whitespace-nowrap text-muted-foreground'>
                                {formatDateTime(charge.created_at)}
                              </div>
                              <CopyableText value={charge.id} />
                            </TableCell>
                            <TableCell className='text-xs'>
                              <div className='font-medium'>
                                {charge.organization_name ??
                                  charge.organization_id}
                              </div>
                              <div className='font-mono text-muted-foreground'>
                                {charge.model_public_id ?? charge.model_id} ·{' '}
                                {charge.operation}
                              </div>
                            </TableCell>
                            <TableCell className='font-mono text-xs tabular-nums'>
                              {Number(charge.input_tokens).toLocaleString()} /{' '}
                              {Number(charge.output_tokens).toLocaleString()}
                            </TableCell>
                            <TableCell className='text-right text-sm'>
                              <div>
                                <Amount
                                  atoms={charge.customer_cost_atoms}
                                  currency={charge.customer_currency}
                                  registry={registry}
                                />
                              </div>
                              {BigInt(charge.refunded_atoms) > 0n && (
                                <div className='text-xs text-muted-foreground'>
                                  已退{' '}
                                  <Amount
                                    atoms={charge.refunded_atoms}
                                    currency={charge.customer_currency}
                                    registry={registry}
                                  />
                                </div>
                              )}
                            </TableCell>
                            <TableCell className='text-right text-sm'>
                              <Amount
                                atoms={charge.supplier_cost_usd_atoms}
                                currency='USD'
                                registry={registry}
                              />
                            </TableCell>
                            <TableCell>
                              <StatusBadge
                                domain='usageChargeStatus'
                                value={charge.status}
                              />
                            </TableCell>
                            <TableCell className='text-right'>
                              {refundable ? (
                                <Button
                                  type='button'
                                  size='sm'
                                  variant='outline'
                                  onClick={() => setRefundTarget(charge)}
                                >
                                  <RotateCcw className='size-3.5' /> 退款
                                </Button>
                              ) : (
                                <span className='text-xs text-muted-foreground'>
                                  —
                                </span>
                              )}
                            </TableCell>
                          </TableRow>
                        )
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}

              <div className='flex items-center justify-between'>
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  disabled={cursorStack.length <= 1}
                  onClick={() =>
                    setCursorStack((prev) =>
                      prev.length > 1 ? prev.slice(0, -1) : prev
                    )
                  }
                >
                  上一页
                </Button>
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  disabled={!next_cursor}
                  onClick={() => {
                    if (next_cursor) {
                      setCursorStack((prev) => [...prev, next_cursor])
                    }
                  }}
                >
                  下一页
                </Button>
              </div>
            </div>
          )}
        </QueryContent>
      )}

      {refundTarget && (
        <ChargeRefundDialog
          key={refundTarget.id}
          charge={refundTarget}
          onClose={() => setRefundTarget(null)}
        />
      )}
    </div>
  )
}
