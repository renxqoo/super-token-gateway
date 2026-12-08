import { useEffect, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import { type Control, type UseFormReturn, useWatch } from 'react-hook-form'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { parityApi, pointPurchasesApi } from '@/api'
import { AMOUNT_DECIMALS, SERVICE_POINTS } from '@gateway/kernel'
import { Plus } from 'lucide-react'
import type {
  PointAnchor,
  PointPackage,
  PointPackageInput,
} from '@/api/point-purchases'
import { formatDateTime } from '@/lib/datetime'
import {
  atomsToDecimal,
  decimalToAtoms,
  formatMinorPrice,
  formatMoneyInputPreview,
  minorToMajorDecimal,
  parseMajorToMinor,
} from '@/lib/money'
import { formatFxRate, fxRateSchema } from '@/lib/ratio'
import { amount, optionalDateTime, requiredText } from '@/lib/validation'
import { Button } from '@/components/ui/button'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import {
  FormDialog,
  SelectField,
  SwitchField,
  TextField,
} from '@/components/form'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid } from '@/components/resource-table'
import { CurrencyField } from '@/features/shared/currency-select'
import { RateVersionTable } from '@/features/shared/rate-version-table'
import { useRateClock } from '@/features/shared/rate-versions'
import { useIntentId } from '@/features/shared/use-intent-id'
import {
  type CurrencyMinorDigitsState,
  currencyCode,
  minorDigitsResolutionError,
  moneyInputSuffix,
  resolveMinorDigitsState,
  useCurrencyMinorDigitsMap,
} from './payment-fields'
import {
  defaultCnyAnchorPoints,
  effectiveRate,
  suggestedAnchorPoints,
} from './point-rules'

const anchorsKey = 'admin-point-anchors'
const packagesKey = 'admin-point-packages'

const anchorForm = z.object({
  base_currency: currencyCode('付款币种'),
  rate: fxRateSchema,
  effective_from: optionalDateTime,
})

const amountModeOptions = [
  { value: 'FIXED', label: '固定金额' },
  { value: 'CUSTOM', label: '客户自定义金额' },
]

const bonusPoints = amount('赠送积分', { allowZero: true })
const bonusValidDays = z
  .string()
  .trim()
  .regex(/^$|^[1-9][0-9]{0,3}$/, '请填写 1 至 3650 的整数天数')
  .refine((value) => !value || Number(value) <= 3650, '有效期不能超过 3650 天')

function buildPackageForm(
  digitsState: CurrencyMinorDigitsState,
  fallback?: { currency: string; digits: number | null }
) {
  return z
    .object({
      name: requiredText('商品名称', 120),
      payment_currency: currencyCode('付款币种'),
      amount_mode: z.enum(['FIXED', 'CUSTOM']),
      payment_amount: z.string().trim(),
      min_payment_amount: z.string().trim(),
      max_payment_amount: z.string().trim(),
      bonus_points: z.string().trim(),
      bonus_valid_days: z.string().trim(),
      enabled: z.boolean(),
    })
    .superRefine((value, ctx) => {
      const resolution = resolveMinorDigitsState(
        value.payment_currency,
        digitsState,
        fallback
      )
      const resolutionError = minorDigitsResolutionError(resolution)
      if (resolutionError) {
        ctx.addIssue({
          code: 'custom',
          path: [
            value.amount_mode === 'CUSTOM'
              ? 'min_payment_amount'
              : 'payment_amount',
          ],
          message: resolutionError,
        })
        return
      }
      const digits = resolution.status === 'ready' ? resolution.digits : null
      const valid = (
        path: keyof typeof value,
        schema: z.ZodType<string, string>
      ) => {
        const result = schema.safeParse(value[path])
        if (!result.success)
          ctx.addIssue({
            code: 'custom',
            path: [path],
            message: result.error.issues[0]?.message ?? '格式不正确',
          })
        return result.success
      }
      if (value.amount_mode === 'CUSTOM') {
        const min = parseMajorToMinor(value.min_payment_amount, digits)
        const max = parseMajorToMinor(value.max_payment_amount, digits)
        if (!min.ok) {
          ctx.addIssue({
            code: 'custom',
            path: ['min_payment_amount'],
            message: min.message,
          })
        }
        if (!max.ok) {
          ctx.addIssue({
            code: 'custom',
            path: ['max_payment_amount'],
            message: max.message,
          })
        }
        if (min.ok && max.ok && BigInt(min.minor) > BigInt(max.minor))
          ctx.addIssue({
            code: 'custom',
            path: ['max_payment_amount'],
            message: '最高金额不能低于最低金额',
          })
        return
      }
      const fixed = parseMajorToMinor(value.payment_amount, digits)
      if (!fixed.ok) {
        ctx.addIssue({
          code: 'custom',
          path: ['payment_amount'],
          message: fixed.message,
        })
      }
      const bonus = valid('bonus_points', bonusPoints)
      const days = valid('bonus_valid_days', bonusValidDays)
      if (
        bonus &&
        days &&
        value.bonus_valid_days &&
        decimalToAtoms(value.bonus_points, { allowZero: true }) === '0'
      )
        ctx.addIssue({
          code: 'custom',
          path: ['bonus_valid_days'],
          message: '赠送积分为 0 时不能设置有效期',
        })
    })
}

