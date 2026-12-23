import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { catalogApi, observabilityApi, riskControlApi } from '@/api'
import { ChevronDown, ChevronRight, Plus, Trash2 } from 'lucide-react'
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
      <DialogContent className='max-h-[90vh] overflow-y-auto sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>编辑 API Key：{apiKey.name}</DialogTitle>
          <DialogDescription>
            前缀 {apiKey.key_prefix}… · 组织{' '}
            {apiKey.organization_name ?? apiKey.organization_id}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='space-y-4'
        >
          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {isRevoked && (
            <Alert variant='destructive'>
              <AlertDescription>
                该密钥已被永久吊销，不可重新启用
              </AlertDescription>
            </Alert>
          )}
          <div className='grid gap-1.5'>
            <Label htmlFor='ak-name'>密钥名称</Label>
            <Input
              id='ak-name'
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='ak-tags'>标签（逗号分隔）</Label>
            <Input
              id='ak-tags'
              value={tagsText}
              onChange={(event) => setTagsText(event.target.value)}
              placeholder='prod, agent'
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='ak-models'>
              允许模型白名单（逗号分隔，留空不限）
            </Label>
            <Input
              id='ak-models'
              value={allowedModelsText}
              onChange={(event) => setAllowedModelsText(event.target.value)}
              placeholder='openai/gpt-4o, anthropic/claude-3-7-sonnet'
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='ak-ip-cidrs'>
              IP 白名单（CIDR，每行或逗号分隔，留空继承组织规则）
            </Label>
            <Textarea
              id='ak-ip-cidrs'
              rows={2}
              className='font-mono text-xs'
              value={allowedCidrsText}
              onChange={(event) => setAllowedCidrsText(event.target.value)}
              placeholder='203.0.113.10/32'
            />
          </div>
          <div className='rounded-md border p-3'>
            <button
              type='button'
              className='flex w-full items-center justify-between text-left text-xs font-medium'
              onClick={() => setModelLimitsOpen((prev) => !prev)}
            >
              <span className='inline-flex items-center gap-1'>
                {modelLimitsOpen ? (
                  <ChevronDown className='size-3.5' />
                ) : (
                  <ChevronRight className='size-3.5' />
                )}
                按模型细分限流（可选，仅收窄）
              </span>
              <span className='text-muted-foreground'>
                {keyOverrides.length} 条
              </span>
            </button>
            {modelLimitsOpen && (
              <div className='mt-3 space-y-2.5'>
                <div className='grid gap-2 sm:grid-cols-4'>
                  <Select
                    value={effectiveModelId}
                    onValueChange={setSelectedModelId}
                  >
                    <SelectTrigger className='sm:col-span-2'>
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
                  />
                  <Input
                    type='number'
                    value={kmConc}
                    onChange={(e) => setKmConc(e.target.value)}
                    placeholder='并发'
                  />
                </div>
                <div className='flex items-center gap-2'>
                  <Input
                    type='number'
                    value={kmTpm}
                    onChange={(e) => setKmTpm(e.target.value)}
                    placeholder='TPM（可选）'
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
                {keyOverrides.map((ov) => (
                  <div
                    key={ov.id}
                    className='flex items-center justify-between rounded border px-2.5 py-1.5 text-xs'
                  >
                    <span className='font-mono'>
                      {ov.model_public_id ?? ov.model_id}: RPM{' '}
                      {ov.rpm_limit ?? '—'} / TPM {ov.tpm_limit ?? '—'} / 并发{' '}
                      {ov.max_concurrency ?? '—'}
                    </span>
                    <Button
                      type='button'
                      size='icon'
                      variant='ghost'
                      aria-label='删除模型限流'
                      onClick={() => deleteKeyOverrideMutation.mutate(ov.id)}
                    >
                      <Trash2 className='size-3 text-destructive' />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className='grid gap-3 sm:grid-cols-3'>
            <div className='grid gap-1.5'>
              <Label htmlFor='ak-rpm'>RPM 限流</Label>
              <Input
                id='ak-rpm'
                type='number'
                value={rpmLimit}
                onChange={(event) => setRpmLimit(event.target.value)}
                placeholder='不限'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='ak-tpm'>TPM 限流</Label>
              <Input
                id='ak-tpm'
                type='number'
                value={tpmLimit}
                onChange={(event) => setTpmLimit(event.target.value)}
                placeholder='不限'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='ak-conc'>最大并发</Label>
              <Input
                id='ak-conc'
                type='number'
                value={maxConcurrency}
                onChange={(event) => setMaxConcurrency(event.target.value)}
                placeholder='不限'
              />
            </div>
          </div>
          <div className='grid gap-3 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='ak-spend'>消费上限（{orgCurrency}，可选）</Label>
              <Input
                id='ak-spend'
                value={spendLimit}
                onChange={(event) => setSpendLimit(event.target.value)}
                placeholder='留空不限'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='ak-window'>消费限额周期</Label>
              <Select
                value={spendWindow}
                onValueChange={(value) =>
                  setSpendWindow(value as ApiKeySpendWindow)
                }
              >
                <SelectTrigger id='ak-window'>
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
          <div className='grid gap-1.5'>
            <Label htmlFor='ak-exp'>过期时间（可选）</Label>
            <Input
              id='ak-exp'
              type='datetime-local'
              value={expiresAt}
              onChange={(event) => setExpiresAt(event.target.value)}
            />
          </div>
          <div className='flex items-center justify-between rounded-md border px-3 py-2'>
            <Label htmlFor='ak-enabled'>启用状态</Label>
            <Switch
              id='ak-enabled'
              checked={isRevoked ? false : enabled}
              disabled={isRevoked}
              onCheckedChange={(checked) => {
                if (!isRevoked) setEnabled(checked)
              }}
            />
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '保存中…' : '保存变更'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
