import { useState } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { parityApi } from '@/api'
import { Plus } from 'lucide-react'
import { type JsonObject } from '@/api/shared'
import { formatDateTime, isoToLocalInput } from '@/lib/datetime'
import { rowsToQuantities, usageRowsSchema } from '@/lib/pricing'
import { formatRatioPercent, ratioPercentInput } from '@/lib/ratio'
import {
  currencySchema,
  integer,
  jsonObjectText,
  optionalDateTimeInput,
  optionalText,
  optionalUuid,
  uuidSchema,
} from '@/lib/validation'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { JsonView } from '@/components/display/json-view'
import { StatusBadge } from '@/components/display/status-badge'
import {
  ApiForm,
  ComboboxField,
  FormDialog,
  NumberField,
  PercentageField,
  SelectField,
  SwitchField,
  TextField,
  TextareaField,
  UsageField,
} from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid, RowActions } from '@/components/resource-table'
import { CurrencyField } from '@/features/shared/currency-select'
import {
  useBillingAccounts,
  useChannels,
  useModels,
  usePricingTemplates,
} from '@/features/shared/entity-options'
import { operationOptions } from '@/features/shared/options'

type ModifierRow = {
  id: string
  layer: 'PRODUCT' | 'COMMERCIAL'
  kind: 'MULTIPLIER' | 'EXACT_RATE_CARD'
  stacking: 'MULTIPLY' | 'BEST_FOR_CUSTOMER' | 'EXCLUSIVE'
  priority: number
  enabled: boolean
  effective_from: string | null
  effective_to: string | null
  time_windows: JsonObject[] | null
  match: JsonObject
  multiplier_numerator: string | null
  multiplier_denominator: string | null
  rate_card_price_version_id: string | null
}

function asModifier(raw: JsonObject): ModifierRow {
  return {
    id: String(raw.id ?? ''),
    layer: raw.layer === 'COMMERCIAL' ? 'COMMERCIAL' : 'PRODUCT',
    kind: raw.kind === 'EXACT_RATE_CARD' ? 'EXACT_RATE_CARD' : 'MULTIPLIER',
    stacking:
      raw.stacking === 'BEST_FOR_CUSTOMER' || raw.stacking === 'EXCLUSIVE'
        ? raw.stacking
        : 'MULTIPLY',
    priority: Number(raw.priority ?? 0),
    enabled: raw.enabled !== false,
    effective_from:
      typeof raw.effective_from === 'string' ? raw.effective_from : null,
    effective_to:
      typeof raw.effective_to === 'string' ? raw.effective_to : null,
    time_windows: Array.isArray(raw.time_windows)
      ? (raw.time_windows as JsonObject[])
      : null,
    match:
      raw.match && typeof raw.match === 'object' && !Array.isArray(raw.match)
        ? (raw.match as JsonObject)
        : {},
    multiplier_numerator:
      typeof raw.multiplier_numerator === 'string'
        ? raw.multiplier_numerator
        : null,
    multiplier_denominator:
      typeof raw.multiplier_denominator === 'string'
        ? raw.multiplier_denominator
        : null,
    rate_card_price_version_id:
      typeof raw.rate_card_price_version_id === 'string'
        ? raw.rate_card_price_version_id
        : null,
  }
}

const optionalTimeWindows = z.string().transform((raw, ctx) => {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (!Array.isArray(parsed)) {
      ctx.addIssue({ code: 'custom', message: '时段窗口必须是 JSON 数组' })
      return z.NEVER
    }
    return parsed as JsonObject[]
  } catch {
    ctx.addIssue({ code: 'custom', message: '时段窗口必须是合法 JSON 数组' })
    return z.NEVER
  }
})

const modifierSchema = z.object({
  layer: z.enum(['PRODUCT', 'COMMERCIAL']),
  stacking: z.enum(['MULTIPLY', 'BEST_FOR_CUSTOMER', 'EXCLUSIVE']),
  priority: integer('优先级', -1_000_000, 1_000_000),
  enabled: z.boolean(),
  time_windows: optionalTimeWindows,
  match: jsonObjectText,
  multiplier_percent: z.string(),
  rate_card_price_version_id: z.string().trim(),
})