type PackageFormSchema = ReturnType<typeof buildPackageForm>
type PackageFormInput = z.input<PackageFormSchema>
type PackageFormOutput = z.output<PackageFormSchema>

const anchorColumns: ColumnDef<PointAnchor>[] = [
  {
    id: 'rate',
    header: '锚定价',
    cell: ({ row }) =>
      `1 ${row.original.base_currency} = ${formatFxRate(
        row.original.rate_numerator,
        row.original.rate_denominator
      )} 积分`,
  },
  {
    accessorKey: 'effective_from',
    header: '生效时间',
    cell: ({ row }) => formatDateTime(row.original.effective_from),
  },
  {
    accessorKey: 'id',
    header: '版本 ID',
    cell: ({ row }) => <CopyableText value={row.original.id} />,
  },
]

type AnchorFormInput = {
  base_currency: string
  rate: string
  effective_from: string
}
type AnchorFormOutput = z.output<typeof anchorForm>

function useAnchorSuggestion(anchors: readonly PointAnchor[], base: string) {
  const needsRate = Boolean(base) && base !== 'CNY'
  const rates = useQuery({
    queryKey: ['fx-rates', { base_currency: base, quote_currency: 'CNY' }],
    queryFn: () =>
      parityApi.listFxRates({ base_currency: base, quote_currency: 'CNY' }),
    enabled: needsRate,
  })
  const fx = (rates.data?.items ?? [])
    .filter((item) => !item.cancelled_at)
    .map((item) => ({
      numerator: String(item.rate_numerator),
      denominator: String(item.rate_denominator),
      effective_from: String(item.effective_from),
      effective_to:
        typeof item.effective_to === 'string' ? item.effective_to : null,
    }))
  const now = useRateClock([...anchors, ...fx])
  if (base === 'CNY')
    return {
      value: defaultCnyAnchorPoints,
      basis: `平台默认 1 CNY = ${defaultCnyAnchorPoints} 积分`,
    }
  const cny = effectiveRate(
    anchors.filter(({ base_currency }) => base_currency === 'CNY'),
    now
  )
  const cnyAnchor = cny
    ? { numerator: cny.rate_numerator, denominator: cny.rate_denominator }
    : { numerator: defaultCnyAnchorPoints, denominator: '1' }
  const rate = needsRate ? effectiveRate(fx, now) : undefined
  return rate
    ? {
        value: suggestedAnchorPoints(rate, cnyAnchor),
        basis: `${base} → CNY 汇率 ${formatFxRate(rate.numerator, rate.denominator)} × CNY 锚定价 ${formatFxRate(cnyAnchor.numerator, cnyAnchor.denominator)}，四舍五入到整数`,
      }
    : null
}

function AnchorRateField({
  form,
  anchors,
}: {
  form: UseFormReturn<AnchorFormInput, unknown, AnchorFormOutput>
  anchors: readonly PointAnchor[]
}) {
  const base = useWatch({ control: form.control, name: 'base_currency' })
  const suggestion = useAnchorSuggestion(anchors, base)
  const suggested = suggestion?.value
  const appliedBase = useRef(base)
  useEffect(() => {
    if (appliedBase.current !== base) {
      appliedBase.current = base
      form.setValue('rate', suggested ?? '', { shouldValidate: false })
    } else if (suggested && !form.getValues('rate')) {
      form.setValue('rate', suggested, { shouldValidate: false })
    }
  }, [base, suggested, form])
  return (
    <TextField
      control={form.control}
      name='rate'
      label='每单位可兑换积分'
      inputMode='decimal'
      placeholder='例如 100'
      description={
        suggestion
          ? `填写 1 ${base} 对应的积分数量。建议值 ${suggestion.value}：${suggestion.basis}。`
          : `填写 1 ${base || '付款币种'} 对应的积分数量。尚无生效的 ${base || '付款币种'} → CNY 汇率，无法给出建议值。`
      }
    />
  )
}

