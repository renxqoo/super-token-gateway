import { useCallback, useMemo, useState } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { financeApi } from '@/api'
import { SERVICE_POINTS } from '@gateway/kernel'
import {
  type CreditDefaultDebtPolicy,
  type DefaultCreditPolicyPreviewItem,
  type DefaultCreditPolicyResult,
  type DefaultCreditPolicyUpdateInput,
  type PlatformCreditDefault,
} from '@/api/finance'
import { formatDateTime } from '@/lib/datetime'
import { atomsToDecimal, compareAtoms, decimalToAtoms } from '@/lib/money'
import { amount, currencySchema, optionalText } from '@/lib/validation'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import {
  ApiForm,
  ConfirmAction,
  SelectField,
  TextField,
  TextareaField,
} from '@/components/form'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid } from '@/components/resource-table'
import { CurrencyField } from '@/features/shared/currency-select'
import { optionLabel, walletPolicyOptions } from '@/features/shared/options'
import { freezeReasonLabel } from './freeze-reason'

const policySchema = z.enum(['GIFT_FIRST', 'CASH_FIRST', 'EARLIEST_EXPIRY'])
const debtPolicySchema = z.enum(['APPLY_AND_FREEZE', 'PIN_INDEBTED_AS_CUSTOM'])

const debtPolicyOptions = [
  {
    value: 'APPLY_AND_FREEZE',
    label: '统一生效（欠款超额账户将自动冻结，充值还清后解冻）',
  },
  {
    value: 'PIN_INDEBTED_AS_CUSTOM',
    label: '仅将当前欠款超额账户转为个人固定额度，其余跟随新默认值',
  },
]

const isFiatCurrency = (currency: string) =>
  currency.trim().toUpperCase() !== SERVICE_POINTS

const defaultFormSchema = z.object({
  currency: currencySchema.refine(isFiatCurrency, '积分账户不支持信用授信'),
  default_credit_limit_decimal: amount('默认信用额度', { allowZero: true }),
  default_wallet_policy: policySchema,
  debt_policy: debtPolicySchema,
  reason: optionalText('原因', 500),
})

type DefaultApplyRequest = {
  currency: string
  body: Omit<DefaultCreditPolicyUpdateInput, 'dry_run'>
}

function previewFreezes(
  item: DefaultCreditPolicyPreviewItem,
  policy: CreditDefaultDebtPolicy
) {
  return item.pin_eligible
    ? policy === 'APPLY_AND_FREEZE' || item.will_freeze_if_pinned
    : item.will_freeze
}

function previewActionBadge(
  item: DefaultCreditPolicyPreviewItem,
  dryRun: boolean,
  debtPolicy: CreditDefaultDebtPolicy
) {
  if (item.ok === false || item.action === 'FAILED') {
    return (
      <span className='whitespace-normal text-destructive'>
        {item.error ?? '失败'}
      </span>
    )
  }
  if (item.action === 'CONFLICT') {
    return <Badge variant='destructive'>存在漂移冲突</Badge>
  }
  if (item.action === 'ADOPT_CUSTOM') {
    return <Badge variant='secondary'>保留网关历史值（转为个人配置）</Badge>
  }
  if (dryRun && item.pin_eligible) {
    if (debtPolicy === 'APPLY_AND_FREEZE')
      return <Badge variant='destructive'>欠款超过生效额度，将冻结</Badge>
    return item.will_freeze_if_pinned ? (
      <Badge variant='destructive'>锁定为个人额度后仍将冻结</Badge>
    ) : (
      <Badge variant='secondary'>欠款超额，锁定为个人额度</Badge>
    )
  }
  if (dryRun && item.will_freeze)
    return <Badge variant='destructive'>授信占用超额，将冻结</Badge>
  if (item.action === 'PIN_CUSTOM') {
    return <Badge variant='secondary'>欠款超额，锁定为个人额度</Badge>
  }
  if (item.freeze_reason) {
    return (
      <Badge variant='destructive'>
        {freezeReasonLabel(item.freeze_reason)}
      </Badge>
    )
  }
  if (item.action === 'UNCHANGED' || item.action === 'SYNCED') {
    return '无变化'
  }
  if (item.action === 'UPDATED') {
    return '已同步'
  }
  return '将更新'
}