const simulateSchema = z.object({
  model: z.string().trim().min(1, '请选择或填写模型'),
  operation: z.string().min(1, '请选择操作类型'),
  currency: currencySchema,
  billing_account_id: optionalUuid,
  channel_id: optionalUuid,
  execution_mode: z.enum(['SYNC', 'BATCH']),
  service_tier: optionalText('服务等级', 64),
  region: optionalText('区域', 64),
  usage: usageRowsSchema,
  attrs: jsonObjectText,
})

function ModifierDialog({
  modifier,
  onClose,
}: {
  modifier?: ModifierRow
  onClose: () => void
}) {
  const customerPrices = usePricingTemplates('CUSTOMER')
  const supplierPrices = usePricingTemplates('SUPPLIER')
  const multiplier = ratioPercentInput(38, {
    numerator: modifier?.multiplier_numerator ?? '9',
    denominator: modifier?.multiplier_denominator ?? '10',
  })
  const fields = modifierSchema.extend({
    effective_from: optionalDateTimeInput(modifier?.effective_from),
    effective_to: optionalDateTimeInput(modifier?.effective_to),
  })
  const schema = z
    .discriminatedUnion('kind', [
      fields.extend({ kind: z.literal('EXACT_RATE_CARD') }),
      fields.extend({
        kind: z.literal('MULTIPLIER'),
        multiplier_percent: multiplier.schema,
      }),
    ])
    .superRefine((value, ctx) => {
      if (value.kind !== 'EXACT_RATE_CARD') return
      if (value.stacking === 'BEST_FOR_CUSTOMER') {
        ctx.addIssue({
          code: 'custom',
          path: ['stacking'],
          message: '指定价目表不能使用 BEST_FOR_CUSTOMER 叠加策略',
        })
      }
      if (!uuidSchema.safeParse(value.rate_card_price_version_id).success) {
        ctx.addIssue({
          code: 'custom',
          path: ['rate_card_price_version_id'],
          message: '请选择或填写合法的价格版本 ID',
        })
      }
    })
  const allPriceOptions = [
    ...customerPrices.priceOptions.map((o) => ({
      ...o,
      label: `[客户] ${o.label}`,
    })),
    ...supplierPrices.priceOptions.map((o) => ({
      ...o,
      label: `[上游] ${o.label}`,
    })),
  ]
  return (
    <FormDialog
      title={modifier ? '编辑调价规则' : '新建调价规则'}
      description='支持按产品层（PRODUCT）或商务层（COMMERCIAL）配置倍率折扣、分时高峰加价或指定价目表。'
      wide
      schema={schema}
      defaultValues={{
        layer: modifier?.layer ?? 'COMMERCIAL',
        kind: modifier?.kind ?? 'MULTIPLIER',
        stacking: modifier?.stacking ?? 'MULTIPLY',
        priority: modifier?.priority ?? 0,
        enabled: modifier?.enabled ?? true,
        effective_from: modifier?.effective_from
          ? isoToLocalInput(modifier.effective_from)
          : '',
        effective_to: modifier?.effective_to
          ? isoToLocalInput(modifier.effective_to)
          : '',
        time_windows: modifier?.time_windows
          ? JSON.stringify(modifier.time_windows, null, 2)
          : '',
        match: JSON.stringify(modifier?.match ?? { side: 'CUSTOMER' }, null, 2),
        multiplier_percent: multiplier.defaultValue,
        rate_card_price_version_id: modifier?.rate_card_price_version_id ?? '',
      }}
      submitText='保存规则'
      successText='调价规则已保存'
      refresh={['pricing-modifiers']}
      onSubmit={(values) =>
        parityApi.upsertPricingModifier({
          ...(modifier ? { id: modifier.id } : {}),
          layer: values.layer,
          kind: values.kind,
          stacking: values.stacking,
          priority: values.priority,
          enabled: values.enabled,
          match: values.match,
          effective_from: values.effective_from ?? null,
          effective_to: values.effective_to ?? null,
          time_windows: values.time_windows,
          ...(values.kind === 'MULTIPLIER'
            ? {
                multiplier_numerator: values.multiplier_percent.numerator,
                multiplier_denominator: values.multiplier_percent.denominator,
              }
            : {
                rate_card_price_version_id: values.rate_card_price_version_id,
              }),
        })
      }
      onClose={onClose}
    >
      {({ control, watch }) => (
        <>
          <SelectField
            control={control}
            name='layer'
            label='规则层级'
            options={[
              { value: 'PRODUCT', label: '产品层（PRODUCT）' },
              { value: 'COMMERCIAL', label: '商务层（COMMERCIAL）' },
            ]}
          />
          <SelectField
            control={control}
            name='kind'
            label='调价类型'
            options={[
              { value: 'MULTIPLIER', label: '倍率（MULTIPLIER）' },
              { value: 'EXACT_RATE_CARD', label: '价目表（EXACT_RATE_CARD）' },
            ]}
          />
          <SelectField
            control={control}
            name='stacking'
            label='叠加策略'
            options={[
              { value: 'MULTIPLY', label: '连乘叠加（MULTIPLY）' },
              {
                value: 'BEST_FOR_CUSTOMER',
                label: '客户最优（BEST_FOR_CUSTOMER）',
              },
              { value: 'EXCLUSIVE', label: '互斥独占（EXCLUSIVE）' },
            ]}
          />
          <NumberField control={control} name='priority' label='优先级' />
          {watch('kind') === 'MULTIPLIER' ? (
            <PercentageField
              control={control}
              name='multiplier_percent'
              label='价格倍率'
              description='例如 90% 表示按原价的 90% 计费。'
              approximate={multiplier.approximate}
            />
          ) : (
            <div className='full'>
              <ComboboxField
                control={control}
                name='rate_card_price_version_id'
                label='价格版本 ID'
                options={allPriceOptions}
                loading={customerPrices.loading || supplierPrices.loading}
              />
            </div>
          )}
          <TextField
            control={control}
            name='effective_from'
            label='生效时间（选填）'
            type='datetime-local'
          />
          <TextField
            control={control}
            name='effective_to'
            label='失效时间（选填）'
            type='datetime-local'
          />
          <div className='full'>
            <SwitchField control={control} name='enabled' label='启用规则' />
          </div>
          <div className='full'>
            <TextareaField
              control={control}
              name='match'
              label='匹配条件（JSON）'
              description='支持 side、model、operation、execution_mode、service_tier、region、billing_account_id、customer_group_id、channel_id、currency、attrs。currency 填 CNY、USD 或 POINTS 时只对该计费单位生效。'
              rows={5}
              code
            />
          </div>
          <div className='full'>
            <TextareaField
              control={control}
              name='time_windows'
              label='分时窗口（JSON 数组，选填）'
              description='例如 [{"timezone":"Asia/Shanghai","days_of_week":[1,2,3,4,5],"start_minute":540,"end_minute":720}]，留空表示全天生效。'
              rows={3}
              code
            />
          </div>
        </>
      )}
    </FormDialog>
  )
}