function AnchorDialog({
  anchors,
  onClose,
}: {
  anchors: readonly PointAnchor[]
  onClose: () => void
}) {
  const intent = useIntentId()
  return (
    <FormDialog
      title='新增积分锚定价'
      description='锚定价决定新订单的付费积分数量，以及未配置积分价卡的模型如何折算积分价。已下单的订单保留下单时的锚定价。'
      schema={anchorForm}
      defaultValues={{
        base_currency: 'CNY',
        rate: defaultCnyAnchorPoints,
        effective_from: '',
      }}
      submitText='保存锚定价'
      successText='锚定价已保存'
      refresh={[anchorsKey, packagesKey]}
      onSubmit={(values) =>
        pointPurchasesApi.createAnchor({
          id: intent.idFor(values),
          base_currency: values.base_currency,
          points_numerator: values.rate.numerator,
          points_denominator: values.rate.denominator,
          ...(values.effective_from
            ? { effective_from: values.effective_from }
            : {}),
        })
      }
      onClose={onClose}
    >
      {(form) => (
        <>
          <CurrencyField
            control={form.control}
            name='base_currency'
            label='付款币种'
          />
          <AnchorRateField form={form} anchors={anchors} />
          <TextField
            control={form.control}
            name='effective_from'
            label='生效时间（留空立即生效）'
            type='datetime-local'
          />
        </>
      )}
    </FormDialog>
  )
}

export function PointAnchorsSection() {
  const [creating, setCreating] = useState(false)
  const query = useQuery({
    queryKey: [anchorsKey],
    queryFn: pointPurchasesApi.anchors,
  })
  return (
    <SectionCard
      title='积分锚定价'
      description='按付款币种维护积分兑换比例，只能新增从当前或未来时间生效的版本。'
      actions={
        <Button size='sm' onClick={() => setCreating(true)}>
          <Plus /> 新增锚定价
        </Button>
      }
    >
      <QueryContent query={query}>
        {(data) => (
          <RateVersionTable
            rows={data.items}
            columns={anchorColumns}
            cancel={pointPurchasesApi.cancelAnchor}
            refresh={[anchorsKey, packagesKey]}
            emptyText='尚未配置锚定价，积分商品无法售卖。'
          />
        )}
      </QueryContent>
      {creating && (
        <AnchorDialog
          anchors={query.data?.items ?? []}
          onClose={() => setCreating(false)}
        />
      )}
    </SectionCard>
  )
}

function packageInput(
  values: PackageFormOutput,
  digits: number | null,
  id: (fields: object) => string
): PointPackageInput {
  const base = {
    name: values.name,
    payment_currency: values.payment_currency,
    enabled: values.enabled,
  }
  if (values.amount_mode === 'CUSTOM') {
    const min = parseMajorToMinor(values.min_payment_amount, digits)
    const max = parseMajorToMinor(values.max_payment_amount, digits)
    const fields = {
      ...base,
      amount_mode: 'CUSTOM' as const,
      min_payment_minor: min.ok ? min.minor : '0',
      max_payment_minor: max.ok ? max.minor : '0',
    }
    return { ...fields, id: id(fields) }
  }
  const fixed = parseMajorToMinor(values.payment_amount, digits)
  const fields = {
    ...base,
    amount_mode: 'FIXED' as const,
    payment_minor: fixed.ok ? fixed.minor : '0',
    bonus_points_atoms: decimalToAtoms(values.bonus_points, {
      allowZero: true,
    }),
    bonus_valid_days: values.bonus_valid_days
      ? Number(values.bonus_valid_days)
      : null,
  }
  return { ...fields, id: id(fields) }
}

