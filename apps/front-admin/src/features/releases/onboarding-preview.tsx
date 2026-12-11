import { useEffect, useState } from 'react'
import { z } from 'zod'
import { releasesApi } from '@/api'
import {
  type OnboardingPreview as Preview,
  type OnboardingRelease,
} from '@/api/releases'
import { rowsToQuantities, usageRowsSchema } from '@/lib/pricing'
import {
  currencySchema,
  integer,
  jsonObjectText,
  optionalDateTime,
  optionalText,
  optionalUuid,
  uuidSchema,
} from '@/lib/validation'
import { Amount } from '@/components/display/amount'
import { DetailList } from '@/components/display/detail-list'
import { JsonView } from '@/components/display/json-view'
import {
  ApiForm,
  ComboboxField,
  NumberField,
  SelectField,
  TextField,
  TextareaField,
  UsageField,
} from '@/components/form'
import { CurrencyField } from '@/features/shared/currency-select'
import { useBillingAccounts } from '@/features/shared/entity-options'

const schema = z.object({
  route_id: uuidSchema,
  operation: z.string().min(1, '请选择操作类型'),
  currency: currencySchema,
  billing_account_id: optionalUuid,
  execution_mode: z.enum(['SYNC', 'BATCH']),
  usage: usageRowsSchema,
  input_characters: z
    .string()
    .trim()
    .regex(/^(0|[1-9][0-9]{0,37})?$/, '请填写非负整数')
    .transform((value) => value || undefined),
  output_bound: integer('输出上限', 0, 10_000_000).optional(),
  estimated_input_tokens: integer('预估输入 Token', 1, 100_000_000).optional(),
  images: integer('图片数量', 1, 100).optional(),
  rated_at: optionalDateTime,
  service_tier: optionalText('服务等级', 64),
  region: optionalText('区域', 64),
  attrs: jsonObjectText,
  margin_policy: jsonObjectText,
})

const executionModes = [
  { value: 'SYNC', label: '同步' },
  { value: 'BATCH', label: '批处理' },
]

function formatBps(bps: string | null) {
  if (bps === null) return '—'
  const negative = bps.startsWith('-')
  const digits = (negative ? bps.slice(1) : bps).padStart(3, '0')
  return `${negative ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}%`
}

function PreviewResult({ preview }: { preview: Preview }) {
  const { customer_breakdown, supplier_breakdown, margin } = preview
  return (
    <div className='space-y-4'>
      <DetailList
        items={[
          {
            label: '客户费用',
            value: customer_breakdown && (
              <Amount
                atoms={customer_breakdown.total_atoms}
                currency={customer_breakdown.currency}
              />
            ),
          },
          {
            label: '上游成本',
            value: supplier_breakdown && (
              <Amount
                atoms={supplier_breakdown.total_atoms}
                currency={supplier_breakdown.currency}
              />
            ),
          },
          {
            label: '毛利',
            value:
              margin?.gross_margin_atoms != null ? (
                <Amount
                  atoms={margin.gross_margin_atoms}
                  currency={margin.customer_currency}
                />
              ) : (
                '无法计算'
              ),
          },
          { label: '毛利率', value: formatBps(margin?.margin_bps ?? null) },
          ...(margin
            ? [
                {
                  label: '是否符合毛利策略',
                  value: margin.allowed
                    ? '符合'
                    : `不符合${margin.reason ? `：${margin.reason}` : ''}`,
                },
              ]
            : []),
        ]}
      />
      <details>
        <summary className='cursor-pointer text-sm'>查看完整试算结果</summary>
        <JsonView value={preview} className='mt-2' />
      </details>
    </div>
  )
}

function AccountCurrencySync({
  selectedId,
  accounts,
  onSync,
}: {
  selectedId: string
  accounts: { id: string; gatewayBillingAccountId: string; currency: string }[]
  onSync: (currency: string) => void
}) {
  useEffect(() => {
    if (!selectedId) return
    const matched = accounts.find(
      (account) =>
        account.id === selectedId ||
        account.gatewayBillingAccountId === selectedId
    )
    if (matched) onSync(matched.currency)
  }, [selectedId, accounts, onSync])
  return null
}

