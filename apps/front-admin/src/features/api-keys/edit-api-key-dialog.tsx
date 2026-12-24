import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { catalogApi, observabilityApi, riskControlApi } from '@/api'
import { ChevronDown, ChevronRight, Plus, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminApiKey, type ApiKeySpendWindow } from '@/api/observability'
import { describeError } from '@/lib/api-error'
import { isoToLocalInput, localInputToIso } from '@/lib/datetime'
import {
  atomsToDecimal,
  decimalToAtoms,
  isValidCurrencyAmount,
} from '@/lib/money'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'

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
  const [modelLimitsOpen, setModelLimitsOpen] = useState(false)
  const [selectedModelId, setSelectedModelId] = useState('')
  const [kmRpm, setKmRpm] = useState('')
  const [kmTpm, setKmTpm] = useState('')
  const [kmConc, setKmConc] = useState('')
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

  const modelsQuery = useQuery({
    queryKey: ['admin-models'],
    queryFn: () => catalogApi.listModels(),
    enabled: modelLimitsOpen,
  })
  const keyOverridesQuery = useQuery({
    queryKey: ['admin-rate-limit-overrides', 'API_KEY', apiKey.id],
    queryFn: () =>
      riskControlApi.listRateLimitOverrides({
        api_key_id: apiKey.id,
        scope_type: 'API_KEY',
      }),
    enabled: modelLimitsOpen,
  })
  const models = modelsQuery.data?.items ?? []
  const keyOverrides = keyOverridesQuery.data?.items ?? []
  const effectiveModelId = selectedModelId || models[0]?.id || ''

  const parsedModelChips = allowedModelsText
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)

  function removeModelChip(target: string) {
    setAllowedModelsText(
      parsedModelChips.filter((item) => item !== target).join(', ')
    )
  }

  const upsertKeyOverrideMutation = useMutation({
    mutationFn: () => {
      if (!effectiveModelId) throw new Error('请选择目标模型')
      const parsePos = (raw: string, label: string) => {
        if (!raw.trim()) return null
        const n = Number(raw.trim())
        if (!Number.isInteger(n) || n < 1) {
          throw new Error(`Key 级 ${label} 必须为 >= 1 的正整数`)
        }
        return n
      }
      const rpm = parsePos(kmRpm, 'RPM')
      const tpm = parsePos(kmTpm, 'TPM')
      const conc = parsePos(kmConc, '并发')
      if (rpm === null && tpm === null && conc === null) {
        throw new Error('RPM、TPM、并发至少填写一项')
      }
      return riskControlApi.upsertRateLimitOverride({
        scope_type: 'API_KEY',
        scope_id: apiKey.id,
        model_id: effectiveModelId,
        rpm_limit: rpm,
        tpm_limit: tpm,
        max_concurrency: conc,
      })
    },
    onSuccess: () => {
      toast.success('API Key 模型级限流已保存')
      setKmRpm('')
      setKmTpm('')
      setKmConc('')
      void queryClient.invalidateQueries({
        queryKey: ['admin-rate-limit-overrides', 'API_KEY', apiKey.id],
      })
    },
    onError: (err) => setError(describeError(err).message),
  })

  const deleteKeyOverrideMutation = useMutation({
    mutationFn: (overrideId: string) =>
      riskControlApi.deleteRateLimitOverride(overrideId),
    onSuccess: () => {
      toast.success('API Key 模型级限流已删除')
      void queryClient.invalidateQueries({
        queryKey: ['admin-rate-limit-overrides', 'API_KEY', apiKey.id],
      })
    },
    onError: (err) => setError(describeError(err).message),
  })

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

            <div className='token-well p-3'>
              <button
                type='button'
                className='flex w-full items-center justify-between text-left text-[12.5px] font-semibold text-[var(--text-primary)]'
                onClick={() => setModelLimitsOpen((prev) => !prev)}
              >
                <span className='inline-flex items-center gap-1.5'>
                  {modelLimitsOpen ? (
                    <ChevronDown className='size-3.5 text-[var(--text-muted)]' />
                  ) : (
                    <ChevronRight className='size-3.5 text-[var(--text-muted)]' />
                  )}
                  按模型细分限流（可选，仅收窄）
                </span>
                <span className='font-mono-tabular text-[11.5px] font-normal text-[var(--text-muted)]'>
                  {keyOverrides.length} 条
                </span>
              </button>
              {modelLimitsOpen && (
                <div className='mt-3 space-y-2.5'>
                  {!isRevoked && (
                    <>
                      <div className='grid gap-2 sm:grid-cols-4'>
                        <Select
                          value={effectiveModelId}
                          onValueChange={setSelectedModelId}
                        >
                          <SelectTrigger className='bg-[var(--bg-surface)] sm:col-span-2'>
                            <SelectValue placeholder='选择模型' />
                          </SelectTrigger>
                          <SelectContent>
                            {models.map((m) => (
                              <SelectItem key={m.id} value={m.id}>
                                {m.public_id}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Input
                          type='number'
                          value={kmRpm}
                          onChange={(e) => setKmRpm(e.target.value)}
                          placeholder='RPM'
                          className='font-mono-tabular bg-[var(--bg-surface)]'
                        />
                        <Input
                          type='number'
                          value={kmConc}
                          onChange={(e) => setKmConc(e.target.value)}
                          placeholder='并发'
                          className='font-mono-tabular bg-[var(--bg-surface)]'
                        />
                      </div>
                      <div className='flex items-center gap-2'>
                        <Input
                          type='number'
                          value={kmTpm}
                          onChange={(e) => setKmTpm(e.target.value)}
                          placeholder='TPM（可选）'
                          className='font-mono-tabular bg-[var(--bg-surface)]'
                        />
                        <Button
                          type='button'
                          size='sm'
                          variant='outline'
                          disabled={upsertKeyOverrideMutation.isPending}
                          onClick={() => upsertKeyOverrideMutation.mutate()}
                        >
                          <Plus className='size-3.5' /> 添加
                        </Button>
                      </div>
                    </>
                  )}
                  {keyOverrides.map((ov) => (
                    <div
                      key={ov.id}
                      className='flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[12px]'
                    >
                      <span className='font-mono-tabular text-[var(--text-secondary)]'>
                        {ov.model_public_id ?? ov.model_id}: RPM{' '}
                        {ov.rpm_limit ?? '—'} / TPM {ov.tpm_limit ?? '—'} / 并发{' '}
                        {ov.max_concurrency ?? '—'}
                      </span>
                      {!isRevoked && (
                        <Button
                          type='button'
                          size='icon'
                          variant='ghost'
                          aria-label='删除模型限流'
                          onClick={() =>
                            deleteKeyOverrideMutation.mutate(ov.id)
                          }
                        >
                          <Trash2 className='size-3 text-[var(--status-danger)]' />
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className='grid gap-3 sm:grid-cols-3'>
              <div className='space-y-1.5'>
                <Label htmlFor='ak-rpm' className='text-[12.5px] font-semibold'>
                  RPM 限流
                </Label>
                <Input
                  id='ak-rpm'
                  type='number'
                  value={rpmLimit}
                  disabled={isRevoked}
                  onChange={(event) => setRpmLimit(event.target.value)}
                  placeholder='不限'
                  className='font-mono-tabular'
                />
              </div>
              <div className='space-y-1.5'>
                <Label htmlFor='ak-tpm' className='text-[12.5px] font-semibold'>
                  TPM 限流
                </Label>
                <Input
                  id='ak-tpm'
                  type='number'
                  value={tpmLimit}
                  disabled={isRevoked}
                  onChange={(event) => setTpmLimit(event.target.value)}
                  placeholder='不限'
                  className='font-mono-tabular'
                />
              </div>
              <div className='space-y-1.5'>
                <Label
                  htmlFor='ak-conc'
                  className='text-[12.5px] font-semibold'
                >
                  最大并发
                </Label>
                <Input
                  id='ak-conc'
                  type='number'
                  value={maxConcurrency}
                  disabled={isRevoked}
                  onChange={(event) => setMaxConcurrency(event.target.value)}
                  placeholder='不限'
                  className='font-mono-tabular'
                />
              </div>
            </div>

            <div className='grid gap-4 sm:grid-cols-2'>
              <div className='space-y-1.5'>
                <Label
                  htmlFor='ak-spend'
                  className='text-[12.5px] font-semibold'
                >
                  消费上限（{orgCurrency}，可选）
                </Label>
                <div className='relative'>
                  <Input
                    id='ak-spend'
                    value={spendLimit}
                    disabled={isRevoked}
                    onChange={(event) => setSpendLimit(event.target.value)}
                    placeholder='留空不限'
                    className='font-mono-tabular pr-14 font-semibold'
                  />
                  <span className='font-mono-tabular pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[11.5px] font-medium text-[var(--text-muted)]'>
                    {orgCurrency}
                  </span>
                </div>
              </div>
              <div className='space-y-1.5'>
                <Label
                  htmlFor='ak-window'
                  className='text-[12.5px] font-semibold'
                >
                  消费限额周期
                </Label>
                <Select
                  value={spendWindow}
                  disabled={isRevoked}
                  onValueChange={(value) =>
                    setSpendWindow(value as ApiKeySpendWindow)
                  }
                >
                  <SelectTrigger
                    id='ak-window'
                    className='font-mono-tabular w-full'
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value='DAILY'>每日（DAILY）</SelectItem>
                    <SelectItem value='MONTHLY'>每月（MONTHLY）</SelectItem>
                    <SelectItem value='LIFETIME'>累计（LIFETIME）</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className='grid items-end gap-4 sm:grid-cols-2'>
              <div className='space-y-1.5'>
                <Label htmlFor='ak-exp' className='text-[12.5px] font-semibold'>
                  过期时间（可选）
                </Label>
                <Input
                  id='ak-exp'
                  type='datetime-local'
                  value={expiresAt}
                  disabled={isRevoked}
                  onChange={(event) => setExpiresAt(event.target.value)}
                  className='font-mono-tabular text-[12.5px]'
                />
              </div>
              <div className='flex h-9 items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3'>
                <Label
                  htmlFor='ak-enabled'
                  className='text-[12.5px] font-semibold'
                >
                  启用状态
                </Label>
                <Switch
                  id='ak-enabled'
                  checked={isRevoked ? false : enabled}
                  disabled={isRevoked}
                  onCheckedChange={(checked) => {
                    if (!isRevoked) setEnabled(checked)
                  }}
                />
              </div>
            </div>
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