function PackageQuote({
  control,
  digitsState,
  fallback,
}: {
  control: Control<PackageFormInput, unknown, PackageFormOutput>
  digitsState: CurrencyMinorDigitsState
  fallback?: { currency: string; digits: number | null }
}) {
  const [currency, mode, fixed, minimum, maximum, bonus] = useWatch({
    control,
    name: [
      'payment_currency',
      'amount_mode',
      'payment_amount',
      'min_payment_amount',
      'max_payment_amount',
      'bonus_points',
    ],
  })
  const anchors = useQuery({
    queryKey: [anchorsKey],
    queryFn: pointPurchasesApi.anchors,
  })
  const items = anchors.data?.items ?? []
  const rate = effectiveRate(
    items.filter((a) => a.base_currency === currency),
    useRateClock(items)
  )
  const resolution = resolveMinorDigitsState(currency, digitsState, fallback)
  const digits = resolution.status === 'ready' ? resolution.digits : null
  const quote = (major: string) => {
    if (!rate || resolution.status !== 'ready' || digits === null) return '—'
    const parsed = parseMajorToMinor(major, digits)
    if (!parsed.ok) return '—'
    return atomsToDecimal(
      (
        (BigInt(parsed.minor) *
          10n ** BigInt(AMOUNT_DECIMALS - digits) *
          BigInt(rate.rate_numerator)) /
        BigInt(rate.rate_denominator)
      ).toString()
    )
  }
  if (anchors.isError || digitsState.isError)
    return <p role='alert'>暂时无法读取商品报价</p>
  if (anchors.isPending || digitsState.isPending)
    return <p>正在读取兑换锚定价</p>
  return (
    <div className='rounded-md bg-muted p-3 text-sm' aria-live='polite'>
      {rate ? (
        <>
          <p>
            当前兑换价 · 1 {currency} ={' '}
            {formatFxRate(rate.rate_numerator, rate.rate_denominator)} 积分
          </p>
          <p>
            付费积分 ·{' '}
            {mode === 'CUSTOM'
              ? quote(minimum) + ' – ' + quote(maximum)
              : quote(fixed)}
          </p>
          <p>赠送积分 · {mode === 'CUSTOM' ? '0' : bonus || '0'}</p>
        </>
      ) : (
        <p>该币种尚无生效的兑换锚定价</p>
      )}
    </div>
  )
}

function PackageFields({
  control,
  digitsState,
  fallback,
}: {
  control: Control<PackageFormInput, unknown, PackageFormOutput>
  digitsState: CurrencyMinorDigitsState
  fallback?: { currency: string; digits: number | null }
}) {
  const [currency, mode, fixed, minimum, maximum] = useWatch({
    control,
    name: [
      'payment_currency',
      'amount_mode',
      'payment_amount',
      'min_payment_amount',
      'max_payment_amount',
    ],
  })
  const resolution = resolveMinorDigitsState(currency, digitsState, fallback)
  const digits = resolution.status === 'ready' ? resolution.digits : null
  const resolutionError = minorDigitsResolutionError(resolution)
  const suffix = moneyInputSuffix(currency, resolution)
  const inputMode =
    resolution.status === 'ready' && (digits === 0 || digits === null)
      ? 'numeric'
      : 'decimal'
  const preview = (val: string) =>
    resolutionError ??
    (resolution.status === 'ready'
      ? formatMoneyInputPreview(val, currency, digits)
      : undefined)
  return (
    <>
      <TextField control={control} name='name' label='商品名称' />
      <CurrencyField
        control={control}
        name='payment_currency'
        label='付款币种'
      />
      <SelectField
        control={control}
        name='amount_mode'
        label='金额类型'
        options={amountModeOptions}
      />
      {mode === 'CUSTOM' ? (
        <>
          <TextField
            control={control}
            name='min_payment_amount'
            label='单笔最低金额'
            inputMode={inputMode}
            suffix={suffix}
            description={preview(minimum)}
          />
          <TextField
            control={control}
            name='max_payment_amount'
            label='单笔最高金额'
            inputMode={inputMode}
            suffix={suffix}
            description={preview(maximum)}
          />
        </>
      ) : (
        <>
          <TextField
            control={control}
            name='payment_amount'
            label='实付金额'
            inputMode={inputMode}
            suffix={suffix}
            description={preview(fixed)}
          />
          <TextField
            control={control}
            name='bonus_points'
            label='赠送积分'
            inputMode='decimal'
          />
          <TextField
            control={control}
            name='bonus_valid_days'
            label='赠送积分有效天数'
            inputMode='numeric'
          />
        </>
      )}
      <PackageQuote
        control={control}
        digitsState={digitsState}
        fallback={fallback}
      />
      <SwitchField control={control} name='enabled' label='开放购买' />
    </>
  )
}