export function OnboardingPreview({ release }: { release: OnboardingRelease }) {
  const accounts = useBillingAccounts()
  const [preview, setPreview] = useState<Preview | null>(null)
  const accountOptions = accounts.rows.map((account) => ({
    value: account.id,
    label: `${account.name}（${account.currency}）`,
  }))
  const routeOptions = release.deployments.map((deployment, index) => ({
    value: deployment.id,
    label: `部署 ${index + 1}：${deployment.upstream_model}`,
  }))
  function operationsFor(routeId?: string) {
    return (
      release.deployments.find((deployment) => deployment.id === routeId)
        ?.operation_allowlist ?? release.model.operations
    )
  }

  return (
    <div className='space-y-4'>
      <ApiForm
        schema={schema}
        defaultValues={{
          route_id: release.deployments[0]?.id ?? '',
          operation: operationsFor(release.deployments[0]?.id)[0] ?? '',
          currency: '',
          billing_account_id: '',
          execution_mode: 'SYNC',
          usage: [
            { dimension: 'input_tokens', quantity: '1000' },
            { dimension: 'output_tokens', quantity: '1000' },
          ],
          input_characters: '',
          output_bound: undefined,
          estimated_input_tokens: undefined,
          images: undefined,
          rated_at: '',
          service_tier: '',
          region: '',
          attrs: '{}',
          margin_policy: '{}',
        }}
        submitText='试算费用'
        successText='试算完成'
        onSubmit={({ usage, attrs, margin_policy, ...quote }) => {
          setPreview(null)
          return releasesApi.previewOnboarding({
            release,
            quote: {
              ...quote,
              usage: rowsToQuantities(usage),
              ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
              ...(Object.keys(margin_policy).length > 0
                ? { margin_policy }
                : {}),
            },
          })
        }}
        onDone={({ data }) => setPreview(data)}
      >
        {({ control, watch, setValue }) => (
          <>
            <AccountCurrencySync
              selectedId={watch('billing_account_id')}
              accounts={accounts.rows}
              onSync={(currency) => setValue('currency', currency)}
            />
            <SelectField
              control={control}
              name='route_id'
              label='部署'
              options={routeOptions}
            />
            <QuoteOperationSync
              value={watch('operation')}
              operations={operationsFor(watch('route_id'))}
              onSync={(operation) => setValue('operation', operation)}
            />
            <SelectField
              control={control}
              name='operation'
              label='操作类型'
              options={operationsFor(watch('route_id')).map((value) => ({
                value,
                label: value,
              }))}
            />
            <CurrencyField control={control} name='currency' label='客户币种' />
            <ComboboxField
              control={control}
              name='billing_account_id'
              label='计费账户（选填）'
              description='选择后会自动同步币种并应用该账户的专属价。'
              options={accountOptions}
              loading={accounts.loading}
              emptyLabel='不指定'
            />
            <SelectField
              control={control}
              name='execution_mode'
              label='执行方式'
              options={executionModes}
            />
            <TextField
              control={control}
              name='input_characters'
              label='输入字符数（选填）'
            />
            <div className='full'>
              <UsageField control={control} name='usage' label='用量' />
            </div>
            <NumberField
              control={control}
              name='output_bound'
              label='输出上限（选填）'
            />
            <NumberField
              control={control}
              name='estimated_input_tokens'
              label='预估输入 Token（选填）'
            />
            <NumberField
              control={control}
              name='images'
              label='图片数量（选填）'
            />
            <TextField
              control={control}
              name='rated_at'
              label='计价时间（选填）'
              type='datetime-local'
            />
            <TextField
              control={control}
              name='service_tier'
              label='服务等级（选填）'
            />
            <TextField control={control} name='region' label='区域（选填）' />
            <TextareaField
              control={control}
              name='attrs'
              label='计价属性（JSON）'
              rows={4}
              code
            />
            <TextareaField
              control={control}
              name='margin_policy'
              label='毛利策略（JSON）'
              description='支持 allow_negative_margin、min_margin_bps 和 max_loss_atoms。'
              rows={4}
              code
            />
          </>
        )}
      </ApiForm>
      {preview && <PreviewResult preview={preview} />}
    </div>
  )
}

function QuoteOperationSync({
  value,
  operations,
  onSync,
}: {
  value: string
  operations: string[]
  onSync: (operation: string) => void
}) {
  useEffect(() => {
    if (!operations.includes(value)) onSync(operations[0] ?? '')
  }, [operations, onSync, value])
  return null
}
