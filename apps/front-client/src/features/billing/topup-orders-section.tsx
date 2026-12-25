import { useMemo, useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { commerceApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { ErrorAlert } from '@gateway/console-ui/display/error-alert'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import {
  formatFiatCents,
  formatFxRateSnapshot,
  type CurrencyCatalog,
} from '@gateway/console-ui/lib/money'
import {
  isWechatPayUri,
  safeExternalHttpUrl,
} from '@gateway/console-ui/lib/safe-url'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import { DataGrid } from '@gateway/console-ui/table'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { ExternalLink } from 'lucide-react'
import { type CreatedCursor } from '@/api/billing'
import { type PaymentOrder, type PaymentOrderStatus } from '@/api/commerce'
import { StatusBadge } from '@/components/display/status-badge'

export function TopUpOrdersSection({
  orgId,
  canManageBilling,
  currencies,
}: {
  orgId: string
  canManageBilling: boolean
  currencies?: CurrencyCatalog
}) {
  const [statusFilter, setStatusFilter] = useState<'ALL' | PaymentOrderStatus>(
    'ALL'
  )
  const activeStatus = statusFilter !== 'ALL' ? statusFilter : undefined

  const ordersQuery = useInfiniteQuery({
    queryKey: ['client-orders', orgId, activeStatus],
    initialPageParam: null as CreatedCursor | null,
    queryFn: ({ pageParam }) =>
      commerceApi.listOrders(orgId, {
        limit: 30,
        ...(activeStatus ? { status: activeStatus } : {}),
        ...(pageParam ?? {}),
      }),
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
    enabled: canManageBilling,
  })

  const rows = useMemo(
    () => ordersQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [ordersQuery.data]
  )

  const orderCols = useMemo<ColumnDef<PaymentOrder>[]>(
    () => [
      {
        accessorKey: 'created_at',
        header: '创建时间',
        cell: ({ row }) => formatDateTime(row.original.created_at),
      },
      {
        accessorKey: 'kind',
        header: '类型',
        cell: ({ row }) => (
          <StatusBadge domain='orderKind' value={row.original.kind} />
        ),
      },
      {
        accessorKey: 'provider',
        header: '支付渠道',
        cell: ({ row }) => (
          <StatusBadge domain='paymentProvider' value={row.original.provider} />
        ),
      },
      {
        id: 'fiat_amount',
        header: '法币金额',
        cell: ({ row }) => (
          <span className='font-mono'>
            {formatFiatCents(
              row.original.fiat_amount_cents,
              row.original.fiat_currency,
              currencies
            )}
          </span>
        ),
      },
      {
        id: 'credit_atoms',
        header: '预计入账',
        cell: ({ row }) => {
          const fxLabel = formatFxRateSnapshot(
            row.original.fx_rate_snapshot,
            row.original.fiat_currency,
            row.original.credit_currency
          )
          return (
            <div className='space-y-0.5 text-xs'>
              <Amount
                atoms={row.original.credit_atoms}
                currency={row.original.credit_currency}
                className='font-mono'
              />
              {BigInt(row.original.bonus_atoms) > 0n && (
                <div className='text-emerald-600 dark:text-emerald-400'>
                  +{' '}
                  <Amount
                    atoms={row.original.bonus_atoms}
                    currency={row.original.credit_currency}
                    className='font-mono'
                  />{' '}
                  赠金
                </div>
              )}
              {fxLabel && (
                <div className='font-mono text-[11px] text-muted-foreground'>
                  汇率 {fxLabel}
                </div>
              )}
            </div>
          )
        },
      },
      {
        accessorKey: 'status',
        header: '状态',
        cell: ({ row }) => (
          <StatusBadge domain='orderStatus' value={row.original.status} />
        ),
      },
      {
        id: 'checkout',
        header: '操作',
        cell: ({ row }) => {
          if (row.original.status === 'PENDING') {
            const safeUrl = safeExternalHttpUrl(row.original.checkout_url)
            if (safeUrl) {
              return (
                <Button size='sm' variant='outline' asChild>
                  <a href={safeUrl} target='_blank' rel='noopener noreferrer'>
                    去支付 <ExternalLink className='size-3.5' />
                  </a>
                </Button>
              )
            }
            if (
              row.original.checkout_url &&
              isWechatPayUri(row.original.checkout_url)
            ) {
              return (
                <CopyableText
                  value={row.original.checkout_url.trim()}
                  className='max-w-44 font-mono text-xs'
                />
              )
            }
          }
          return (
            <span className='text-xs text-muted-foreground'>
              {row.original.paid_at
                ? formatDateTime(row.original.paid_at)
                : '—'}
            </span>
          )
        },
      },
    ],
    [currencies]
  )

  return (
    <SectionCard
      title='支付订单历史'
      actions={
        <Select
          value={statusFilter}
          onValueChange={(value) =>
            setStatusFilter(value as 'ALL' | PaymentOrderStatus)
          }
        >
          <SelectTrigger className='w-36' aria-label='按订单状态筛选'>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='ALL'>全部状态</SelectItem>
            <SelectItem value='PENDING'>待支付</SelectItem>
            <SelectItem value='PAID'>已支付</SelectItem>
            <SelectItem value='PARTIALLY_REFUNDED'>部分退款</SelectItem>
            <SelectItem value='REFUNDED'>已退款</SelectItem>
            <SelectItem value='CHARGEBACK'>已拒付</SelectItem>
            <SelectItem value='FAILED'>支付失败</SelectItem>
            <SelectItem value='EXPIRED'>已过期</SelectItem>
          </SelectContent>
        </Select>
      }
    >
      <div className='space-y-3'>
        {ordersQuery.isError && (
          <ErrorAlert
            error={ordersQuery.error}
            onRetry={() => void ordersQuery.refetch()}
          />
        )}
        {(!ordersQuery.isError || ordersQuery.data !== undefined) && (
          <DataGrid
            rows={rows}
            columns={orderCols}
            getRowId={(row) => row.id}
            loading={ordersQuery.isPending}
            emptyText='暂无支付订单记录。'
          />
        )}
        {ordersQuery.hasNextPage && (
          <div className='flex justify-center'>
            <Button
              variant='outline'
              disabled={ordersQuery.isFetchingNextPage}
              onClick={() => void ordersQuery.fetchNextPage()}
            >
              {ordersQuery.isFetchingNextPage ? '加载中…' : '加载更多订单'}
            </Button>
          </div>
        )}
      </div>
    </SectionCard>
  )
}
