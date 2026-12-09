import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { billingApi } from '@/api'
import {
  type UsageByKeyRow,
  type UsageByMemberRow,
  type UsageByModelRow,
} from '@/api/billing'
import { useWorkspace } from '@/hooks/use-workspace'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Amount } from '@/components/display/amount'
import { StatCard } from '@/components/display/stat-card'
import { UsageChart } from '@/components/display/usage-chart'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid, Pager } from '@/components/resource-table'

const ranges = [
  { key: '7d', label: '近 7 天', days: 7 },
  { key: '30d', label: '近 30 天', days: 30 },
  { key: '90d', label: '近 90 天', days: 90 },
] as const

const fmt = (n: number | string | bigint) => BigInt(n).toLocaleString('zh-CN')

export function UsagePage() {
  const workspace = useWorkspace()
  return (
    <UsageContent
      key={`${workspace.orgId ?? ''}:${workspace.billingAccountId ?? ''}`}
    />
  )
}

function UsageContent() {
  const workspace = useWorkspace()
  const accountId = workspace.billingAccountId
  const [rangeDays, setRangeDays] = useState<number>(30)
  const [granularity, setGranularity] = useState<'day' | 'hour'>('day')
  const [anchorMs] = useState(() => Date.now())
  const [keySearch, setKeySearch] = useState('')
  const [debouncedKeySearch, setDebouncedKeySearch] = useState('')
  const [keyPage, setKeyPage] = useState(1)
  const [keyPageSize, setKeyPageSize] = useState(20)
  const [memberSearch, setMemberSearch] = useState('')
  const [debouncedMemberSearch, setDebouncedMemberSearch] = useState('')
  const [memberGroupBy, setMemberGroupBy] = useState<'member' | 'detail'>(
    'member'
  )
  const [memberPage, setMemberPage] = useState(1)
  const [memberPageSize, setMemberPageSize] = useState(20)

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedKeySearch(keySearch.trim())
      setKeyPage(1)
    }, 200)
    return () => window.clearTimeout(timer)
  }, [keySearch])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedMemberSearch(memberSearch.trim())
      setMemberPage(1)
    }, 200)
    return () => window.clearTimeout(timer)
  }, [memberSearch])

  const fromDate = useMemo(() => {
    const dt = new Date(anchorMs - rangeDays * 86_400_000)
    return granularity === 'day'
      ? dt.toISOString().slice(0, 10)
      : dt.toISOString()
  }, [anchorMs, rangeDays, granularity])

  const dayFrom = useMemo(
    () =>
      new Date(anchorMs - rangeDays * 86_400_000).toISOString().slice(0, 10),
    [anchorMs, rangeDays]
  )

  const summaryQuery = useQuery({
    queryKey: ['usage-summary', accountId, dayFrom],
    queryFn: () => billingApi.getUsageSummary(accountId!, { from: dayFrom }),
    enabled: Boolean(accountId),
  })
  const seriesQuery = useQuery({
    queryKey: ['usage-timeseries', accountId, granularity, fromDate],
    queryFn: () =>
      billingApi.getUsageTimeseries(accountId!, {
        granularity,
        from: fromDate,
      }),
    enabled: Boolean(accountId),
  })
  const byModelQuery = useQuery({
    queryKey: ['usage-by-model', accountId, dayFrom],
    queryFn: () =>
      billingApi.getUsageByModel(accountId!, { from: dayFrom, limit: 100 }),
    enabled: Boolean(accountId),
  })
  const byKeyQuery = useQuery({
    queryKey: [
      'usage-by-key',
      accountId,
      dayFrom,
      debouncedKeySearch,
      keyPage,
      keyPageSize,
    ],
    queryFn: () =>
      billingApi.getUsageByKey(accountId!, {
        from: dayFrom,
        limit: keyPageSize,
        offset: (keyPage - 1) * keyPageSize,
        ...(debouncedKeySearch ? { search: debouncedKeySearch } : {}),
      }),
    enabled: Boolean(accountId),
  })
  const canReadByMember =
    Boolean(workspace.billingAccount?.enterpriseManaged) &&
    ['OWNER', 'FINANCE'].includes(workspace.org?.role ?? '')
  const byMemberQuery = useQuery({
    queryKey: [
      'usage-by-member',
      accountId,
      dayFrom,
      debouncedMemberSearch,
      memberGroupBy,
      memberPage,
      memberPageSize,
    ],
    queryFn: () =>
      billingApi.getUsageByMember(accountId!, {
        from: dayFrom,
        group_by: memberGroupBy,
        limit: memberPageSize,
        offset: (memberPage - 1) * memberPageSize,
        ...(debouncedMemberSearch ? { search: debouncedMemberSearch } : {}),
      }),
    enabled: Boolean(accountId && canReadByMember),
  })

  const currency =
    summaryQuery.data?.currency ?? workspace.billingAccount?.currency

  const modelCols: ColumnDef<UsageByModelRow>[] = [
    { accessorKey: 'model', header: '模型' },
    { accessorKey: 'operation', header: '协议/操作' },
    {
      accessorKey: 'request_count',
      header: '请求数',
      cell: ({ row }) => fmt(row.original.request_count),
    },
    {
      accessorKey: 'input_tokens',
      header: '输入 Token',
      cell: ({ row }) => fmt(row.original.input_tokens),
    },
    {
      accessorKey: 'output_tokens',
      header: '输出 Token',
      cell: ({ row }) => fmt(row.original.output_tokens),
    },
    {
      accessorKey: 'cached_input_tokens',
      header: '缓存命中',
      cell: ({ row }) => fmt(row.original.cached_input_tokens),
    },
    {
      accessorKey: 'reasoning_tokens',
      header: '推理 Token',
      cell: ({ row }) => fmt(row.original.reasoning_tokens),
    },
    {
      accessorKey: 'customer_atoms',
      header: '费用',
      cell: ({ row }) => (
        <Amount atoms={row.original.customer_atoms} currency={currency} />
      ),
    },
  ]

  const keyCols: ColumnDef<UsageByKeyRow>[] = [
    {
      accessorKey: 'key_name',
      header: '密钥名称',
      cell: ({ row }) => row.original.key_name ?? '已删除 / 临时密钥',
    },
    {
      accessorKey: 'key_prefix',
      header: '前缀',
      cell: ({ row }) => (
        <span className='font-mono text-xs'>
          {row.original.key_prefix ?? '—'}
        </span>
      ),
    },
    {
      accessorKey: 'request_count',
      header: '请求数',
      cell: ({ row }) => fmt(row.original.request_count),
    },
    {
      accessorKey: 'input_tokens',
      header: '输入 Token',
      cell: ({ row }) => fmt(row.original.input_tokens),
    },
    {
      accessorKey: 'output_tokens',
      header: '输出 Token',
      cell: ({ row }) => fmt(row.original.output_tokens),
    },
    {
      accessorKey: 'customer_atoms',
      header: '费用',
      cell: ({ row }) => (
        <Amount atoms={row.original.customer_atoms} currency={currency} />
      ),
    },
  ]

  const memberCols: ColumnDef<UsageByMemberRow>[] = [
    {
      accessorKey: 'display_name',
      header: '成员',
      cell: ({ row }) => (
        <div className='min-w-0'>
          <div className='truncate font-medium'>
            {row.original.display_name ||
              row.original.email ||
              row.original.user_id.slice(0, 8)}
          </div>
          {row.original.display_name && row.original.email && (
            <div className='truncate text-xs text-muted-foreground'>
              {row.original.email}
            </div>
          )}
        </div>
      ),
    },
    ...(memberGroupBy === 'member'
      ? [
          {
            accessorKey: 'model_count',
            header: '使用模型数',
            cell: ({ row }) => fmt(row.original.model_count ?? 0),
          } satisfies ColumnDef<UsageByMemberRow>,
        ]
      : [
          {
            accessorKey: 'model',
            header: '模型',
            cell: ({ row }) => row.original.model ?? '—',
          } satisfies ColumnDef<UsageByMemberRow>,
          {
            accessorKey: 'bucket_day',
            header: '日期 (UTC)',
            cell: ({ row }) =>
              row.original.bucket_day
                ? String(row.original.bucket_day).slice(0, 10)
                : '—',
          } satisfies ColumnDef<UsageByMemberRow>,
        ]),
    {
      accessorKey: 'request_count',
      header: '请求数',
      cell: ({ row }) => fmt(row.original.request_count),
    },
    {
      accessorKey: 'input_tokens',
      header: '输入 Token',
      cell: ({ row }) => fmt(row.original.input_tokens),
    },
    {
      accessorKey: 'output_tokens',
      header: '输出 Token',
      cell: ({ row }) => fmt(row.original.output_tokens),
    },
    {
      accessorKey: 'cached_input_tokens',
      header: '缓存命中',
      cell: ({ row }) => fmt(row.original.cached_input_tokens ?? 0),
    },
    {
      accessorKey: 'reasoning_tokens',
      header: '推理 Token',
      cell: ({ row }) => fmt(row.original.reasoning_tokens ?? 0),
    },
    {
      accessorKey: 'customer_atoms',
      header: '费用',
      cell: ({ row }) => (
        <Amount atoms={row.original.customer_atoms} currency={currency} />
      ),
    },
  ]

  return (
    <PageLayout
      title='用量分析'
      description='按时间、模型、API Key 与企业成员维度洞察 Token（含 Prompt Cache 与 Reasoning）和消费结构。'
      actions={
        <div className='flex flex-wrap gap-2'>
          {ranges.map((item) => (
            <Button
              key={item.key}
              size='sm'
              variant={rangeDays === item.days ? 'secondary' : 'outline'}
              onClick={() => {
                setRangeDays(item.days)
                setKeyPage(1)
                setMemberPage(1)
              }}
            >
              {item.label}
            </Button>
          ))}
        </div>
      }
    >
      <QueryContent query={summaryQuery}>
        {(summary) => (
          <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
            <StatCard
              label='总消费'
              value={
                <Amount
                  atoms={summary.customer_atoms}
                  currency={summary.currency}
                />
              }
            />
            <StatCard label='总请求数' value={fmt(summary.request_count)} />
            <StatCard
              label='输入 / 输出 Token'
              value={fmt(
                BigInt(summary.input_tokens) + BigInt(summary.output_tokens)
              )}
              hint={`输入 ${fmt(summary.input_tokens)} · 输出 ${fmt(summary.output_tokens)}`}
            />
            <StatCard
              label='缓存 / 推理 Token'
              value={fmt(
                BigInt(summary.cached_input_tokens) +
                  BigInt(summary.reasoning_tokens)
              )}
              hint={`缓存 ${fmt(summary.cached_input_tokens)} · 推理 ${fmt(summary.reasoning_tokens)}`}
            />
          </div>
        )}
      </QueryContent>

      <SectionCard
        title='时间趋势'
        actions={
          <div className='flex gap-1'>
            {(['day', 'hour'] as const).map((g) => (
              <Button
                key={g}
                size='sm'
                variant={granularity === g ? 'secondary' : 'outline'}
                onClick={() => setGranularity(g)}
              >
                {g === 'day' ? '按天' : '按小时'}
              </Button>
            ))}
          </div>
        }
      >
        <QueryContent query={seriesQuery}>
          {(data) => (
            <UsageChart
              items={data.items}
              currency={data.currency}
              granularity={granularity}
            />
          )}
        </QueryContent>
      </SectionCard>

      <Tabs defaultValue='models' className='gap-4'>
        <TabsList>
          <TabsTrigger value='models'>按模型</TabsTrigger>
          <TabsTrigger value='keys'>按 API Key</TabsTrigger>
          {canReadByMember && (
            <TabsTrigger value='members'>按企业成员</TabsTrigger>
          )}
        </TabsList>
        <TabsContent value='models'>
          <QueryContent query={byModelQuery}>
            {({ items }) => (
              <DataGrid
                rows={items}
                columns={modelCols}
                getRowId={(r) => `${r.model}:${r.operation}`}
                emptyText='暂无按模型统计数据'
              />
            )}
          </QueryContent>
        </TabsContent>
        <TabsContent value='keys' className='space-y-3'>
          <Input
            placeholder='搜索密钥名称或前缀…'
            value={keySearch}
            onChange={(event) => setKeySearch(event.target.value)}
            className='max-w-xs'
          />
          <QueryContent query={byKeyQuery}>
            {({ items, total }) => (
              <div className='space-y-3'>
                <DataGrid
                  rows={items}
                  columns={keyCols}
                  getRowId={(r) => r.api_key_id ?? 'anon'}
                  emptyText='暂无按 Key 统计数据'
                />
                <Pager
                  page={keyPage}
                  pageSize={keyPageSize}
                  hasNext={
                    total !== undefined
                      ? keyPage * keyPageSize < total
                      : items.length >= keyPageSize
                  }
                  total={total}
                  onChange={(patch) => {
                    if (patch.pageSize !== undefined) {
                      setKeyPageSize(Number(patch.pageSize))
                      setKeyPage(1)
                    } else {
                      setKeyPage(
                        patch.page !== undefined ? Number(patch.page) : 1
                      )
                    }
                  }}
                />
              </div>
            )}
          </QueryContent>
        </TabsContent>
        {canReadByMember && (
          <TabsContent value='members' className='space-y-3'>
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <Input
                placeholder='搜索成员名称或邮箱…'
                value={memberSearch}
                onChange={(event) => setMemberSearch(event.target.value)}
                className='max-w-xs'
              />
              <div className='flex gap-1'>
                {(
                  [
                    ['member', '按成员汇总'],
                    ['detail', '按日模型明细'],
                  ] as const
                ).map(([mode, label]) => (
                  <Button
                    key={mode}
                    size='sm'
                    variant={memberGroupBy === mode ? 'secondary' : 'outline'}
                    onClick={() => {
                      setMemberGroupBy(mode)
                      setMemberPage(1)
                    }}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </div>
            <QueryContent query={byMemberQuery}>
              {({ items, total }) => (
                <div className='space-y-3'>
                  <DataGrid
                    rows={items}
                    columns={memberCols}
                    getRowId={(r) =>
                      memberGroupBy === 'member'
                        ? r.user_id
                        : `${r.user_id}:${r.model ?? ''}:${r.bucket_day ?? ''}`
                    }
                    emptyText='暂无按成员统计数据'
                  />
                  <Pager
                    page={memberPage}
                    pageSize={memberPageSize}
                    hasNext={
                      total !== undefined
                        ? memberPage * memberPageSize < total
                        : items.length >= memberPageSize
                    }
                    total={total}
                    onChange={(patch) => {
                      if (patch.pageSize !== undefined) {
                        setMemberPageSize(Number(patch.pageSize))
                        setMemberPage(1)
                      } else {
                        setMemberPage(
                          patch.page !== undefined ? Number(patch.page) : 1
                        )
                      }
                    }}
                  />
                </div>
              )}
            </QueryContent>
          </TabsContent>
        )}
      </Tabs>
    </PageLayout>
  )
}