function buildPreviewColumns(
  result: DefaultCreditPolicyResult,
  debtPolicy: CreditDefaultDebtPolicy
): ColumnDef<DefaultCreditPolicyPreviewItem>[] {
  return [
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
      header: '生效后额度',
      cell: ({ row }) => {
        const item = row.original
        const isActionableDebt =
          result.dry_run &&
          item.pin_eligible &&
          (item.action === 'UPDATE' || item.action === 'PIN_CUSTOM')
        const nextAtoms = isActionableDebt
          ? debtPolicy === 'PIN_INDEBTED_AS_CUSTOM'
            ? item.pinned_credit_limit_atoms
            : result.default_credit_limit_atoms
          : (item.next_credit_limit_atoms ?? item.credit_limit_atoms)
        return <Amount atoms={nextAtoms} currency={item.currency} />
      },
    },
    {
      id: 'debt',
      header: '当前欠款',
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
      id: 'action',
      header: '预期结果',
      cell: ({ row }) =>
        previewActionBadge(row.original, result.dry_run, debtPolicy),
    },
  ]
}

function DefaultPreviewPanel({
  result,
  debtPolicy,
  onDebtPolicyChange,
  onConfirm,
}: {
  result: DefaultCreditPolicyResult
  debtPolicy: CreditDefaultDebtPolicy
  onDebtPolicyChange: (policy: CreditDefaultDebtPolicy) => void
  onConfirm: () => void
}) {
  const pinCount = result.pin_eligible_count ?? 0
  const freezeCount = result.items.filter((item) =>
    previewFreezes(item, debtPolicy)
  ).length
  const columns = useMemo(
    () => buildPreviewColumns(result, debtPolicy),
    [result, debtPolicy]
  )
  return (
    <div className='space-y-4'>
      <div className='text-sm'>
        {result.dry_run ? (
          <>
            预览结果（{result.currency}）：跟随默认{' '}
            {result.matched_inherit_count ?? 0} 个， 已跳过个人配置{' '}
            {result.skipped_custom_count ?? 0} 个， 已跳过企业账户{' '}
            {result.skipped_enterprise_count ?? 0} 个
            {(result.will_adopt_custom_count ?? 0) > 0 &&
              `，自动转个人保护 ${result.will_adopt_custom_count} 个`}
            {freezeCount > 0 && `，预计冻结 ${freezeCount} 个`}
            {result.conflict_count > 0 && `，冲突 ${result.conflict_count} 个`}
            {result.failed_count > 0 && `，失败 ${result.failed_count} 个`}
          </>
        ) : (
          <>
            生效结果（{result.currency}，修订版 v{result.revision}）：已同步{' '}
            {result.synced_count ?? 0} 个（其中更新 {result.updated_count ?? 0}{' '}
            个）
            {(result.adopted_custom_count ?? 0) > 0 &&
              `，保护性转为个人 ${result.adopted_custom_count} 个`}
            {(result.pinned_custom_count ?? 0) > 0 &&
              `，欠款超额锁定个人 ${result.pinned_custom_count} 个`}
            {result.conflict_count > 0 && `，冲突 ${result.conflict_count} 个`}
            {(result.pending_count ?? 0) > 0 &&
              `，后台待继续同步 ${result.pending_count} 个`}
          </>
        )}
      </div>
      {result.dry_run && result.truncated && (
        <Alert>
          <AlertTitle>预览列表已截断（最多展示 500 个跟随账户）</AlertTitle>
          <AlertDescription>
            当前币种共有 {result.matched_inherit_count ?? 0} 个跟随账户，超出
            500
            个的部分未计入上方预览明细，应用后将由后台按所选策略自动继续同步。
          </AlertDescription>
        </Alert>
      )}
      {result.dry_run && result.is_lowering && pinCount > 0 && (
        <Alert variant='destructive'>
          <AlertTitle>
            存在 {pinCount} 个欠款超过新默认额度的跟随账户
          </AlertTitle>
          <AlertDescription className='space-y-2'>
            <p>请选择下调时的处理方式：</p>
            <div className='flex flex-wrap gap-2'>
              {debtPolicyOptions.map((opt) => (
                <Button
                  key={opt.value}
                  type='button'
                  size='sm'
                  variant={debtPolicy === opt.value ? 'default' : 'outline'}
                  onClick={() =>
                    onDebtPolicyChange(opt.value as CreditDefaultDebtPolicy)
                  }
                >
                  {opt.label}
                </Button>
              ))}
            </div>
          </AlertDescription>
        </Alert>
      )}
      <DataGrid
        rows={result.items}
        columns={columns}
        getRowId={(item) => item.billing_account_id}
        emptyText='当前币种暂无受影响的跟随账户'
      />
      {result.dry_run && (
        <Button onClick={onConfirm}>确认并应用平台默认策略</Button>
      )}
    </div>
  )
}