export function PricingSimulator() {
  const models = useModels()
  const accounts = useBillingAccounts()
  const channels = useChannels()
  const [result, setResult] = useState<JsonObject | null>(null)

  const customerBreakdown = result?.customer_breakdown as
    { total_atoms?: string; currency?: string } | undefined
  const supplierBreakdown = result?.supplier_breakdown as
    { total_atoms?: string; currency?: string } | undefined
  const margin = result?.margin as
    | {
        gross_margin_atoms?: string | null
        customer_currency?: string
        margin_bps?: string | null
      }
    | undefined

  return (
    <SectionCard
      title='价格与毛利试算'
      description='按线上生效目录、客户专属价、调价规则和汇率实时试算费用与毛利。'
    >
      <ApiForm
        schema={simulateSchema}
        defaultValues={{
          model: '',
          operation: 'chat',
          currency: '',
          billing_account_id: '',
          channel_id: '',
          execution_mode: 'SYNC',
          service_tier: '',
          region: '',
          usage: [
            { dimension: 'input_tokens', quantity: '1000' },
            { dimension: 'output_tokens', quantity: '500' },
          ],
          attrs: '{}',
        }}
        submitText='执行试算'
        successText='试算完成'
        onSubmit={({ usage, attrs, ...rest }) => {
          setResult(null)
          return parityApi.simulatePricing({
            ...rest,
            usage: rowsToQuantities(usage),
            ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
          })
        }}
        onDone={({ data }) => setResult(data)}
      >
        {({ control }) => (
          <>
            <ComboboxField
              control={control}
              name='model'
              label='模型'
              options={models.options}
              loading={models.loading}
            />
            <SelectField
              control={control}
              name='operation'
              label='操作类型'
              options={operationOptions}
            />
            <CurrencyField control={control} name='currency' label='客户币种' />
            <SelectField
              control={control}
              name='execution_mode'
              label='执行方式'
              options={[
                { value: 'SYNC', label: '同步（SYNC）' },
                { value: 'BATCH', label: '批处理（BATCH）' },
              ]}
            />
            <ComboboxField
              control={control}
              name='billing_account_id'
              label='计费账户（选填）'
              options={accounts.options}
              loading={accounts.loading}
              emptyLabel='不指定'
            />
            <ComboboxField
              control={control}
              name='channel_id'
              label='渠道（选填）'
              options={channels.options}
              loading={channels.loading}
              emptyLabel='不指定'
            />
            <TextField
              control={control}
              name='service_tier'
              label='服务等级（选填）'
            />
            <TextField control={control} name='region' label='区域（选填）' />
            <div className='full'>
              <UsageField control={control} name='usage' label='用量' />
            </div>
            <div className='full'>
              <TextareaField
                control={control}
                name='attrs'
                label='计价属性（JSON）'
                rows={4}
                code
              />
            </div>
          </>
        )}
      </ApiForm>
      {result && (
        <div className='space-y-4 border-t pt-4'>
          <DetailList
            items={[
              {
                label: '客户费用',
                value: customerBreakdown?.total_atoms ? (
                  <Amount
                    atoms={customerBreakdown.total_atoms}
                    currency={customerBreakdown.currency}
                  />
                ) : (
                  '—'
                ),
              },
              {
                label: '上游成本',
                value: supplierBreakdown?.total_atoms ? (
                  <Amount
                    atoms={supplierBreakdown.total_atoms}
                    currency={supplierBreakdown.currency}
                  />
                ) : (
                  '—'
                ),
              },
              {
                label: '毛利',
                value: margin?.gross_margin_atoms ? (
                  <Amount
                    atoms={margin.gross_margin_atoms}
                    currency={margin.customer_currency}
                  />
                ) : (
                  '—'
                ),
              },
            ]}
          />
          <details>
            <summary className='cursor-pointer text-sm text-muted-foreground'>
              查看完整试算 JSON
            </summary>
            <JsonView className='mt-2' value={result} />
          </details>
        </div>
      )}
    </SectionCard>
  )
}

