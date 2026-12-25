import { useMemo } from 'react'
import { z } from 'zod'
import { alertsApi } from '@/api'
import {
  FormDialog,
  NumberField,
  SelectField,
  SwitchField,
  TextField,
} from '@gateway/console-ui/form'
import {
  atomsToDecimal,
  currencyDecimalsFor,
  currencyUnitLabel,
  decimalToAtoms,
  isValidCurrencyAmount,
  resolveCurrencyMetadata,
  type CurrencyCatalog,
} from '@gateway/console-ui/lib/money'
import { type SettlementCurrency } from '@gateway/kernel'
import { type AlertRule, type AlertRuleKind } from '@/api/alerts'

const kindOptions: { value: AlertRuleKind; label: string }[] = [
  { value: 'LOW_BALANCE', label: '低余额告警（LOW_BALANCE）' },
  { value: 'DAILY_SPEND', label: '日消费告警（DAILY_SPEND）' },
  { value: 'ERROR_RATE', label: '错误率告警（ERROR_RATE）' },
]

function buildAlertRuleSchema(
  currency: SettlementCurrency,
  currencies?: CurrencyCatalog
) {
  const decimals = currencyDecimalsFor(currency, currencies)
  return z
    .object({
      kind: z.enum(['LOW_BALANCE', 'DAILY_SPEND', 'ERROR_RATE']),
      threshold_input: z.string().trim().min(1, '请填写触发阈值'),
      webhook_url: z.string().trim().max(2048, 'Webhook URL 过长'),
      notify_email: z.string().trim().max(254, '邮箱地址过长'),
      cooldown_seconds: z
        .number({ error: '请填写冷却时间' })
        .int('冷却时间必须为整数')
        .min(60, '冷却时间至少 60 秒')
        .max(604_800, '冷却时间不能超过 604800 秒（7 天）'),
      enabled: z.boolean(),
    })
    .superRefine((values, ctx) => {
      if (!values.webhook_url && !values.notify_email) {
        ctx.addIssue({
          code: 'custom',
          path: ['webhook_url'],
          message: 'Webhook URL 与通知邮箱至少填写一项',
        })
      }
      if (values.webhook_url) {
        try {
          const parsed = new URL(values.webhook_url)
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            ctx.addIssue({
              code: 'custom',
              path: ['webhook_url'],
              message: 'Webhook URL 须使用 http 或 https 协议',
            })
          }
        } catch {
          ctx.addIssue({
            code: 'custom',
            path: ['webhook_url'],
            message: '请填写有效的 Webhook URL',
          })
        }
      }
      if (values.notify_email) {
        const emailResult = z.email().safeParse(values.notify_email)
        if (!emailResult.success) {
          ctx.addIssue({
            code: 'custom',
            path: ['notify_email'],
            message: '请填写有效的通知邮箱',
          })
        }
      }
      if (values.kind === 'ERROR_RATE') {
        if (
          !/^(0|[1-9][0-9]*)$/.test(values.threshold_input) ||
          Number(values.threshold_input) > 10_000
        ) {
          ctx.addIssue({
            code: 'custom',
            path: ['threshold_input'],
            message: '错误率阈值须为 0–10000 的整数 bps（100 bps = 1%）',
          })
        }
      } else if (
        !isValidCurrencyAmount(
          values.threshold_input,
          currency,
          { allowZero: true },
          currencies
        )
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['threshold_input'],
          message: `阈值须为非负金额（最多 ${decimals} 位小数）`,
        })
      }
    })
}

