import { useCallback, useState } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { financeApi } from '@/api'
import {
  type CreditBatchInput,
  type CreditBatchItem,
  type CreditBatchResult,
} from '@/api/finance'
import { formatDateTime } from '@/lib/datetime'
import { atomsToDecimal } from '@/lib/money'
import { amount, reasonSchema } from '@/lib/validation'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import {
  ApiForm,
  ComboboxField,
  ConfirmAction,
  MultiSelectField,
  SelectField,
  SwitchField,
  TextField,
  TextareaField,
} from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid } from '@/components/resource-table'
import { useBillingAccounts, useUsers } from '@/features/shared/entity-options'
import { optionLabel, walletPolicyOptions } from '@/features/shared/options'
import { freezeReasonLabel } from './freeze-reason'

const policySchema = z.enum(['GIFT_FIRST', 'CASH_FIRST', 'EARLIEST_EXPIRY'])

const defaultSchema = z.object({
  default_credit_limit_decimal: amount('默认信用额度', { allowZero: true }),
  default_wallet_policy: policySchema,
})

const batchSchema = z
  .object({
    scope: z.enum([
      'ALL_BILLING_ACCOUNTS',
      'ORGANIZATION',
      'USER',
      'BILLING_ACCOUNTS',
    ]),
    org_id: z.string().trim(),
    user_id: z.string(),
    billing_account_ids: z.array(z.string()).max(500, '最多选择 500 个账户'),
    only_default_billing_account: z.boolean(),
    credit_limit_decimal: amount('信用额度', { allowZero: true }),
    policy: z.enum(['KEEP', ...policySchema.options]),
    reason: reasonSchema,
  })
  .superRefine((value, ctx) => {
    const requireId = (path: 'org_id' | 'user_id', message: string) => {
      if (!z.uuid().safeParse(value[path]).success)
        ctx.addIssue({ code: 'custom', path: [path], message })
    }
    if (value.scope === 'ORGANIZATION')
      requireId('org_id', '请填写正确的组织 ID')
    if (value.scope === 'USER') requireId('user_id', '请选择用户')
    if (value.scope === 'BILLING_ACCOUNTS') {
      if (value.billing_account_ids.length === 0)
        ctx.addIssue({
          code: 'custom',
          path: ['billing_account_ids'],
          message: '请至少选择一个账户',
        })
      else if (
        value.billing_account_ids.some((id) => !z.uuid().safeParse(id).success)
      )
        ctx.addIssue({
          code: 'custom',
          path: ['billing_account_ids'],
          message: '所有计费账户 ID 必须是合法的 UUID',
        })
    }
  })

const scopeOptions = [
  { value: 'BILLING_ACCOUNTS', label: '指定计费账户' },
  { value: 'ORGANIZATION', label: '指定组织' },
  { value: 'USER', label: '指定用户' },
  { value: 'ALL_BILLING_ACCOUNTS', label: '全部计费账户' },
]

type BatchRequest = Omit<CreditBatchInput, 'dry_run'>

function toBatchRequest(values: z.output<typeof batchSchema>): BatchRequest {
  const { scope, policy } = values
  return {
    scope,
    ...(scope === 'ORGANIZATION' ? { org_id: values.org_id } : {}),
    ...(scope === 'USER' ? { user_id: values.user_id } : {}),
    ...(scope === 'BILLING_ACCOUNTS'
      ? { billing_account_ids: values.billing_account_ids }
      : {}),
    only_default_billing_account: values.only_default_billing_account,
    credit_limit_decimal: values.credit_limit_decimal,
    ...(policy === 'KEEP' ? {} : { policy }),
    reason: values.reason,
  }
}

