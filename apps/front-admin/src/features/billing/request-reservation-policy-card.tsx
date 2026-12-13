import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { financeApi } from '@/api'
import { requestReservationPolicyInputSchema } from '@gateway/contracts/request-reservation-policy'
import {
  resolveRequestReservationPolicy,
  type PublishedRequestReservationPolicy,
  type RequestReservationPolicy,
  type ReservationMode,
} from '@gateway/kernel'
import { toast } from 'sonner'
import type { RequestReservationPolicyPreview } from '@/api/finance'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { ErrorAlert } from '@/components/display/error-alert'
import { MultiSelect } from '@/components/form/multi-select'
import { SearchSelect } from '@/components/form/search-select'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import {
  useBillingAccounts,
  useChannels,
  useModels,
  useUpstreamAccounts,
} from '@/features/shared/entity-options'
import { operationOptions } from '@/features/shared/options'

const requestReservationPolicyQueryKey = [
  'finance',
  'request-reservation-policy',
] as const

const modeOptions = [
  { value: 'REGULAR', label: '常规模式 · 允许缩短输出' },
  { value: 'STRICT', label: '严格模式 · 保持输出上限' },
]

const triggerOptions = [
  { value: 'CUSTOMER', label: '客户资金不足时' },
  { value: 'SUPPLIER', label: '上游资金不足时' },
  { value: 'BOTH', label: '客户或上游资金不足时' },
]

function ModeFields({
  value,
  onChange,
}: {
  value: ReservationMode
  onChange: (next: ReservationMode) => void
}) {
  return (
    <div className='grid gap-3 sm:grid-cols-3'>
      <label className='grid gap-1.5 text-sm font-medium'>
        预扣模式
        <SearchSelect
          aria-label='预扣模式'
          value={value.mode}
          options={modeOptions}
          onValueChange={(mode) => {
            if (mode !== value.mode)
              onChange(
                mode === 'STRICT'
                  ? { mode }
                  : { mode: 'REGULAR', trigger: 'CUSTOMER' }
              )
          }}
        />
      </label>
      {value.mode === 'REGULAR' && (
        <>
          <label className='grid gap-1.5 text-sm font-medium'>
            允许降额的条件
            <SearchSelect
              aria-label='允许降额的条件'
              value={value.trigger}
              options={triggerOptions}
              onValueChange={(trigger) => {
                if (
                  trigger === 'CUSTOMER' ||
                  trigger === 'SUPPLIER' ||
                  trigger === 'BOTH'
                )
                  onChange({ ...value, trigger })
              }}
            />
          </label>
          <label className='grid gap-1.5 text-sm font-medium'>
            降额后输出上限（Token，可选）
            <Input
              type='number'
              min={1}
              max={2147483647}
              step={1}
              value={value.max_clamped_output_tokens ?? ''}
              onChange={(e) => {
                const amount = e.target.value
                onChange({
                  ...value,
                  max_clamped_output_tokens:
                    amount === '' ? undefined : Number(amount),
                })
              }}
            />
          </label>
          <label className='flex items-center gap-2 text-sm sm:col-span-3'>
            <Checkbox
              checked={value.fit_omitted_output_to_context ?? false}
              onCheckedChange={(checked) =>
                onChange({
                  ...value,
                  fit_omitted_output_to_context: checked === true,
                })
              }
            />
            纯文本未指定上限时适配剩余窗口，显式超窗时提前拒绝
          </label>
        </>
      )}
    </div>
  )
}

type Rule = RequestReservationPolicy['rules'][number]

function selectedValues<T extends string>(filter: T | T[] | undefined): T[] {
  return typeof filter === 'string' ? [filter] : (filter ?? [])
}

function selectionFilter<T extends string>(values: T[]): T | T[] | undefined {
  return values.length > 1 ? values : values[0]
}