const layerLabels: Record<ModifierRow['layer'], string> = {
  PRODUCT: '产品层',
  COMMERCIAL: '商务层',
}

const kindLabels: Record<ModifierRow['kind'], string> = {
  MULTIPLIER: '倍率折扣/加价',
  EXACT_RATE_CARD: '指定价目表',
}

const stackingLabels: Record<ModifierRow['stacking'], string> = {
  MULTIPLY: '连乘叠加',
  BEST_FOR_CUSTOMER: '取客户最优',
  EXCLUSIVE: '互斥独占',
}

function summarizeMatch(match: JsonObject): string {
  const parts: string[] = []
  if (typeof match.side === 'string') {
    parts.push(
      match.side === 'CUSTOMER'
        ? '客户侧'
        : match.side === 'SUPPLIER'
          ? '上游侧'
          : match.side
    )
  }
  if (typeof match.model === 'string') parts.push(`模型:${match.model}`)
  if (Array.isArray(match.models) && match.models.length > 0) {
    parts.push(
      `模型:${match.models.slice(0, 2).join(',')}${match.models.length > 2 ? '…' : ''}`
    )
  }
  if (typeof match.customer_group_id === 'string')
    parts.push(`客户组:${match.customer_group_id}`)
  if (typeof match.operation === 'string') parts.push(`操作:${match.operation}`)
  if (typeof match.service_tier === 'string')
    parts.push(`等级:${match.service_tier}`)
  if (typeof match.region === 'string') parts.push(`区域:${match.region}`)
  return parts.length > 0 ? parts.join(' · ') : '全部命中'
}

