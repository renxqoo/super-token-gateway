import { useCallback, useState } from 'react'
import { z } from 'zod'
import { type ColumnDef } from '@tanstack/react-table'
import { financeApi } from '@/api'
import { SERVICE_POINTS } from '@gateway/kernel'
import {
  type CreditBatchInput,
  type CreditBatchItem,
  type CreditBatchResult,
} from '@/api/finance'
import { isValidAmount } from '@/lib/money'
import { reasonSchema } from '@/lib/validation'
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
import { SectionCard } from '@/components/page/section-card'
import { DataGrid } from '@/components/resource-table'
import { CurrencyField } from '@/features/shared/currency-select'
import { useBillingAccounts, useUsers } from '@/features/shared/entity-options'
import { optionLabel, walletPolicyOptions } from '@/features/shared/options'
import { DefaultCreditPoliciesCard } from './credit-policy-defaults-card'
import { freezeReasonLabel } from './freeze-reason'
import { RequestReservationPolicyCard } from './request-reservation-policy-card'

const policySchema = z.enum(['GIFT_FIRST', 'CASH_FIRST', 'EARLIEST_EXPIRY'])

const batchSchema = z
  .object({
    scope: z.enum([
      'ALL_BILLING_ACCOUNTS',
      'ORGANIZATION',
      'USER',
      'BILLING_ACCOUNTS',
    ]),
    mode: z.enum(['CUSTOM', 'INHERIT']),
    currency: z.string().trim(),
    only_inherited: z.boolean(),
    org_id: z.string().trim(),
    user_id: z.string(),
    billing_account_ids: z.array(z.string()).max(500, '最多选择 500 个账户'),
    only_default_billing_account: z.boolean(),
    credit_limit_decimal: z.string().trim(),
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
    if (value.currency && !/^[A-Z]{3,8}$/.test(value.currency.toUpperCase())) {
      ctx.addIssue({
        code: 'custom',
        path: ['currency'],
        message: '币种应为 3–8 位大写字母',
      })
    } else if (value.currency.toUpperCase() === SERVICE_POINTS) {
      ctx.addIssue({
        code: 'custom',
        path: ['currency'],
        message: '积分账户不支持信用授信',
      })
    }
    if (value.mode === 'CUSTOM') {
      if (!value.credit_limit_decimal) {
        ctx.addIssue({
          code: 'custom',
          path: ['credit_limit_decimal'],
          message: '请填写信用额度',
        })
      } else if (
        !isValidAmount(value.credit_limit_decimal, { allowZero: true })
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['credit_limit_decimal'],
          message: '信用额度格式不正确：最多 18 位小数，不能为负数',
        })
      }
    }
  })

const scopeOptions = [
  { value: 'BILLING_ACCOUNTS', label: '指定计费账户' },
  { value: 'ORGANIZATION', label: '指定组织' },
  { value: 'USER', label: '指定用户' },
  { value: 'ALL_BILLING_ACCOUNTS', label: '全部计费账户' },
]

const modeOptions = [
  { value: 'CUSTOM', label: '批量设为个人固定额度' },
  { value: 'INHERIT', label: '批量恢复跟随平台默认' },
]

type BatchRequest = Omit<CreditBatchInput, 'dry_run'>