function RuleFields({
  rule,
  onChange,
  remove,
}: {
  rule: Rule
  onChange: (next: Rule) => void
  remove: () => void
}) {
  const accounts = useBillingAccounts()
  const upstream = useUpstreamAccounts()
  const models = useModels()
  const channels = useChannels()
  const fields = [
    {
      key: 'billing_account_id',
      label: '计费账户',
      options: accounts.rows
        .filter((row) => row.gatewayBillingAccountId)
        .map((row) => ({
          value: row.gatewayBillingAccountId,
          label: row.name + '（' + row.currency + '）',
        })),
      loading: accounts.loading,
    },
    {
      key: 'model',
      label: '模型',
      options: models.options,
      loading: models.loading,
    },
    {
      key: 'operation',
      label: 'API 操作',
      options: operationOptions,
      loading: false,
    },
    {
      key: 'upstream_account_id',
      label: '上游账户',
      options: upstream.options,
      loading: upstream.loading,
    },
    {
      key: 'channel_id',
      label: '渠道',
      options: channels.rows
        .filter(
          (row) =>
            !rule.scope.upstream_account_id ||
            row.accountId === rule.scope.upstream_account_id
        )
        .map((row) => ({ label: row.name, value: row.id })),
      loading: channels.loading,
    },
  ] as const
  return (
    <fieldset className='grid gap-4 rounded-md border p-4'>
      <div className='flex items-end gap-3'>
        <label className='grid max-w-sm flex-1 gap-1.5 text-sm font-medium'>
          规则名称
          <Input
            value={rule.name}
            maxLength={100}
            onChange={(e) => onChange({ ...rule, name: e.target.value })}
          />
        </label>
        <Button type='button' variant='ghost' onClick={remove}>
          移除规则
        </Button>
      </div>
      <div className='grid items-start gap-3 sm:grid-cols-3 xl:grid-cols-5'>
        {fields.map((field) => {
          const { key, label } = field
          if (key === 'operation' || key === 'channel_id') {
            return (
              <div
                key={key}
                className='grid min-w-0 content-start gap-1.5 text-sm font-medium'
              >
                <span>{label}</span>
                <MultiSelect
                  aria-label={label}
                  value={selectedValues(rule.scope[key])}
                  options={field.options}
                  disabled={field.loading}
                  emptyLabel={field.loading ? '加载中…' : '全部'}
                  onChange={(selection) => {
                    const scope = { ...rule.scope }
                    if (key === 'operation')
                      scope.operation = selectionFilter(
                        operationOptions
                          .map(({ value }) => value)
                          .filter((value) => selection.includes(value))
                      )
                    else scope.channel_id = selectionFilter(selection)
                    onChange({ ...rule, scope })
                  }}
                />
              </div>
            )
          }
          return (
            <label
              key={key}
              className='grid min-w-0 gap-1.5 text-sm font-medium'
            >
              {label}
              <SearchSelect
                aria-label={label}
                value={rule.scope[key] ?? ''}
                options={field.options}
                loading={field.loading}
                emptyLabel='全部'
                onValueChange={(next) => {
                  const scope = { ...rule.scope, [key]: next || undefined }
                  if (
                    key === 'upstream_account_id' &&
                    next &&
                    next !== rule.scope.upstream_account_id
                  )
                    scope.channel_id = selectionFilter(
                      selectedValues(scope.channel_id).filter((id) => {
                        const channel = channels.rows.find(
                          (row) => row.id === id
                        )
                        return !channel || channel.accountId === next
                      })
                    )
                  onChange({ ...rule, scope })
                }}
              />
            </label>
          )
        })}
      </div>
      <ModeFields
        value={rule.policy}
        onChange={(policy) => onChange({ ...rule, policy })}
      />
    </fieldset>
  )
}