function PackageDialog({
  item,
  onClose,
}: {
  item: PointPackage | null
  onClose: () => void
}) {
  const intent = useIntentId()
  const digitsState = useCurrencyMinorDigitsMap()
  const fallbackCurrency = item?.payment_currency
  const fallbackDigits = item?.payment_minor_digits ?? null
  const fallback = useMemo(
    () =>
      fallbackCurrency
        ? { currency: fallbackCurrency, digits: fallbackDigits }
        : undefined,
    [fallbackCurrency, fallbackDigits]
  )
  const schema = useMemo(
    () => buildPackageForm(digitsState, fallback),
    [digitsState, fallback]
  )
  const itemDigits = item?.payment_minor_digits ?? null
  return (
    <FormDialog
      title={item ? '编辑积分商品' : '新建积分商品'}
      description='固定金额商品按售价折算付费积分，可附带赠送积分，赠送积分从付款时间起计算有效期，留空表示长期有效。自定义金额商品由客户在单笔区间内填写金额，按锚定价折算付费积分，不含赠送积分，每种币种只能开放一个。调整只影响之后的新订单。'
      schema={schema}
      defaultValues={{
        name: item?.name ?? '',
        payment_currency: item?.payment_currency ?? 'CNY',
        amount_mode: item?.amount_mode ?? 'FIXED',
        payment_amount: minorToMajorDecimal(item?.payment_minor, itemDigits),
        min_payment_amount: minorToMajorDecimal(
          item?.min_payment_minor,
          itemDigits
        ),
        max_payment_amount: minorToMajorDecimal(
          item?.max_payment_minor,
          itemDigits
        ),
        bonus_points: item ? atomsToDecimal(item.bonus_points_atoms) : '0',
        bonus_valid_days: item?.bonus_valid_days?.toString() ?? '',
        enabled: item?.enabled ?? true,
      }}
      refresh={[packagesKey]}
      successText='积分商品已保存'
      onSubmit={(values) => {
        const resolution = resolveMinorDigitsState(
          values.payment_currency,
          digitsState,
          fallback
        )
        if (resolution.status !== 'ready') {
          throw new Error(
            minorDigitsResolutionError(resolution) ?? '币种精度未就绪'
          )
        }
        return pointPurchasesApi.savePackage(
          packageInput(
            values,
            resolution.digits,
            (fields) => item?.id ?? intent.idFor(fields)
          )
        )
      }}
      onClose={onClose}
    >
      {({ control }) => (
        <PackageFields
          control={control}
          digitsState={digitsState}
          fallback={fallback}
        />
      )}
    </FormDialog>
  )
}

function packagePrice(item: PointPackage) {
  const price = (minor: string) =>
    formatMinorPrice(minor, item.payment_currency, item.payment_minor_digits)
  if (item.payment_minor !== null) return price(item.payment_minor)
  return `自定义 ${price(item.min_payment_minor ?? '0')} – ${price(item.max_payment_minor ?? '0')}`
}

export function PointPackagesSection() {
  const [editing, setEditing] = useState<PointPackage | null | undefined>(
    undefined
  )
  const query = useQuery({
    queryKey: [packagesKey],
    queryFn: pointPurchasesApi.packages,
  })
  const columns: ColumnDef<PointPackage>[] = [
    { accessorKey: 'name', header: '商品' },
    {
      id: 'price',
      header: '实付',
      cell: ({ row }) => packagePrice(row.original),
    },
    {
      id: 'points',
      header: '当前付费积分',
      cell: ({ row }) => {
        const { anchor, points_atoms, payment_currency } = row.original
        if (!anchor) return '缺少锚定价'
        return points_atoms ? (
          <Amount atoms={points_atoms} currency={SERVICE_POINTS} />
        ) : (
          `按 1 ${payment_currency} = ${formatFxRate(
            anchor.points_numerator,
            anchor.points_denominator
          )} 积分折算`
        )
      },
    },
    {
      id: 'bonus',
      header: '赠送积分',
      cell: ({ row }) =>
        row.original.bonus_points_atoms === '0' ? (
          '—'
        ) : (
          <span>
            <Amount
              atoms={row.original.bonus_points_atoms}
              currency={SERVICE_POINTS}
            />
            {row.original.bonus_valid_days
              ? ` · ${row.original.bonus_valid_days} 天`
              : ' · 长期'}
          </span>
        ),
    },
    {
      accessorKey: 'enabled',
      header: '状态',
      cell: ({ row }) => (row.original.enabled ? '开放购买' : '已停售'),
    },
    {
      id: 'actions',
      header: '',
      cell: ({ row }) => (
        <Button
          size='sm'
          variant='outline'
          onClick={() => setEditing(row.original)}
        >
          编辑
        </Button>
      ),
    },
  ]
  return (
    <SectionCard
      title='积分商品'
      actions={
        <Button size='sm' onClick={() => setEditing(null)}>
          <Plus /> 新建积分商品
        </Button>
      }
    >
      <QueryContent query={query}>
        {(data) => (
          <DataGrid
            rows={data.items}
            columns={columns}
            getRowId={(row) => row.id}
            emptyText='暂无积分商品'
          />
        )}
      </QueryContent>
      {editing !== undefined && (
        <PackageDialog item={editing} onClose={() => setEditing(undefined)} />
      )}
    </SectionCard>
  )
}