function DefaultPolicyCard() {
  const query = useQuery({
    queryKey: ['credit-default'],
    queryFn: financeApi.getDefaultCreditPolicy,
  })
  return (
    <SectionCard
      title='默认信用策略'
      description='平台默认的信用额度和扣款顺序。'
    >
      <QueryContent query={query}>
        {(policy) => (
          <>
            <ApiForm
              key={`${policy.default_credit_limit_atoms}:${policy.default_wallet_policy}`}
              schema={defaultSchema}
              defaultValues={{
                default_credit_limit_decimal: atomsToDecimal(
                  policy.default_credit_limit_atoms
                ),
                default_wallet_policy: policy.default_wallet_policy,
              }}
              onSubmit={financeApi.saveDefaultCreditPolicy}
              successText='默认信用策略已更新'
              refresh={['credit-default']}
            >
              {({ control }) => (
                <>
                  <TextField
                    control={control}
                    name='default_credit_limit_decimal'
                    label='默认信用额度'
                  />
                  <SelectField
                    control={control}
                    name='default_wallet_policy'
                    label='默认扣款顺序'
                    options={walletPolicyOptions}
                  />
                </>
              )}
            </ApiForm>
            <p className='text-xs text-muted-foreground'>
              最近更新：{formatDateTime(policy.updated_at)}
            </p>
          </>
        )}
      </QueryContent>
    </SectionCard>
  )
}

const resultColumns: ColumnDef<CreditBatchItem>[] = [
  {
    accessorKey: 'name',
    header: '计费账户',
    cell: ({ row }) => (
      <CopyableText
        value={row.original.billing_account_id}
        label={row.original.name}
      />
    ),
  },
  {
    id: 'current',
    header: '当前额度',
    cell: ({ row }) => (
      <Amount
        atoms={row.original.current_credit_limit_atoms}
        currency={row.original.currency}
      />
    ),
  },
  {
    id: 'next',
    header: '调整后额度',
    cell: ({ row }) => (
      <Amount
        atoms={
          row.original.next_credit_limit_atoms ??
          row.original.credit_limit_atoms
        }
        currency={row.original.currency}
      />
    ),
  },
  {
    id: 'debt',
    header: '欠款',
    cell: ({ row }) => (
      <Amount
        atoms={row.original.current_debt_atoms ?? row.original.debt_atoms}
        currency={row.original.currency}
      />
    ),
  },
  {
    id: 'policy',
    header: '扣款顺序',
    cell: ({ row }) => {
      const current = row.original.current_policy
      const next = row.original.next_policy
      if (current && next && current !== next) {
        return `${optionLabel(walletPolicyOptions, current)} → ${optionLabel(walletPolicyOptions, next)}`
      }
      return optionLabel(walletPolicyOptions, next ?? current)
    },
  },
  {
    id: 'result',
    header: '结果',
    cell: ({ row }) => {
      const { ok, error, will_freeze_due_to_debt, freeze_reason } = row.original
      if (ok === false)
        return (
          <span className='whitespace-normal text-destructive'>{error}</span>
        )
      if (will_freeze_due_to_debt)
        return <Badge variant='destructive'>欠款超额，将冻结</Badge>
      if (freeze_reason)
        return (
          <Badge variant='destructive'>
            {freezeReasonLabel(freeze_reason)}
          </Badge>
        )
      return ok ? '已更新' : '可以更新'
    },
  },
]

function BatchResult({ result }: { result: CreditBatchResult }) {
  return (
    <div className='space-y-3'>
      <p className='text-sm'>
        {result.dry_run ? '预览结果' : '执行结果'}：匹配 {result.matched_count}{' '}
        个，
        {!result.dry_run && `更新 ${result.updated_count} 个，`}
        失败 {result.failed_count} 个
      </p>
      <DataGrid
        rows={result.items}
        columns={resultColumns}
        getRowId={(item) => item.billing_account_id}
        emptyText='没有匹配的计费账户'
      />
    </div>
  )
}

