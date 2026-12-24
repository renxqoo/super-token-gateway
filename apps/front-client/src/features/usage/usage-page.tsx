import { useMemo, useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { billingApi, keysApi, marketplaceApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { Download, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import {
  type CreatedCursor,
  type UsageCharge,
  type UsageChargeStatus,
  type UsageChartPoint,
  type UsageDailyRollup,
} from '@/api/billing'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { triggerCsvDownload } from '@/lib/download'
import {
  atomsToDecimal,
  currencyBadgeLabel,
  type CurrencyCatalog,
} from '@/lib/money'
import { formatOperationLabel } from '@/lib/operations'
import { useCurrencies } from '@/hooks/use-currencies'
import { useWorkspace } from '@/hooks/use-workspace'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { StatCard } from '@/components/display/stat-card'
import { StatusBadge } from '@/components/display/status-badge'
import { UsageChart } from '@/components/display/usage-chart'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid } from '@/components/resource-table'

const ranges = [
  { key: '7d', label: '近 7 天', days: 7 },
  { key: '30d', label: '近 30 天', days: 30 },
  { key: '90d', label: '近 90 天', days: 90 },
] as const

const fmt = (n: number | string | bigint) => BigInt(n).toLocaleString('zh-CN')

function buildChartPoints(
  items: UsageDailyRollup[],
  currency: SettlementCurrency,
  currencies?: CurrencyCatalog
): UsageChartPoint[] {
  const byDay = new Map<
    string,
    {
      requests: number
      cost: bigint
      input: bigint
      output: bigint
      cacheRead: bigint
      reasoning: bigint
    }
  >()
  for (const row of items) {
    const cur = byDay.get(row.day) ?? {
      requests: 0,
      cost: 0n,
      input: 0n,
      output: 0n,
      cacheRead: 0n,
      reasoning: 0n,
    }
    cur.requests += Number(row.request_count)
    cur.cost += BigInt(row.customer_cost_atoms) - BigInt(row.refunded_atoms)
    cur.input += BigInt(row.input_tokens)
    cur.output += BigInt(row.output_tokens)
    cur.cacheRead += BigInt(row.cache_read_tokens)
    cur.reasoning += BigInt(row.reasoning_tokens)
    byDay.set(row.day, cur)
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, agg]) => ({
      bucket: day,
      request_count: agg.requests,
      customer_atoms: agg.cost.toString(),
      customer_decimal: atomsToDecimal(agg.cost, currency, currencies),
      input_tokens: agg.input.toString(),
      output_tokens: agg.output.toString(),
      cached_input_tokens: agg.cacheRead.toString(),
      reasoning_tokens: agg.reasoning.toString(),
    }))
}

type ModelRollupRow = {
  model_id: string
  requests: bigint
  errors: bigint
  inputTokens: bigint
  outputTokens: bigint
  cacheReadTokens: bigint
  reasoningTokens: bigint
  netCost: bigint
}

function aggregateByModel(items: UsageDailyRollup[]): ModelRollupRow[] {
  const map = new Map<string, ModelRollupRow>()
  for (const row of items) {
    const cur = map.get(row.model_id) ?? {
      model_id: row.model_id,
      requests: 0n,
      errors: 0n,
      inputTokens: 0n,
      outputTokens: 0n,
      cacheReadTokens: 0n,
      reasoningTokens: 0n,
      netCost: 0n,
    }
    cur.requests += BigInt(row.request_count)
    cur.errors += BigInt(row.error_count)
    cur.inputTokens += BigInt(row.input_tokens)
    cur.outputTokens += BigInt(row.output_tokens)
    cur.cacheReadTokens += BigInt(row.cache_read_tokens)
    cur.reasoningTokens += BigInt(row.reasoning_tokens)
    cur.netCost += BigInt(row.customer_cost_atoms) - BigInt(row.refunded_atoms)
    map.set(row.model_id, cur)
  }
  return [...map.values()].sort((a, b) =>
    b.netCost > a.netCost ? 1 : b.netCost < a.netCost ? -1 : 0
  )
}

export function UsagePage() {
  const workspace = useWorkspace()
  return <UsageContent key={workspace.orgId ?? 'none'} />
}

