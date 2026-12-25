import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { currenciesApi, opsApi } from '@/api'
import { ConfirmDialog } from '@gateway/console-ui/chrome/confirm-dialog'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { syncCurrencyRegistry } from '@gateway/console-ui/lib/money'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Switch } from '@gateway/console-ui/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@gateway/console-ui/ui/tooltip'
import { Pencil, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { type CurrencyView } from '@/api/currencies'
import { describeError } from '@/lib/api-error'
import { StatusBadge } from '@/components/display/status-badge'
import { CurrencyDialog } from './currency-dialog'

export function CurrenciesPanel({
  createOpen = false,
  onCreateOpenChange,
}: {
  createOpen?: boolean
  onCreateOpenChange?: (open: boolean) => void
}) {
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState<CurrencyView | null>(null)
  const [deleting, setDeleting] = useState<CurrencyView | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const dialogOpen = createOpen || Boolean(editing)

  function closeDialog() {
    setEditing(null)
    onCreateOpenChange?.(false)
  }

  const currenciesQuery = useQuery({
    queryKey: ['admin-currencies'],
    queryFn: async () => {
      const response = await currenciesApi.listCurrencies()
      if (response.items.length > 0) syncCurrencyRegistry(response.items)
      return response
    },
  })

  const settingsQuery = useQuery({
    queryKey: ['admin-settings'],
    queryFn: () => opsApi.getSettings(),
    staleTime: 60_000,
    retry: false,
  })

  const protectedCodes = useMemo(() => {
    const set = new Set<string>(['USD'])
    const settings = settingsQuery.data?.settings
    if (
      typeof settings?.default_settlement_currency === 'string' &&
      settings.default_settlement_currency.trim()
    ) {
      set.add(settings.default_settlement_currency.trim().toUpperCase())
    }
    if (
      typeof settings?.reporting_base_currency === 'string' &&
      settings.reporting_base_currency.trim()
    ) {
      set.add(settings.reporting_base_currency.trim().toUpperCase())
    }
    return set
  }, [settingsQuery.data?.settings])

  const toggleMutation = useMutation({
    mutationFn: ({
      code,
      field,
      value,
    }: {
      code: string
      field: 'settlement_enabled' | 'fiat_payment_enabled'
      value: boolean
    }) => currenciesApi.updateCurrency(code, { [field]: value }),
    onSuccess: () => {
      setActionError(null)
      toast.success('币种状态已更新')
      void queryClient.invalidateQueries({ queryKey: ['admin-currencies'] })
    },
    onError: (err) => {
      const message = describeError(err).message
      setActionError(message)
      toast.error(message)
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (code: string) => currenciesApi.deleteCurrency(code),
    onSuccess: ({ data }) => {
      setActionError(null)
      toast.success(`币种 ${data.code} 已删除`)
      void queryClient.invalidateQueries({ queryKey: ['admin-currencies'] })
      setDeleting(null)
    },
    onError: (err) => {
      const message = describeError(err).message
      setActionError(message)
      toast.error(message)
      setDeleting(null)
    },
  })

  return (
    <div className='space-y-4'>
      {actionError && (
        <Alert variant='destructive'>
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      )}

      <QueryContent query={currenciesQuery}>
        {({ items }) => (
          <DataTableCard
            isEmpty={items.length === 0}
            emptyTitle='暂无币种配置'
            emptyDescription='点击右上角「新增币种」创建法币或虚拟积分币种。'
            footerLeft={<span>动态币种注册表（BigInt 原子整数）</span>}
            countLabel={`共 ${items.length} 个币种`}
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>币种代码 / 名称</TableHead>
                  <TableHead>符号</TableHead>
                  <TableHead>类型</TableHead>
                  <TableHead>精度（atoms / 显示）</TableHead>
                  <TableHead>允许结算</TableHead>
                  <TableHead>法币支付</TableHead>
                  <TableHead>创建时间</TableHead>
                  <TableHead className='w-px text-right whitespace-nowrap'>
                    操作
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => {
                  const isProtected = protectedCodes.has(
                    item.code.toUpperCase()
                  )
                  return (
                    <TableRow key={item.code}>
                      <TableCell>
                        <div className='flex items-center gap-2.5 whitespace-nowrap'>
                          <StatusBadge
                            domain='currency'
                            value={item.code}
                            className='font-mono-tabular font-semibold'
                          />
                          <span className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
                            {item.name}
                          </span>
                          {isProtected && (
                            <Badge
                              variant='secondary'
                              className='px-1.5 py-0 text-[10.5px]'
                            >
                              系统受保护
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant='outline'
                          className='font-mono-tabular rounded-md bg-[var(--bg-surface-subtle)] px-2 font-semibold text-[var(--text-primary)]'
                        >
                          {item.symbol}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <StatusBadge
                          domain='currencyKind'
                          value={item.kind}
                          dot
                        />
                      </TableCell>
                      <TableCell className='font-mono-tabular text-[12.5px] whitespace-nowrap text-[var(--text-secondary)]'>
                        {item.decimals} 位 / minor {item.minor_digits}
                      </TableCell>
                      <TableCell>
                        <Switch
                          aria-label={`切换 ${item.code} 结算启用`}
                          checked={item.settlement_enabled}
                          disabled={toggleMutation.isPending}
                          onCheckedChange={(checked) =>
                            toggleMutation.mutate({
                              code: item.code,
                              field: 'settlement_enabled',
                              value: checked,
                            })
                          }
                        />
                      </TableCell>
                      <TableCell>
                        <Switch
                          aria-label={`切换 ${item.code} 法币支付启用`}
                          checked={item.fiat_payment_enabled}
                          disabled={
                            item.kind === 'VIRTUAL' || toggleMutation.isPending
                          }
                          onCheckedChange={(checked) =>
                            toggleMutation.mutate({
                              code: item.code,
                              field: 'fiat_payment_enabled',
                              value: checked,
                            })
                          }
                        />
                      </TableCell>
                      <TableCell className='font-mono-tabular text-[12px] whitespace-nowrap text-[var(--text-muted)]'>
                        {formatDateTime(item.created_at)}
                      </TableCell>
                      <TableCell className='w-px text-right whitespace-nowrap'>
                        <div className='inline-flex items-center justify-end gap-1'>
                          <Button
                            type='button'
                            size='icon'
                            variant='ghost'
                            aria-label={`编辑币种 ${item.code}`}
                            onClick={() => {
                              setActionError(null)
                              setEditing(item)
                            }}
                          >
                            <Pencil className='size-4' />
                          </Button>
                          {isProtected ? (
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <span className='inline-flex' tabIndex={0}>
                                  <Button
                                    type='button'
                                    size='icon'
                                    variant='ghost'
                                    disabled
                                    aria-label={`删除币种 ${item.code}`}
                                    className='text-[var(--text-muted)]'
                                  >
                                    <Trash2 className='size-4' />
                                  </Button>
                                </span>
                              </TooltipTrigger>
                              <TooltipContent>
                                系统默认或报表基准币种，不可删除
                              </TooltipContent>
                            </Tooltip>
                          ) : (
                            <Button
                              type='button'
                              size='icon'
                              variant='ghost'
                              className='hover-danger-bg text-[var(--status-danger)] hover:text-[var(--status-danger)]'
                              aria-label={`删除币种 ${item.code}`}
                              onClick={() => setDeleting(item)}
                            >
                              <Trash2 className='size-4' />
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </DataTableCard>
        )}
      </QueryContent>

      {dialogOpen && (
        <CurrencyDialog
          key={editing?.code ?? 'new'}
          open={dialogOpen}
          onClose={closeDialog}
          currency={editing}
        />
      )}

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(next) => !next && setDeleting(null)}
        title={`删除币种 ${deleting?.code ?? ''}`}
        desc='仅未被组织、钱包、定价、汇率或平台设置引用的币种可被删除；若已被引用将返回 409 冲突提示。'
        confirmText='确认删除'
        destructive
        isLoading={deleteMutation.isPending}
        handleConfirm={() => {
          if (deleting) deleteMutation.mutate(deleting.code)
        }}
      />
    </div>
  )
}