export function DefaultCreditPoliciesCard() {
  const query = useQuery({
    queryKey: ['credit-defaults'],
    queryFn: financeApi.getDefaultCreditPolicies,
  })
  const [selectedCurrency, setSelectedCurrency] = useState('USD')
  const [preview, setPreview] = useState<{
    request: DefaultApplyRequest
    result: DefaultCreditPolicyResult
  } | null>(null)
  const [applied, setApplied] = useState<DefaultCreditPolicyResult | null>(null)
  const [confirming, setConfirming] = useState(false)
  const clearPreview = useCallback(() => setPreview(null), [])

  const activePolicy = useMemo<PlatformCreditDefault | undefined>(() => {
    const rows = (query.data?.items ?? []).filter((item) =>
      isFiatCurrency(item.currency)
    )
    return rows.find((item) => item.currency === selectedCurrency) ?? rows[0]
  }, [query.data?.items, selectedCurrency])
  const effectiveCurrency = activePolicy?.currency ?? selectedCurrency

  const summaryColumns: ColumnDef<PlatformCreditDefault>[] = useMemo(
    () => [
      { accessorKey: 'currency', header: '币种' },
      {
        id: 'limit',
        header: '默认信用额度',
        cell: ({ row }) => (
          <Amount
            atoms={row.original.default_credit_limit_atoms}
            currency={row.original.currency}
          />
        ),
      },
      {
        id: 'policy',
        header: '默认扣款顺序',
        cell: ({ row }) =>
          optionLabel(walletPolicyOptions, row.original.default_wallet_policy),
      },
      {
        id: 'counts',
        header: '账户分布',
        cell: ({ row }) => (
          <div className='flex flex-wrap gap-1'>
            <Badge variant='outline'>
              跟随默认 {row.original.inherit_account_count}
            </Badge>
            <Badge variant='secondary'>
              个人配置 {row.original.custom_account_count}
            </Badge>
            {row.original.enterprise_account_count > 0 && (
              <Badge variant='outline'>
                企业 {row.original.enterprise_account_count}
              </Badge>
            )}
            {row.original.pending_sync_count > 0 && (
              <Badge variant='outline'>
                待同步 {row.original.pending_sync_count}
              </Badge>
            )}
            {row.original.conflict_count > 0 && (
              <Badge variant='destructive'>
                冲突 {row.original.conflict_count}
              </Badge>
            )}
          </div>
        ),
      },
      {
        id: 'updated_at',
        header: '最近更新',
        cell: ({ row }) => formatDateTime(row.original.updated_at),
      },
      {
        id: 'actions',
        header: '操作',
        cell: ({ row }) =>
          isFiatCurrency(row.original.currency) ? (
            <Button
              type='button'
              size='sm'
              variant={
                row.original.currency === effectiveCurrency
                  ? 'default'
                  : 'outline'
              }
              onClick={() => {
                setSelectedCurrency(row.original.currency)
                setPreview(null)
                setApplied(null)
              }}
            >
              {row.original.currency === effectiveCurrency
                ? '正在编辑'
                : '编辑'}
            </Button>
          ) : (
            <span className='text-xs text-muted-foreground'>
              积分不支持授信
            </span>
          ),
      },
    ],
    [effectiveCurrency]
  )

  return (
    <SectionCard
      title='按币种配置平台默认信用策略'
      description='按币种分别配置默认信用额度与扣款顺序。信用额度仅在目标模型有可用余额且钱包无欠款时作为预扣缓冲生效（禁止 0 余额纯授信），普通账户建议平台默认保持 0；修改仅同步至同币种“跟随平台默认”的账户，不覆盖个人配置，也不向企业账户发放授信。'
    >
      <QueryContent query={query}>
        {(data) => {
          const fiatItems = data.items.filter((item) =>
            isFiatCurrency(item.currency)
          )
          const current =
            fiatItems.find((item) => item.currency === selectedCurrency) ??
            fiatItems[0]
          const currentCurrency = current?.currency ?? ''
          const currentLimitAtoms = current?.default_credit_limit_atoms ?? '0'
          const currentRevision = current?.revision ?? 0

          return (
            <div className='space-y-6'>
              <DataGrid
                rows={data.items}
                columns={summaryColumns}
                getRowId={(item) => item.currency}
                emptyText='尚未配置任何币种的平台默认策略'
              />
              <ApiForm
                key={`${currentCurrency}:${currentRevision}:${currentLimitAtoms}:${current?.default_wallet_policy ?? 'GIFT_FIRST'}`}
                schema={defaultFormSchema}
                defaultValues={{
                  currency: currentCurrency,
                  default_credit_limit_decimal:
                    atomsToDecimal(currentLimitAtoms),
                  default_wallet_policy:
                    current?.default_wallet_policy ?? 'GIFT_FIRST',
                  debt_policy: current?.debt_policy ?? 'APPLY_AND_FREEZE',
                  reason: '',
                }}
                submitText='预览影响范围'
                successText='预览已生成'
                onSubmit={async (values) => {
                  setApplied(null)
                  const targetCurrency = values.currency.trim().toUpperCase()
                  const matched = data.items.find(
                    (item) => item.currency === targetCurrency
                  )
                  const nextAtoms = decimalToAtoms(
                    values.default_credit_limit_decimal,
                    { allowZero: true }
                  ).toString()
                  const lowering =
                    matched !== undefined &&
                    compareAtoms(
                      nextAtoms,
                      matched.default_credit_limit_atoms
                    ) < 0
                  if (lowering && !values.reason) {
                    throw new Error('下调平台默认信用额度时请填写变更原因')
                  }
                  const body: Omit<DefaultCreditPolicyUpdateInput, 'dry_run'> =
                    {
                      default_credit_limit_decimal:
                        values.default_credit_limit_decimal,
                      default_wallet_policy: values.default_wallet_policy,
                      expected_revision: matched?.revision ?? 0,
                      debt_policy: values.debt_policy,
                      ...(values.reason ? { reason: values.reason } : {}),
                    }
                  const response = await financeApi.saveDefaultCreditPolicy(
                    targetCurrency,
                    { ...body, dry_run: true }
                  )
                  return {
                    pending: response.pending,
                    data: {
                      request: {
                        currency: targetCurrency,
                        body: {
                          ...body,
                          debt_policy: response.data.debt_policy,
                        },
                      },
                      result: response.data,
                    },
                  }
                }}
                onDone={({ data: previewData }) => setPreview(previewData)}
                onEdit={clearPreview}
              >
                {({ control, watch }) => {
                  const rawLimit = watch('default_credit_limit_decimal')
                  const targetCurrency = watch('currency')?.trim().toUpperCase()
                  const matched = data.items.find(
                    (item) => item.currency === targetCurrency
                  )
                  let isLowering = false
                  if (matched && rawLimit) {
                    try {
                      const nextAtoms = decimalToAtoms(rawLimit, {
                        allowZero: true,
                      }).toString()
                      isLowering =
                        compareAtoms(
                          nextAtoms,
                          matched.default_credit_limit_atoms
                        ) < 0
                    } catch {
                      isLowering = false
                    }
                  }
                  return (
                    <>
                      <CurrencyField
                        control={control}
                        name='currency'
                        label='币种代码'
                        existingCodes={fiatItems.map((item) => item.currency)}
                      />
                      <TextField
                        control={control}
                        name='default_credit_limit_decimal'
                        label='默认信用额度'
                        suffix={targetCurrency || undefined}
                      />
                      <SelectField
                        control={control}
                        name='default_wallet_policy'
                        label='默认扣款顺序'
                        options={walletPolicyOptions}
                      />
                      {isLowering && (
                        <SelectField
                          control={control}
                          name='debt_policy'
                          label='欠款超额处理策略'
                          options={debtPolicyOptions}
                        />
                      )}
                      <div className='full'>
                        <TextareaField
                          control={control}
                          name='reason'
                          label={
                            isLowering
                              ? '变更原因（下调必填）'
                              : '变更原因（选填）'
                          }
                        />
                      </div>
                    </>
                  )
                }}
              </ApiForm>
              {preview && (
                <DefaultPreviewPanel
                  result={preview.result}
                  debtPolicy={
                    preview.request.body.debt_policy ?? 'APPLY_AND_FREEZE'
                  }
                  onDebtPolicyChange={(nextDebtPolicy) => {
                    setPreview((currentPreview) =>
                      currentPreview
                        ? {
                            ...currentPreview,
                            request: {
                              ...currentPreview.request,
                              body: {
                                ...currentPreview.request.body,
                                debt_policy: nextDebtPolicy,
                              },
                            },
                          }
                        : null
                    )
                  }}
                  onConfirm={() => setConfirming(true)}
                />
              )}
              {applied && (
                <DefaultPreviewPanel
                  result={applied}
                  debtPolicy={applied.debt_policy}
                  onDebtPolicyChange={() => undefined}
                  onConfirm={() => undefined}
                />
              )}
              {confirming && preview && (
                <ConfirmAction
                  title={`确认更新 ${preview.request.currency} 平台默认信用策略`}
                  description={`将把 ${preview.request.currency} 的默认信用额度更新为 ${preview.request.body.default_credit_limit_decimal}，同步影响 ${preview.result.matched_inherit_count ?? 0} 个跟随默认账户，个人配置账户保持不变。`}
                  confirmText='确认应用'
                  destructive={preview.result.items.some((item) =>
                    previewFreezes(
                      item,
                      preview.request.body.debt_policy ?? 'APPLY_AND_FREEZE'
                    )
                  )}
                  successText='平台默认信用策略已更新'
                  refresh={['credit-defaults', 'wallet']}
                  onConfirm={async () => {
                    const pinIds =
                      preview.request.body.debt_policy ===
                      'PIN_INDEBTED_AS_CUSTOM'
                        ? preview.result.items
                            .filter(
                              (item) =>
                                item.pin_eligible &&
                                (item.action === 'UPDATE' ||
                                  item.action === 'PIN_CUSTOM')
                            )
                            .map((item) => item.billing_account_id)
                        : undefined
                    const response = await financeApi.saveDefaultCreditPolicy(
                      preview.request.currency,
                      {
                        ...preview.request.body,
                        ...(pinIds && pinIds.length > 0
                          ? { pin_billing_account_ids: pinIds }
                          : {}),
                        dry_run: false,
                      }
                    )
                    setApplied(response.data)
                    setPreview(null)
                    return response
                  }}
                  onClose={() => setConfirming(false)}
                />
              )}
            </div>
          )
        }}
      </QueryContent>
    </SectionCard>
  )
}
