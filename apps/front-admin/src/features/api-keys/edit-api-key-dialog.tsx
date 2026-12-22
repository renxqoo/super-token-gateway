import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { observabilityApi } from '@/api'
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