function UsageContent() {
  const workspace = useWorkspace()
  const { byCode } = useCurrencies()
  const orgId = workspace.orgId
  const [rangeDays, setRangeDays] = useState<number>(30)
  const [anchorMs, setAnchorMs] = useState(() => Date.now())
  const [modelFilter, setModelFilter] = useState('ALL')
  const [keyFilter, setKeyFilter] = useState('ALL')
  const [statusFilter, setStatusFilter] = useState<'ALL' | UsageChargeStatus>(
    'ALL'
  )
  const [exporting, setExporting] = useState(false)
  const [selectedCharge, setSelectedCharge] = useState<UsageCharge | null>(null)

  const fromDay = useMemo(
    () =>
      new Date(anchorMs - rangeDays * 86_400_000).toISOString().slice(0, 10),
    [anchorMs, rangeDays]
  )
  const toDay = useMemo(
    () => new Date(anchorMs).toISOString().slice(0, 10),
    [anchorMs]
  )
  const fromIso = useMemo(
    () => new Date(anchorMs - rangeDays * 86_400_000).toISOString(),
    [anchorMs, rangeDays]
  )

  const modelsQuery = useQuery({
    queryKey: ['client-models'],
    queryFn: () => marketplaceApi.listModels(),
  })
  const keysQuery = useQuery({
    queryKey: ['client-api-keys', orgId],
    queryFn: () => keysApi.list(orgId!),
    enabled: Boolean(orgId),
  })

  const activeModelId = modelFilter !== 'ALL' ? modelFilter : undefined
  const activeKeyId = keyFilter !== 'ALL' ? keyFilter : undefined
  const activeStatus = statusFilter !== 'ALL' ? statusFilter : undefined

  const summaryQuery = useQuery({
    queryKey: ['usage-summary', orgId, fromDay, activeModelId, activeKeyId],
    queryFn: () =>
      billingApi.getUsageSummary(orgId!, {
        from: fromDay,
        ...(activeModelId ? { model_id: activeModelId } : {}),
        ...(activeKeyId ? { api_key_id: activeKeyId } : {}),
      }),
    enabled: Boolean(orgId),
  })

  const chargesQuery = useInfiniteQuery({
    queryKey: [
      'usage-charges',
      orgId,
      fromIso,
      activeModelId,
      activeKeyId,
      activeStatus,
    ],
    initialPageParam: null as CreatedCursor | null,
    queryFn: ({ pageParam }) =>
      billingApi.listUsageCharges(orgId!, {
        from: fromIso,
        limit: 50,
        ...(activeModelId ? { model_id: activeModelId } : {}),
        ...(activeKeyId ? { api_key_id: activeKeyId } : {}),
        ...(activeStatus ? { status: activeStatus } : {}),
        ...(pageParam ?? {}),
      }),
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
    enabled: Boolean(orgId),
  })

  const modelNameById = useMemo(
    () =>
      new Map(
        (modelsQuery.data?.items ?? []).map((item) => [item.id, item.public_id])
      ),
    [modelsQuery.data]
  )
  const keyNameById = useMemo(
    () =>
      new Map(
        (keysQuery.data?.items ?? []).map((item) => [
          item.id,
          `${item.name} (${item.key_prefix})`,
        ])
      ),
    [keysQuery.data]
  )

  const chargeRows = useMemo(
    () => chargesQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [chargesQuery.data]
  )

  async function handleExportCsv() {
    if (!orgId) return
    setExporting(true)
    const exportNowMs = Date.now()
    const exportFromDate = new Date(exportNowMs - rangeDays * 86_400_000)
    const exportFromIso = exportFromDate.toISOString()
    const exportToIso = new Date(exportNowMs).toISOString()
    setAnchorMs(exportNowMs)
    try {
      const csv = await billingApi.exportUsageCsv(orgId, {
        from: exportFromIso,
        to: exportToIso,
      })
      triggerCsvDownload(
        `usage-${orgId.slice(0, 8)}-${exportFromIso.slice(0, 10)}.csv`,
        csv
      )
      toast.success('用量明细 CSV 已导出')
    } catch (err) {
      toast.error(describeError(err).message)
    } finally {
      setExporting(false)
    }
  }

  const rollupModelCols = useMemo<ColumnDef<ModelRollupRow>[]>(
    () => [
      {
        accessorKey: 'model_id',
        header: '模型',
        cell: ({ row }) => (
          <span className='font-mono text-xs'>
            {modelNameById.get(row.original.model_id) ?? row.original.model_id}
          </span>
        ),
      },
      {
        accessorKey: 'requests',
        header: '请求数',
        cell: ({ row }) => fmt(row.original.requests),
      },
      {
        accessorKey: 'errors',
        header: '错误数',
        cell: ({ row }) => fmt(row.original.errors),
      },
      {
        accessorKey: 'inputTokens',
        header: '输入 Token',
        cell: ({ row }) => fmt(row.original.inputTokens),
      },
      {
        accessorKey: 'outputTokens',
        header: '输出 Token',
        cell: ({ row }) => fmt(row.original.outputTokens),
      },
      {
        accessorKey: 'cacheReadTokens',
        header: '缓存读取',
        cell: ({ row }) => fmt(row.original.cacheReadTokens),
      },
      {
        accessorKey: 'reasoningTokens',
        header: '推理 Token',
        cell: ({ row }) => fmt(row.original.reasoningTokens),
      },
      {
        accessorKey: 'netCost',
        header: '净费用',
        cell: ({ row }) => (
          <Amount
            atoms={row.original.netCost}
            currency={workspace.currency}
            className='font-mono'
          />
        ),
      },
    ],
    [modelNameById, workspace.currency]
  )

  const chargeCols = useMemo<ColumnDef<UsageCharge>[]>(
    () => [
      {
        accessorKey: 'created_at',
        header: '时间',
        cell: ({ row }) => formatDateTime(row.original.created_at),
      },
      {
        accessorKey: 'request_id',
        header: '请求 ID',
        cell: ({ row }) => (
          <CopyableText
            value={row.original.request_id}
            className='font-mono text-xs'
          />
        ),
      },
      {
        accessorKey: 'model_id',
        header: '模型',
        cell: ({ row }) => (
          <span className='font-mono text-xs'>
            {modelNameById.get(row.original.model_id) ??
              row.original.model_id.slice(0, 8)}
          </span>
        ),
      },
      {
        accessorKey: 'operation',
        header: '操作',
        cell: ({ row }) => (
          <span className='text-xs'>
            {formatOperationLabel(row.original.operation)}
          </span>
        ),
      },
      {
        accessorKey: 'status',
        header: '状态',
        cell: ({ row }) => (
          <StatusBadge domain='chargeStatus' value={row.original.status} />
        ),
      },
      {
        id: 'tokens',
        header: '输入 / 输出 Token',
        cell: ({ row }) => (
          <span className='font-mono text-xs'>
            {fmt(row.original.input_tokens)} / {fmt(row.original.output_tokens)}
          </span>
        ),
      },
      {
        accessorKey: 'customer_cost_atoms',
        header: '计费金额',
        cell: ({ row }) => (
          <Amount
            atoms={row.original.customer_cost_atoms}
            currency={row.original.customer_currency}
            className='font-mono'
          />
        ),
      },
      {
        accessorKey: 'latency_ms',
        header: '耗时 / TTFT',
        cell: ({ row }) => (
          <span className='font-mono text-xs'>
            {row.original.latency_ms} ms
            {row.original.ttft_ms !== null
              ? ` / ${row.original.ttft_ms} ms`
              : ''}
          </span>
        ),
      },
      {
        id: 'detail',
        cell: ({ row }) => (
          <Button
            size='sm'
            variant='ghost'
            onClick={() => setSelectedCharge(row.original)}
          >
            详情
          </Button>
        ),
      },
    ],
    [modelNameById]
  )

  return (
    <PageLayout
      title='用量与调用明细'
      description={
        <span className='inline-flex flex-wrap items-center gap-2'>
          <span>
            查看按日汇总的消费与 Token 趋势、逐笔推理计费日志并导出 CSV 账单。
          </span>
          <Badge variant='outline' className='font-mono text-xs'>
            {currencyBadgeLabel(workspace.currency, byCode)}
          </Badge>
        </span>
      }
      actions={
        <div className='flex flex-wrap gap-2'>
          {ranges.map((item) => (
            <Button
              key={item.key}
              size='sm'
              variant={rangeDays === item.days ? 'secondary' : 'outline'}
              onClick={() => {
                setRangeDays(item.days)
                setAnchorMs(Date.now())
              }}
            >
              {item.label}
            </Button>
          ))}
          <Button
            size='sm'
            variant='outline'
            disabled={
              !orgId || summaryQuery.isFetching || chargesQuery.isFetching
            }
            onClick={() => {
              setAnchorMs(Date.now())
              void summaryQuery.refetch()
              void chargesQuery.refetch()
            }}
          >
            <RefreshCw
              className={
                summaryQuery.isFetching || chargesQuery.isFetching
                  ? 'animate-spin'
                  : undefined
              }
            />{' '}
            刷新
          </Button>
          <Button
            size='sm'
            variant='outline'
            disabled={!orgId || exporting}
            onClick={() => void handleExportCsv()}
          >
            <Download /> 导出用量 CSV
          </Button>
        </div>
      }
    >
      <div className='flex flex-wrap items-center gap-2'>
        <Select value={modelFilter} onValueChange={setModelFilter}>
          <SelectTrigger className='w-52' aria-label='按模型筛选'>
            <SelectValue placeholder='全部模型' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='ALL'>全部模型</SelectItem>
            {(modelsQuery.data?.items ?? []).map((model) => (
              <SelectItem key={model.id} value={model.id}>
                {model.public_id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={keyFilter} onValueChange={setKeyFilter}>
          <SelectTrigger className='w-52' aria-label='按 API Key 筛选'>
            <SelectValue placeholder='全部 API Key' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='ALL'>全部 API Key</SelectItem>
            {(keysQuery.data?.items ?? []).map((key) => (
              <SelectItem key={key.id} value={key.id}>
                {key.name} ({key.key_prefix})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={statusFilter}
          onValueChange={(value) =>
            setStatusFilter(value as 'ALL' | UsageChargeStatus)
          }
        >
          <SelectTrigger className='w-36' aria-label='按状态筛选'>
            <SelectValue placeholder='全部状态' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='ALL'>全部状态</SelectItem>
            <SelectItem value='SETTLED'>已结算</SelectItem>
            <SelectItem value='ERROR'>调用失败</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <QueryContent query={summaryQuery}>
        {(summary) => {
          const gatewayRejected = BigInt(
            summary.totals.gateway_rejected_count ?? '0'
          )
          const billedErrors = BigInt(summary.totals.error_count)
          const totalErrors =
            summary.totals.total_error_count !== undefined
              ? BigInt(summary.totals.total_error_count)
              : billedErrors + gatewayRejected
          return (
            <>
              <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
                <StatCard
                  label='净消费'
                  value={
                    <Amount
                      atoms={summary.totals.net_cost_atoms}
                      currency={workspace.currency}
                    />
                  }
                  hint={
                    <>
                      原计费{' '}
                      <Amount
                        atoms={summary.totals.customer_cost_atoms}
                        currency={workspace.currency}
                      />
                    </>
                  }
                />
                <StatCard
                  label='请求数 / 异常数'
                  value={fmt(summary.totals.request_count)}
                  hint={
                    <span className='inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5'>
                      <span>计费错误 {fmt(billedErrors)} 次</span>
                      <span>·</span>
                      {gatewayRejected > 0n ? (
                        <Link
                          to='/logs'
                          className='font-medium text-[var(--status-warning)] underline underline-offset-4'
                        >
                          网关拦截 {fmt(gatewayRejected)} 次
                        </Link>
                      ) : (
                        <span>网关拦截 0 次</span>
                      )}
                      {totalErrors > 0n && (
                        <>
                          <span>·</span>
                          <span>合计异常 {fmt(totalErrors)} 次</span>
                        </>
                      )}
                    </span>
                  }
                />
                <StatCard
                  label='输入 / 输出 Token'
                  value={fmt(
                    BigInt(summary.totals.input_tokens) +
                      BigInt(summary.totals.output_tokens)
                  )}
                  hint={`输入 ${fmt(summary.totals.input_tokens)} · 输出 ${fmt(summary.totals.output_tokens)}`}
                />
                <StatCard
                  label='累计退款'
                  value={
                    <Amount
                      atoms={summary.totals.refunded_atoms}
                      currency={workspace.currency}
                    />
                  }
                  hint={`${summary.from} 至 ${summary.to}`}
                />
              </div>

              <SectionCard
                title='每日消费与调用趋势'
                description={`统计区间：${summary.from} 至 ${summary.to}（按 UTC 自然日汇总）`}
              >
                <UsageChart
                  items={buildChartPoints(
                    summary.items,
                    workspace.currency,
                    byCode
                  )}
                  currency={workspace.currency}
                  currencies={byCode}
                  granularity='day'
                  fromDay={summary.from || fromDay}
                  toDay={summary.to || toDay}
                />
              </SectionCard>
            </>
          )
        }}
      </QueryContent>

      <Tabs defaultValue='charges' className='gap-4'>
        <TabsList>
          <TabsTrigger value='charges'>逐笔调用计费日志</TabsTrigger>
          <TabsTrigger value='models'>按模型日汇总</TabsTrigger>
        </TabsList>

        <TabsContent value='charges' className='space-y-3'>
          <DataGrid
            rows={chargeRows}
            columns={chargeCols}
            getRowId={(row) => row.id}
            loading={chargesQuery.isPending}
            emptyText='当前筛选条件下暂无推理调用记录。'
          />
          {chargesQuery.hasNextPage && (
            <div className='flex justify-center'>
              <Button
                variant='outline'
                disabled={chargesQuery.isFetchingNextPage}
                onClick={() => void chargesQuery.fetchNextPage()}
              >
                {chargesQuery.isFetchingNextPage ? '加载中…' : '加载更多记录'}
              </Button>
            </div>
          )}
        </TabsContent>

        <TabsContent value='models'>
          <QueryContent query={summaryQuery}>
            {(summary) => (
              <DataGrid
                rows={aggregateByModel(summary.items)}
                columns={rollupModelCols}
                getRowId={(row) => row.model_id}
                emptyText='当前时间范围内暂无按模型汇总记录。'
              />
            )}
          </QueryContent>
        </TabsContent>
      </Tabs>

      {selectedCharge && (
        <DetailSheet
          open
          title='推理计费详情'
          onClose={() => setSelectedCharge(null)}
        >
          <DetailList
            items={[
              {
                label: '请求 ID',
                value: <CopyableText value={selectedCharge.request_id} />,
              },
              {
                label: '时间',
                value: formatDateTime(selectedCharge.created_at),
              },
              {
                label: '模型',
                value:
                  modelNameById.get(selectedCharge.model_id) ??
                  selectedCharge.model_id,
              },
              {
                label: 'API Key',
                value: selectedCharge.api_key_id
                  ? (keyNameById.get(selectedCharge.api_key_id) ??
                    selectedCharge.api_key_id)
                  : '—',
              },
              {
                label: '操作',
                value: formatOperationLabel(selectedCharge.operation),
              },
              {
                label: '状态',
                value: (
                  <StatusBadge
                    domain='chargeStatus'
                    value={selectedCharge.status}
                  />
                ),
              },
              {
                label: '总计费',
                value: (
                  <Amount
                    atoms={selectedCharge.customer_cost_atoms}
                    currency={selectedCharge.customer_currency}
                  />
                ),
              },
              {
                label: '扣款拆分（订阅 / 赠金 / 现金）',
                value: (
                  <span className='font-mono text-xs'>
                    <Amount
                      atoms={selectedCharge.sub_deducted_atoms}
                      currency={selectedCharge.customer_currency}
                    />{' '}
                    /{' '}
                    <Amount
                      atoms={selectedCharge.grant_deducted_atoms}
                      currency={selectedCharge.customer_currency}
                    />{' '}
                    /{' '}
                    <Amount
                      atoms={selectedCharge.cash_deducted_atoms}
                      currency={selectedCharge.customer_currency}
                    />
                  </span>
                ),
              },
              {
                label: '已退款',
                value: (
                  <Amount
                    atoms={selectedCharge.refunded_atoms}
                    currency={selectedCharge.customer_currency}
                  />
                ),
              },
              {
                label: 'Token 统计',
                value: `输入 ${fmt(selectedCharge.input_tokens)} · 输出 ${fmt(selectedCharge.output_tokens)} · 缓存读 ${fmt(selectedCharge.cache_read_tokens)} · 推理 ${fmt(selectedCharge.reasoning_tokens)}`,
              },
              {
                label: '延迟 / 首字耗时',
                value: `${selectedCharge.latency_ms} ms / ${selectedCharge.ttft_ms !== null ? `${selectedCharge.ttft_ms} ms` : '—'}`,
              },
              ...(selectedCharge.error_code
                ? [{ label: '错误码', value: selectedCharge.error_code }]
                : []),
            ]}
          />
        </DetailSheet>
      )}
    </PageLayout>
  )
}
