import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { observabilityApi } from '@/api'
import {
  isoToLocalInput,
  localInputToIso,
} from '@gateway/console-ui/lib/datetime'
import {
  atomsToDecimal,
  decimalToAtoms,
  isValidCurrencyAmount,
} from '@gateway/console-ui/lib/money'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@gateway/console-ui/ui/dialog'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import { Textarea } from '@gateway/console-ui/ui/textarea'
import { X } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminApiKey, type ApiKeySpendWindow } from '@/api/observability'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'
import { KeyLimitsAndScheduleFields } from './key-limits-schedule-fields'
import { KeyModelLimitsSection } from './key-model-limits-section'

export function EditApiKeyDialog({
  apiKey,
  orgCurrency,
  onClose,
}: {
  apiKey: AdminApiKey
  orgCurrency: string
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const isRevoked = Boolean(apiKey.revoked_at)
  const [name, setName] = useState(apiKey.name)
  const [enabled, setEnabled] = useState(isRevoked ? false : apiKey.enabled)
  const [tagsText, setTagsText] = useState(apiKey.tags.join(', '))
  const [allowedModelsText, setAllowedModelsText] = useState(
    (apiKey.allowed_models ?? []).join(', ')
  )
  const [allowedCidrsText, setAllowedCidrsText] = useState(
    (apiKey.allowed_ip_cidrs ?? []).join('\n')
  )
  const [rpmLimit, setRpmLimit] = useState(
    apiKey.rpm_limit !== null ? String(apiKey.rpm_limit) : ''
  )
  const [tpmLimit, setTpmLimit] = useState(
    apiKey.tpm_limit !== null ? String(apiKey.tpm_limit) : ''
  )
  const [maxConcurrency, setMaxConcurrency] = useState(
    apiKey.max_concurrency !== null ? String(apiKey.max_concurrency) : ''
  )
  const [spendLimit, setSpendLimit] = useState(
    apiKey.spend_limit_atoms
      ? atomsToDecimal(apiKey.spend_limit_atoms, orgCurrency, { registry })
      : ''
  )
  const [spendWindow, setSpendWindow] = useState<ApiKeySpendWindow>(
    apiKey.spend_limit_window ?? 'DAILY'
  )
  const [expiresAt, setExpiresAt] = useState(
    isoToLocalInput(apiKey.expires_at ?? undefined)
  )
  const [error, setError] = useState<string | null>(null)

  const parsedModelChips = allowedModelsText
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)

  function removeModelChip(target: string) {
    setAllowedModelsText(
      parsedModelChips.filter((item) => item !== target).join(', ')
    )
  }

  const mutation = useMutation({
    mutationFn: () => {
      if (!name.trim()) throw new Error('请填写 API Key 名称')
      const parseOptionalPositiveInt = (
        raw: string,
        label: string,
        max: number
      ): number | null => {
        if (!raw.trim()) return null
        const n = Number(raw.trim())
        if (!Number.isInteger(n) || n < 1 || n > max) {
          throw new Error(`${label} 须为 1–${max} 整数`)
        }
        return n
      }
      const rpm = parseOptionalPositiveInt(rpmLimit, 'RPM 限流', 1_000_000)
      const tpm = parseOptionalPositiveInt(
        tpmLimit,
        'TPM 限流',
        9_007_199_254_740_991
      )
      const conc = parseOptionalPositiveInt(maxConcurrency, '最大并发', 100_000)

      let spendAtoms: string | null = null
      let nextSpendWindow: ApiKeySpendWindow | null = null
      if (spendLimit.trim()) {
        if (
          !isValidCurrencyAmount(spendLimit, orgCurrency, {
            allowZero: true,
            registry,
          })
        ) {
          throw new Error(`消费上限格式无效（${orgCurrency}）`)
        }
        spendAtoms = decimalToAtoms(spendLimit, orgCurrency, {
          allowZero: true,
          registry,
        })
        nextSpendWindow = spendWindow
      }

      const tags = tagsText
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
      const allowedModelsList = allowedModelsText
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
      const allowedIpCidrs = allowedCidrsText
        .split(/[\n,]+/)
        .map((item) => item.trim())
        .filter(Boolean)

      const expiresIso = expiresAt
        ? localInputToIso(expiresAt, apiKey.expires_at)
        : null
      if (expiresAt && !expiresIso) {
        throw new Error('过期时间格式无效')
      }

      return observabilityApi.updateApiKey(apiKey.id, {
        name: name.trim(),
        ...(isRevoked ? {} : { enabled }),
        tags,
        allowed_models: allowedModelsList.length > 0 ? allowedModelsList : null,
        allowed_ip_cidrs: allowedIpCidrs,
        rpm_limit: rpm,
        tpm_limit: tpm,
        max_concurrency: conc,
        spend_limit_atoms: spendAtoms,
        spend_limit_window: nextSpendWindow,
        expires_at: expiresIso ?? null,
      })
    },
    onSuccess: () => {
      toast.success('API Key 配置已更新')
      void queryClient.invalidateQueries({ queryKey: ['admin-api-keys'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='max-h-[90vh] gap-0 overflow-hidden p-0 sm:max-w-[600px]'>
        <DialogHeader className='border-b border-[var(--border-subtle)] px-6 py-4'>
          <div className='flex flex-wrap items-center gap-2 pr-6'>
            <DialogTitle className='text-[15px] font-semibold'>
              {isRevoked ? '查看 API Key：' : '编辑 API Key：'}
              <span className='font-mono-tabular text-[var(--brand-text)]'>
                {apiKey.name}
              </span>
            </DialogTitle>
            <span className='font-mono-tabular rounded border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-2 py-0.5 text-[11.5px] text-[var(--text-secondary)]'>
              {apiKey.key_prefix}…
            </span>
          </div>
          <DialogDescription className='text-[12px] text-[var(--text-muted)]'>
            所属组织：{apiKey.organization_name ?? apiKey.organization_id}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (isRevoked) return
            setError(null)
            mutation.mutate()
          }}
          className='flex max-h-[calc(90vh-80px)] flex-col'
        >
          <div className='flex-1 space-y-4 overflow-y-auto overscroll-contain px-6 py-5'>
            {error && (
              <Alert variant='destructive'>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            {isRevoked && (
              <Alert variant='destructive'>
                <AlertDescription>
                  该密钥已被永久吊销，不可重新启用，当前为只读查看模式。
                </AlertDescription>
              </Alert>
            )}

            <div className='grid gap-4 sm:grid-cols-2'>
              <div className='space-y-1.5'>
                <Label
                  htmlFor='ak-name'
                  className='text-[12.5px] font-semibold'
                >
                  密钥名称
                </Label>
                <Input
                  id='ak-name'
                  value={name}
                  disabled={isRevoked}
                  onChange={(event) => setName(event.target.value)}
                  required
                />
              </div>
              <div className='space-y-1.5'>
                <Label
                  htmlFor='ak-tags'
                  className='text-[12.5px] font-semibold'
                >
                  标签（逗号分隔）
                </Label>
                <Input
                  id='ak-tags'
                  value={tagsText}
                  disabled={isRevoked}
                  onChange={(event) => setTagsText(event.target.value)}
                  placeholder='prod, agent'
                />
              </div>
            </div>

            <div className='space-y-1.5'>
              <div className='flex items-center justify-between gap-2'>
                <Label
                  htmlFor='ak-models'
                  className='text-[12.5px] font-semibold'
                >
                  允许模型白名单
                </Label>
                <span className='text-[11.5px] text-[var(--text-muted)]'>
                  逗号分隔，留空表示允许组织全部可用模型
                </span>
              </div>
              <Input
                id='ak-models'
                value={allowedModelsText}
                disabled={isRevoked}
                onChange={(event) => setAllowedModelsText(event.target.value)}
                placeholder='openai/gpt-4o, anthropic/claude-3-7-sonnet'
                className='font-mono-tabular text-[12.5px]'
              />
              {parsedModelChips.length > 0 && (
                <div className='flex flex-wrap items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-2'>
                  {parsedModelChips.map((modelId) => (
                    <span
                      key={modelId}
                      className='font-mono-tabular inline-flex items-center gap-1 rounded-md border border-[var(--brand-border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--brand-on-soft)]'
                    >
                      <span>{modelId}</span>
                      {!isRevoked && (
                        <button
                          type='button'
                          aria-label={`移除模型 ${modelId}`}
                          onClick={() => removeModelChip(modelId)}
                          className='rounded p-0.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)]'
                        >
                          <X aria-hidden='true' className='size-3' />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className='space-y-1.5'>
              <Label
                htmlFor='ak-ip-cidrs'
                className='text-[12.5px] font-semibold'
              >
                IP 白名单（CIDR，每行或逗号分隔，留空继承组织规则）
              </Label>
              <Textarea
                id='ak-ip-cidrs'
                rows={2}
                disabled={isRevoked}
                className='font-mono-tabular text-[12px]'
                value={allowedCidrsText}
                onChange={(event) => setAllowedCidrsText(event.target.value)}
                placeholder='203.0.113.10/32'
              />
            </div>

            <KeyModelLimitsSection
              apiKeyId={apiKey.id}
              isRevoked={isRevoked}
              onError={setError}
            />

            <KeyLimitsAndScheduleFields
              orgCurrency={orgCurrency}
              isRevoked={isRevoked}
              rpmLimit={rpmLimit}
              tpmLimit={tpmLimit}
              maxConcurrency={maxConcurrency}
              spendLimit={spendLimit}
              spendWindow={spendWindow}
              expiresAt={expiresAt}
              enabled={enabled}
              onRpmLimitChange={setRpmLimit}
              onTpmLimitChange={setTpmLimit}
              onMaxConcurrencyChange={setMaxConcurrency}
              onSpendLimitChange={setSpendLimit}
              onSpendWindowChange={setSpendWindow}
              onExpiresAtChange={setExpiresAt}
              onEnabledChange={setEnabled}
            />
          </div>

          <DialogFooter className='border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-6 py-3.5'>
            <Button type='button' variant='outline' onClick={onClose}>
              {isRevoked ? '关闭' : '取消'}
            </Button>
            {!isRevoked && (
              <Button type='submit' disabled={mutation.isPending}>
                {mutation.isPending ? '保存中…' : '保存变更'}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