export function AlertRuleDialog({
  orgId,
  currency,
  currencies,
  isPersonal = false,
  existing,
  onClose,
}: {
  orgId: string
  currency: SettlementCurrency
  currencies?: CurrencyCatalog
  isPersonal?: boolean
  existing?: AlertRule
  onClose: () => void
}) {
  const schema = useMemo(
    () => buildAlertRuleSchema(currency, currencies),
    [currency, currencies]
  )
  const currencyMeta = resolveCurrencyMetadata(currency, currencies)
  const initialThreshold = existing
    ? existing.kind === 'ERROR_RATE'
      ? existing.threshold_atoms
      : atomsToDecimal(existing.threshold_atoms, currency, currencies)
    : ''

  return (
    <FormDialog
      title={existing ? '编辑告警规则' : '新建告警规则'}
      description={
        existing
          ? '更新告警阈值、Webhook 地址、通知邮箱、冷却时间或启停状态。'
          : isPersonal
            ? '当账户余额过低、单日消费超限或请求错误率异常时自动发送通知。'
            : '当组织余额过低、单日消费超限或请求错误率异常时自动发送通知。'
      }
      wide
      schema={schema}
      defaultValues={{
        kind: existing?.kind ?? 'LOW_BALANCE',
        threshold_input: initialThreshold,
        webhook_url: existing?.webhook_url ?? '',
        notify_email: existing?.notify_email ?? '',
        cooldown_seconds: existing?.cooldown_seconds ?? 3600,
        enabled: existing?.enabled ?? true,
      }}
      submitText={existing ? '保存修改' : '创建规则'}
      successText={existing ? '告警规则已更新' : '告警规则已创建'}
      refresh={['client-alert-rules']}
      onSubmit={(values) => {
        const thresholdAtoms =
          values.kind === 'ERROR_RATE'
            ? values.threshold_input
            : decimalToAtoms(
                values.threshold_input,
                currency,
                { allowZero: true },
                currencies
              )
        const webhookUrl = values.webhook_url || null
        const notifyEmail = values.notify_email || null
        if (existing) {
          return alertsApi.updateRule(orgId, existing.id, {
            threshold_atoms: thresholdAtoms,
            webhook_url: webhookUrl,
            notify_email: notifyEmail,
            cooldown_seconds: values.cooldown_seconds,
            enabled: values.enabled,
          })
        }
        return alertsApi.createRule(orgId, {
          kind: values.kind,
          threshold_atoms: thresholdAtoms,
          webhook_url: webhookUrl,
          notify_email: notifyEmail,
          cooldown_seconds: values.cooldown_seconds,
          enabled: values.enabled,
        })
      }}
      onClose={onClose}
    >
      {({ control, watch }) => {
        const selectedKind = watch('kind')
        const thresholdRaw = watch('threshold_input')
        const bpsPreview =
          selectedKind === 'ERROR_RATE' &&
          /^(0|[1-9][0-9]*)$/.test(thresholdRaw.trim()) &&
          Number(thresholdRaw.trim()) <= 10_000
            ? `约 ${(Number(thresholdRaw.trim()) / 100).toFixed(2)}%`
            : undefined

        return (
          <>
            <SelectField
              control={control}
              name='kind'
              label='告警类型'
              disabled={Boolean(existing)}
              options={kindOptions}
            />
            <TextField
              control={control}
              name='threshold_input'
              label={
                selectedKind === 'ERROR_RATE'
                  ? '错误率阈值（bps，100 bps = 1%）'
                  : `金额阈值（${currencyUnitLabel(currency, currencies)}）`
              }
              placeholder={
                selectedKind === 'ERROR_RATE'
                  ? '500'
                  : currencyMeta.kind === 'VIRTUAL'
                    ? '1000'
                    : '20.00'
              }
              description={
                selectedKind === 'ERROR_RATE'
                  ? (bpsPreview ??
                    '有效范围 0–10000 bps，例如 500 表示 5.00%。')
                  : selectedKind === 'LOW_BALANCE'
                    ? '当可用余额低于该金额时触发。'
                    : '当当日累计消费超过该金额时触发。'
              }
            />
            <div className='full'>
              <TextField
                control={control}
                name='webhook_url'
                label='Webhook URL（选填）'
                placeholder='https://hooks.example.com/alerts'
                description='生产环境要求公开 HTTPS 地址，内网、环回及云元数据地址将被 SSRF 策略拦截。'
              />
            </div>
            <TextField
              control={control}
              name='notify_email'
              label='通知邮箱（选填）'
              type='email'
              placeholder='ops@example.com'
            />
            <NumberField
              control={control}
              name='cooldown_seconds'
              label='冷却时间（秒）'
              description='同一规则两次触发的最小间隔（60–604800 秒）。'
            />
            <div className='full'>
              <SwitchField
                control={control}
                name='enabled'
                label='启用该告警规则'
                description='关闭后不会触发告警评估与通知投递。'
              />
            </div>
          </>
        )
      }}
    </FormDialog>
  )
}