function toBatchRequest(values: z.output<typeof batchSchema>): BatchRequest {
  const { scope, mode, policy } = values
  return {
    scope,
    mode,
    ...(values.currency ? { currency: values.currency.toUpperCase() } : {}),
    only_inherited: values.only_inherited,
    ...(scope === 'ORGANIZATION' ? { org_id: values.org_id } : {}),
    ...(scope === 'USER' ? { user_id: values.user_id } : {}),
    ...(scope === 'BILLING_ACCOUNTS'
      ? { billing_account_ids: values.billing_account_ids }
      : {}),
    only_default_billing_account: values.only_default_billing_account,
    ...(mode === 'CUSTOM'
      ? { credit_limit_decimal: values.credit_limit_decimal }
      : {}),
    ...(policy === 'KEEP' ? {} : { policy }),
    reason: values.reason,
  }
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
      const { ok, skipped, skipped_reason, error, will_freeze, freeze_reason } =
        row.original
      if (skipped) {
        return (
          <Badge variant='outline'>
            {skipped_reason === 'enterprise_managed'
              ? '已跳过（企业账户）'
              : '已跳过'}
          </Badge>
        )
      }
      if (ok === false)
        return (
          <span className='whitespace-normal text-destructive'>{error}</span>
        )
      if (will_freeze)
        return <Badge variant='destructive'>授信占用超额，将冻结</Badge>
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
        {(result.skipped_count ?? 0) > 0 && `跳过 ${result.skipped_count} 个，`}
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
      title='批量调整信用策略'
      description='支持批量设为个人固定额度，或批量恢复为跟随平台默认。企业账户会自动跳过；建议按币种筛选后先预览再执行，最多匹配 500 个账户。'
    >
      <ApiForm
        schema={batchSchema}
        defaultValues={{
          scope: 'BILLING_ACCOUNTS',
          mode: 'CUSTOM',
          currency: '',
          only_inherited: false,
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
        {({ control, watch }) => {
          const mode = watch('mode')
          const scope = watch('scope')
          return (
            <>
              <SelectField
                control={control}
                name='mode'
                label='批量模式'
                options={modeOptions}
              />
              <SelectField
                control={control}
                name='scope'
                label='适用范围'
                options={scopeOptions}
              />
              <CurrencyField
                control={control}
                name='currency'
                label='按币种筛选（选填）'
                emptyLabel='全部币种'
                existingCodes={accounts.rows
                  .map((account) => account.currency)
                  .filter((code) => code !== SERVICE_POINTS)}
              />
              {scope === 'ORGANIZATION' && (
                <TextField control={control} name='org_id' label='组织 ID' />
              )}
              {scope === 'USER' && (
                <ComboboxField
                  control={control}
                  name='user_id'
                  label='用户'
                  options={users.options}
                  loading={users.loading}
                />
              )}
              {scope === 'BILLING_ACCOUNTS' && (
                <MultiSelectField
                  control={control}
                  name='billing_account_ids'
                  label='计费账户'
                  options={accounts.options}
                  allowCustom
                />
              )}
              {mode === 'CUSTOM' && (
                <TextField
                  control={control}
                  name='credit_limit_decimal'
                  label='个人信用额度'
                  description='设为个人固定额度，后续修改平台默认时不会被覆盖；按各账户币种生效。'
                />
              )}
              <SelectField
                control={control}
                name='policy'
                label='扣款顺序'
                options={[
                  {
                    value: 'KEEP',
                    label:
                      mode === 'INHERIT' ? '同步恢复跟随平台默认' : '保持不变',
                  },
                  ...walletPolicyOptions,
                ]}
              />
              <div className='full'>
                <SwitchField
                  control={control}
                  name='only_inherited'
                  label='仅处理当前跟随平台默认的账户'
                  description='开启后将跳过已单独配置个人额度的账户。'
                />
              </div>
              {scope === 'USER' && (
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
          )
        }}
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
          title='确认批量调整信用策略'
          description={`预览时匹配到 ${preview.result.matched_count} 个账户，将按相同条件执行。如果账户数据已变化，实际结果可能不同。`}
          confirmText='确认执行'
          destructive
          successText='批量调整已执行，请查看各账户结果'
          refresh={['wallet', 'credit-defaults']}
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
      description='按币种设置平台默认信用策略（个人覆写优先、平台默认兜底），或批量调整账户额度。'
    >
      <RequestReservationPolicyCard />
      <DefaultCreditPoliciesCard />
      <BatchPolicyCard />
    </PageLayout>
  )
}