export function PricingModifiersPage({
  hideSimulator = false,
}: {
  hideSimulator?: boolean
} = {}) {
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<ModifierRow | null>(null)
  const [layerFilter, setLayerFilter] = useState<string>('')
  const [enabledFilter, setEnabledFilter] = useState<string>('')
  const queryParams = {
    layer: layerFilter || undefined,
    enabled: enabledFilter || undefined,
  }
  const query = useQuery({
    queryKey: ['pricing-modifiers', queryParams],
    queryFn: () => parityApi.listPricingModifiers(queryParams),
  })

  const columns: ColumnDef<ModifierRow>[] = [
    {
      accessorKey: 'id',
      header: '规则 ID',
      cell: ({ row }) => <CopyableText value={row.original.id} />,
    },
    {
      accessorKey: 'layer',
      header: '层级',
      cell: ({ row }) => layerLabels[row.original.layer],
    },
    {
      accessorKey: 'kind',
      header: '类型',
      cell: ({ row }) => kindLabels[row.original.kind],
    },
    {
      accessorKey: 'stacking',
      header: '叠加策略',
      cell: ({ row }) => stackingLabels[row.original.stacking],
    },
    {
      id: 'matchSummary',
      header: '适用范围',
      cell: ({ row }) => (
        <span className='text-xs text-muted-foreground'>
          {summarizeMatch(row.original.match)}
        </span>
      ),
    },
    { accessorKey: 'priority', header: '优先级' },
    {
      id: 'effect',
      header: '效果',
      cell: ({ row: { original } }) =>
        original.kind === 'MULTIPLIER'
          ? formatRatioPercent(
              original.multiplier_numerator,
              original.multiplier_denominator
            )
          : original.rate_card_price_version_id
            ? original.rate_card_price_version_id.slice(0, 8)
            : '—',
    },
    {
      accessorKey: 'enabled',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='enabled' value={row.original.enabled} />
      ),
    },
    {
      accessorKey: 'effective_from',
      header: '生效时间',
      cell: ({ row }) => formatDateTime(row.original.effective_from),
    },
    {
      id: 'actions',
      cell: ({ row }) => (
        <RowActions
          actions={[
            { label: '编辑', onSelect: () => setEditing(row.original) },
          ]}
        />
      ),
    },
  ]

  const modifiersContent = (
    <div className='space-y-3'>
      <div className='flex flex-wrap gap-2'>
        {[
          { value: '', label: '全部层级' },
          { value: 'PRODUCT', label: '产品层' },
          { value: 'COMMERCIAL', label: '商务层' },
        ].map((opt) => (
          <Button
            key={opt.value || 'all-layer'}
            size='sm'
            variant={layerFilter === opt.value ? 'secondary' : 'outline'}
            onClick={() => setLayerFilter(opt.value)}
          >
            {opt.label}
          </Button>
        ))}
        {[
          { value: '', label: '全部状态' },
          { value: 'true', label: '仅启用' },
          { value: 'false', label: '仅停用' },
        ].map((opt) => (
          <Button
            key={opt.value || 'all-status'}
            size='sm'
            variant={enabledFilter === opt.value ? 'secondary' : 'outline'}
            onClick={() => setEnabledFilter(opt.value)}
          >
            {opt.label}
          </Button>
        ))}
      </div>
      <QueryContent query={query}>
        {({ items }) => (
          <DataGrid
            rows={items.map(asModifier)}
            columns={columns}
            getRowId={(row) => row.id}
            emptyText='暂无调价规则'
          />
        )}
      </QueryContent>
    </div>
  )

  return (
    <PageLayout
      title='调价规则与试算'
      description='管理全局与商务调价规则，并对线上生效目录执行实时价格和毛利试算。'
      actions={
        <Button onClick={() => setCreating(true)}>
          <Plus /> 新建调价规则
        </Button>
      }
    >
      {hideSimulator ? (
        modifiersContent
      ) : (
        <Tabs defaultValue='modifiers' className='gap-4'>
          <TabsList>
            <TabsTrigger value='modifiers'>调价规则</TabsTrigger>
            <TabsTrigger value='simulator'>价格试算器</TabsTrigger>
          </TabsList>
          <TabsContent value='modifiers'>{modifiersContent}</TabsContent>
          <TabsContent value='simulator'>
            <PricingSimulator />
          </TabsContent>
        </Tabs>
      )}
      {creating && <ModifierDialog onClose={() => setCreating(false)} />}
      {editing && (
        <ModifierDialog modifier={editing} onClose={() => setEditing(null)} />
      )}
    </PageLayout>
  )
}