function BatchPolicyCard() {
  const accounts = useBillingAccounts()
  const users = useUsers()
  const [preview, setPreview] = useState<{
    request: BatchRequest
    result: CreditBatchResult
  } | null>(null)
  const [applied, setApplied] = useState<CreditBatchResult | null>(null)
  const [confirming, setConfirming] = useState(false)
  const clearPreview = useCallback(() => setPreview(null), [])

  return (
    <SectionCard
      title='批量调整信用额度'
      description='先预览每个账户的变化，再执行，最多可匹配 500 个账户。不同币种的账户会使用相同的额度数值，请先确认币种。'
    >
      <ApiForm
        schema={batchSchema}
        defaultValues={{
          scope: 'BILLING_ACCOUNTS',
          org_id: '',
          user_id: '',
          billing_account_ids: [],
          only_default_billing_account: false,
          credit_limit_decimal: '',
          policy: 'KEEP',
          reason: '',
        }}
        submitText='预览变更'
        successText='预览已生成'
        onSubmit={async (values) => {
          setApplied(null)
          const request = toBatchRequest(values)
          const { data, pending } = await financeApi.batchCreditPolicy({
            ...request,
            dry_run: true,
          })
          return { pending, data: { request, result: data } }
        }}
        onDone={({ data }) => setPreview(data)}
        onEdit={clearPreview}
      >
        {({ control, watch }) => (
          <>
            <SelectField
              control={control}
              name='scope'
              label='适用范围'
              options={scopeOptions}
            />
            {watch('scope') === 'ORGANIZATION' && (
              <TextField control={control} name='org_id' label='组织 ID' />
            )}
            {watch('scope') === 'USER' && (
              <ComboboxField
                control={control}
                name='user_id'
                label='用户'
                options={users.options}
                loading={users.loading}
              />
            )}
            {watch('scope') === 'BILLING_ACCOUNTS' && (
              <MultiSelectField
                control={control}
                name='billing_account_ids'
                label='计费账户'
                options={accounts.options}
                allowCustom
              />
            )}
            <TextField
              control={control}
              name='credit_limit_decimal'
              label='信用额度'
              description='按各账户自己的币种设置，不做汇率换算。'
            />
            <SelectField
              control={control}
              name='policy'
              label='扣款顺序'
              options={[
                { value: 'KEEP', label: '保持不变' },
                ...walletPolicyOptions,
              ]}
            />
            {watch('scope') === 'USER' && (
              <div className='full'>
                <SwitchField
                  control={control}
                  name='only_default_billing_account'
                  label='仅调整默认计费账户'
                />
              </div>
            )}
            <div className='full'>
              <TextareaField control={control} name='reason' label='原因' />
            </div>
          </>
        )}
      </ApiForm>
      {preview && (
        <div className='space-y-4'>
          <BatchResult result={preview.result} />
          <Button
            variant='destructive'
            disabled={preview.result.matched_count === 0}
            onClick={() => setConfirming(true)}
          >
            执行调整
          </Button>
        </div>
      )}
      {applied && <BatchResult result={applied} />}
      {confirming && preview && (
        <ConfirmAction
          title='确认批量调整信用额度'
          description={`预览时匹配到 ${preview.result.matched_count} 个账户，将按相同条件执行。如果账户数据已变化，实际结果可能不同。`}
          confirmText='确认执行'
          destructive
          successText='批量调整已执行，请查看各账户结果'
          refresh={['wallet']}
          onConfirm={async () => {
            const response = await financeApi.batchCreditPolicy({
              ...preview.request,
              dry_run: false,
            })
            setApplied(response.data)
            setPreview(null)
            return response
          }}
          onClose={() => setConfirming(false)}
        />
      )}
    </SectionCard>
  )
}

export function CreditPolicyPage() {
  return (
    <PageLayout
      title='信用策略'
      description='设置平台默认策略，或批量调整已有账户的信用额度。'
    >
      <DefaultPolicyCard />
      <BatchPolicyCard />
    </PageLayout>
  )
}
