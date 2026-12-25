import { useMemo, useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { billingApi, keysApi, marketplaceApi } from '@/api'
import { ErrorAlert } from '@gateway/console-ui/display/error-alert'
import { currencyBadgeLabel } from '@gateway/console-ui/lib/money'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { DataGrid } from '@gateway/console-ui/table'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@gateway/console-ui/ui/tabs'
import { Download, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import {
  type CreatedCursor,
  type UsageCharge,
  type UsageChargeStatus,
} from '@/api/billing'
import { describeError } from '@/lib/api-error'
import { triggerCsvDownload } from '@/lib/download'
import { useCurrencies } from '@/hooks/use-currencies'
import { useWorkspace } from '@/hooks/use-workspace'
import { PageLayout } from '@/components/page/page-layout'
import { aggregateByModel } from './usage-aggregations'
import { UsageChargeDetailSheet } from './usage-charge-detail-sheet'
import {
  buildRollupModelColumns,
  buildUsageChargeColumns,
} from './usage-columns'
import { UsageSummarySection } from './usage-summary-section'

const ranges = [
  { key: '7d', label: '近 7 天', days: 7 },
  { key: '30d', label: '近 30 天', days: 30 },
  { key: '90d', label: '近 90 天', days: 90 },
] as const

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
  const fromIso = `${fromDay}T00:00:00.000Z`

  const modelsQuery = useQuery({
    queryKey: ['client-models', workspace.currency],
    queryFn: () => marketplaceApi.listModels({ currency: workspace.currency }),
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
    queryKey: [
      'usage-summary',
      orgId,
      fromDay,
      toDay,
      activeModelId,
      activeKeyId,
    ],
    queryFn: () =>
      billingApi.getUsageSummary(orgId!, {
        from: fromDay,
        to: toDay,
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
    const exportToIso = new Date().toISOString()
    try {
      const csv = await billingApi.exportUsageCsv(orgId, {
        from: fromIso,
        to: exportToIso,
      })
      triggerCsvDownload(`usage-${orgId.slice(0, 8)}-${fromDay}.csv`, csv)
      toast.success('用量明细 CSV 已导出')
    } catch (err) {
      toast.error(describeError(err).message)
    } finally {
      setExporting(false)
    }
  }

  const rollupModelCols = useMemo(
    () => buildRollupModelColumns(modelNameById, workspace.currency),
    [modelNameById, workspace.currency]
  )

  const chargeCols = useMemo(
    () => buildUsageChargeColumns(modelNameById, setSelectedCharge),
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

      <UsageSummarySection
        summaryQuery={summaryQuery}
        currency={workspace.currency}
        currencies={byCode}
        fromDay={fromDay}
        toDay={toDay}
      />

      <Tabs defaultValue='charges' className='gap-4'>
        <TabsList>
          <TabsTrigger value='charges'>逐笔调用计费日志</TabsTrigger>
          <TabsTrigger value='models'>按模型日汇总</TabsTrigger>
        </TabsList>

        <TabsContent value='charges' className='space-y-3'>
          {chargesQuery.isError && (
            <ErrorAlert
              error={chargesQuery.error}
              onRetry={() => void chargesQuery.refetch()}
            />
          )}
          {(!chargesQuery.isError || chargesQuery.data !== undefined) && (
            <DataGrid
              rows={chargeRows}
              columns={chargeCols}
              getRowId={(row) => row.id}
              loading={chargesQuery.isPending}
              emptyText='当前筛选条件下暂无推理调用记录。'
            />
          )}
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
        <UsageChargeDetailSheet
          charge={selectedCharge}
          modelNameById={modelNameById}
          keyNameById={keyNameById}
          onClose={() => setSelectedCharge(null)}
        />
      )}
    </PageLayout>
  )
}