function ReservationPolicyEditor({
  initial,
}: {
  initial: PublishedRequestReservationPolicy
}) {
  const cache = useQueryClient()
  const [draft, setDraft] = useState<RequestReservationPolicy>(initial)
  const [reason, setReason] = useState('')
  const [validation, setValidation] = useState('')
  const [preview, setPreview] =
    useState<RequestReservationPolicyPreview | null>(null)
  const mutation = useMutation({
    mutationFn: financeApi.saveRequestReservationPolicy,
    onSuccess: ({ data: response }, input) => {
      if (input.dry_run) setPreview(response)
      else {
        cache.setQueryData(requestReservationPolicyQueryKey, response.policy)
        toast.success('请求预扣策略已保存')
      }
    },
  })
  function edit(next: RequestReservationPolicy) {
    setDraft(next)
    setPreview(null)
    setValidation('')
  }
  function submit(dry_run: boolean) {
    const parsed = requestReservationPolicyInputSchema.safeParse({
      default_policy: draft.default_policy,
      rules: draft.rules,
      reason,
      expected_revision: initial.revision,
      dry_run,
    })
    if (!parsed.success) {
      const error = parsed.error.issues[0]
      setValidation(
        error?.path[0] === 'reason'
          ? '请填写变更原因。'
          : '请检查规则名称、适用范围及输出上限。'
      )
      return
    }
    setValidation('')
    mutation.mutate({ ...parsed.data, dry_run })
  }
  return (
    <fieldset disabled={mutation.isPending} className='space-y-4'>
      <div className='space-y-2'>
        <h3 className='text-sm font-semibold'>全平台默认</h3>
        <ModeFields
          value={draft.default_policy}
          onChange={(default_policy) => edit({ ...draft, default_policy })}
        />
      </div>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div>
          <h3 className='text-sm font-semibold'>指定范围</h3>
          <p className='text-sm text-muted-foreground'>
            同一规则的条件需同时满足。规则重叠时采用更严格的限制。
          </p>
        </div>
        <Button
          type='button'
          variant='outline'
          disabled={draft.rules.length >= 100}
          onClick={() =>
            edit({
              ...draft,
              rules: [
                ...draft.rules,
                {
                  id: crypto.randomUUID(),
                  name: '',
                  scope: {},
                  policy: { mode: 'STRICT' },
                },
              ],
            })
          }
        >
          添加规则
        </Button>
      </div>
      {draft.rules.map((rule) => (
        <RuleFields
          key={rule.id}
          rule={rule}
          onChange={(next) =>
            edit({
              ...draft,
              rules: draft.rules.map((row) =>
                row.id === rule.id ? next : row
              ),
            })
          }
          remove={() =>
            edit({
              ...draft,
              rules: draft.rules.filter((row) => row.id !== rule.id),
            })
          }
        />
      ))}
      <label className='grid max-w-xl gap-1.5 text-sm font-medium'>
        变更原因
        <Input
          value={reason}
          maxLength={500}
          onChange={(e) => {
            setReason(e.target.value)
            setPreview(null)
          }}
        />
      </label>
      {validation && (
        <p role='alert' className='text-sm text-destructive'>
          {validation}
        </p>
      )}
      {mutation.isError && (
        <ErrorAlert
          error={mutation.error}
          write={!mutation.variables?.dry_run}
        />
      )}
      {preview && (
        <div
          className='space-y-1 rounded-md border p-3 text-sm'
          role='status'
          aria-label='影响预览'
        >
          <p>
            平台默认覆盖 {preview.billing_account_count}{' '}
            个已同步计费账户。以下为各规则的匹配范围。
          </p>
          {preview.scopes.map((scope) => (
            <p key={scope.id}>
              {preview.policy.rules.find((row) => row.id === scope.id)?.name} ·{' '}
              {scope.billing_account_count} 个账户 · {scope.route_count} 条路由
              · {scope.channel_count} 个渠道
            </p>
          ))}
        </div>
      )}
      <div className='flex flex-wrap gap-2'>
        <Button type='button' variant='outline' onClick={() => submit(true)}>
          预览影响
        </Button>
        <Button type='button' disabled={!preview} onClick={() => submit(false)}>
          保存请求预扣策略
        </Button>
      </div>
    </fieldset>
  )
}

export function RequestReservationPolicyCard() {
  const query = useQuery({
    queryKey: requestReservationPolicyQueryKey,
    queryFn: financeApi.getRequestReservationPolicy,
  })
  return (
    <SectionCard
      title='请求预扣策略'
      description='资金不足时，选择保持请求的输出上限，或按客户与上游都能承担的额度缩短输出。'
    >
      <QueryContent query={query}>
        {(policy) => (
          <ReservationPolicyEditor key={policy.revision} initial={policy} />
        )}
      </QueryContent>
    </SectionCard>
  )
}

export function RequestReservationAccountSummary({
  accountId,
}: {
  accountId: string
}) {
  const query = useQuery({
    queryKey: requestReservationPolicyQueryKey,
    queryFn: financeApi.getRequestReservationPolicy,
  })
  return (
    <SectionCard title='请求预扣策略'>
      <QueryContent query={query}>
        {(policy) => {
          const accountOnly = policy.rules.filter(
            (rule) =>
              rule.scope.billing_account_id === accountId &&
              Object.values(rule.scope).filter(Boolean).length === 1
          )
          const baseline = resolveRequestReservationPolicy(
            { ...policy, rules: accountOnly },
            {
              billing_account_id: accountId,
              model: '',
              operation: 'chat',
              upstream_account_id: '',
              channel_id: '',
            }
          )
          const sources = baseline.rule_ids
            .map((id) => accountOnly.find((rule) => rule.id === id)?.name)
            .join('、')
          const conditional = policy.rules.some(
            (rule) =>
              (!rule.scope.billing_account_id ||
                rule.scope.billing_account_id === accountId) &&
              Object.keys(rule.scope).some(
                (key) => key !== 'billing_account_id'
              )
          )
          return (
            <div className='space-y-1 text-sm'>
              <p>
                {baseline.mode.mode === 'STRICT' ? '严格模式' : '常规模式'} ·{' '}
                {sources || '平台默认'}
              </p>
              {conditional && (
                <p className='text-muted-foreground'>
                  部分模型、操作或渠道有额外规则，实际命中结果见请求详情。
                </p>
              )}
            </div>
          )
        }}
      </QueryContent>
    </SectionCard>
  )
}
