import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { catalogApi } from '@/api'
import { type Operation } from '@gateway/ai/values'
import { toast } from 'sonner'
import {
  type AdminModel,
  type FallbackSubsidyPolicy,
  type ModelRoute,
} from '@/api/catalog'
import { describeError } from '@/lib/api-error'
import {
  atomsToDecimal,
  decimalToAtoms,
  isValidCurrencyAmount,
} from '@/lib/money'
import { SIMULATOR_OPERATIONS } from '@/lib/pricing'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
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
import { RoutePolicyFields } from './route-policy-fields'
import {
  buildRoutePolicyPayloads,
  initRoutePolicyState,
  type RoutePolicyFormState,
} from './route-policy-helpers'

function OperationCheckboxes({
  selected,
  onToggle,
  idPrefix,
}: {
  selected: readonly Operation[]
  onToggle: (op: Operation, checked: boolean) => void
  idPrefix: string
}) {
  return (
    <div className='grid max-h-36 grid-cols-2 gap-1.5 overflow-y-auto rounded-md border p-2.5 sm:grid-cols-3'>
      {SIMULATOR_OPERATIONS.map((op) => {
        const checked = selected.includes(op.value)
        return (
          <label
            key={op.value}
            htmlFor={`${idPrefix}-${op.value}`}
            className='flex cursor-pointer items-center gap-1.5 text-xs'
          >
            <Checkbox
              id={`${idPrefix}-${op.value}`}
              checked={checked}
              onCheckedChange={(next) => onToggle(op.value, Boolean(next))}
            />
            <span className='truncate'>{op.value}</span>
          </label>
        )
      })}
    </div>
  )
}

export function ModelFormDialog({
  open,
  onClose,
  model,
}: {
  open: boolean
  onClose: () => void
  model: AdminModel | null
}) {
  const isEdit = Boolean(model)
  const queryClient = useQueryClient()
  const [publicId, setPublicId] = useState(model?.public_id ?? '')
  const [displayName, setDisplayName] = useState(model?.display_name ?? '')
  const [providerFamily, setProviderFamily] = useState(
    model?.provider_family ?? 'openai'
  )
  const [capabilitiesText, setCapabilitiesText] = useState(
    (model?.capabilities ?? ['text']).join(', ')
  )
  const [allowedOperations, setAllowedOperations] = useState<Operation[]>(
    (model?.allowed_operations ?? []) as Operation[]
  )
  const [contextWindow, setContextWindow] = useState(
    String(model?.context_window ?? 128_000)
  )
  const [maxOutputTokens, setMaxOutputTokens] = useState(
    String(model?.max_output_tokens ?? 8_192)
  )
  const [defaultRpm, setDefaultRpm] = useState(
    model?.default_rpm_limit ? String(model.default_rpm_limit) : ''
  )
  const [defaultTpm, setDefaultTpm] = useState(
    model?.default_tpm_limit ? String(model.default_tpm_limit) : ''
  )
  const [defaultConc, setDefaultConc] = useState(
    model?.default_max_concurrency ? String(model.default_max_concurrency) : ''
  )
  const [enabled, setEnabled] = useState(model?.enabled ?? true)
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      const ctxWin = Number(contextWindow)
      const maxOut = Number(maxOutputTokens)
      if (!isEdit && !publicId.trim()) throw new Error('请填写公开模型 ID')
      if (!displayName.trim()) throw new Error('请填写展示名称')
      if (!providerFamily.trim()) throw new Error('请填写模型家族')
      if (!Number.isInteger(ctxWin) || ctxWin < 1) {
        throw new Error('上下文窗口须为正整数')
      }
      if (!Number.isInteger(maxOut) || maxOut < 1) {
        throw new Error('最大输出 Token 须为正整数')
      }
      const parseOptLimit = (raw: string, label: string, max: number) => {
        if (!raw.trim()) return null
        const n = Number(raw.trim())
        if (!Number.isInteger(n) || n < 1 || n > max) {
          throw new Error(`${label} 须为 1–${max} 整数或留空`)
        }
        return n
      }
      const defRpm = parseOptLimit(defaultRpm, '单租户默认 RPM', 1_000_000)
      const defTpm = parseOptLimit(
        defaultTpm,
        '单租户默认 TPM',
        9_007_199_254_740_991
      )
      const defConc = parseOptLimit(defaultConc, '单租户默认并发', 100_000)
      const capabilities = capabilitiesText
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
      if (model) {
        return catalogApi.updateModel(model.id, {
          display_name: displayName.trim(),
          provider_family: providerFamily.trim(),
          capabilities,
          allowed_operations: allowedOperations,
          context_window: ctxWin,
          max_output_tokens: maxOut,
          default_rpm_limit: defRpm,
          default_tpm_limit: defTpm,
          default_max_concurrency: defConc,
          enabled,
        })
      }
      return catalogApi.createModel({
        public_id: publicId.trim(),
        display_name: displayName.trim(),
        provider_family: providerFamily.trim(),
        capabilities,
        allowed_operations: allowedOperations,
        context_window: ctxWin,
        max_output_tokens: maxOut,
        default_rpm_limit: defRpm,
        default_tpm_limit: defTpm,
        default_max_concurrency: defConc,
        enabled,
      })
    },
    onSuccess: () => {
      toast.success(isEdit ? '模型已更新' : '模型已创建')
      void queryClient.invalidateQueries({ queryKey: ['admin-models'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  function toggleAllowedOp(op: Operation, checked: boolean) {
    setAllowedOperations((prev) =>
      checked
        ? prev.includes(op)
          ? prev
          : [...prev, op]
        : prev.filter((item) => item !== op)
    )
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='max-h-[90vh] overflow-y-auto sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>{isEdit ? '编辑模型' : '新建模型'}</DialogTitle>
          <DialogDescription>
            配置对外暴露的模型标识、能力标签、允许操作与上下文规格。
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
          <div className='grid gap-1.5'>
            <Label htmlFor='md-public-id'>公开模型 ID（public_id）</Label>
            <Input
              id='md-public-id'
              value={publicId}
              disabled={isEdit}
              onChange={(event) => setPublicId(event.target.value)}
              placeholder='openai/gpt-4o-mini'
              required
            />
          </div>
          <div className='grid gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='md-display-name'>展示名称</Label>
              <Input
                id='md-display-name'
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                placeholder='GPT-4o Mini'
                required
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='md-family'>模型家族（provider_family）</Label>
              <Input
                id='md-family'
                value={providerFamily}
                onChange={(event) => setProviderFamily(event.target.value)}
                placeholder='openai'
                required
              />
            </div>
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='md-caps'>能力标签（逗号分隔）</Label>
            <Input
              id='md-caps'
              value={capabilitiesText}
              onChange={(event) => setCapabilitiesText(event.target.value)}
              placeholder='text, vision, tools, reasoning'
            />
          </div>
          <div className='grid gap-1.5'>
            <Label>允许操作白名单（allowed_operations，留空表示不限）</Label>
            <OperationCheckboxes
              selected={allowedOperations}
              onToggle={toggleAllowedOp}
              idPrefix='md-op'
            />
          </div>
          <div className='grid gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='md-ctx'>上下文窗口</Label>
              <Input
                id='md-ctx'
                type='number'
                value={contextWindow}
                onChange={(event) => setContextWindow(event.target.value)}
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='md-max-out'>最大输出 Token</Label>
              <Input
                id='md-max-out'
                type='number'
                value={maxOutputTokens}
                onChange={(event) => setMaxOutputTokens(event.target.value)}
              />
              <p className='text-[11px] text-muted-foreground'>
                网关会以此值封顶发往上游的
                max_tokens，请按模型实际输出上限填写。
              </p>
            </div>
          </div>
          <div className='grid gap-3 rounded-md border p-3 sm:grid-cols-3'>
            <div className='grid gap-1.5'>
              <Label htmlFor='md-def-rpm'>单租户默认 RPM</Label>
              <Input
                id='md-def-rpm'
                type='number'
                value={defaultRpm}
                onChange={(event) => setDefaultRpm(event.target.value)}
                placeholder='不限'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='md-def-tpm'>单租户默认 TPM</Label>
              <Input
                id='md-def-tpm'
                type='number'
                value={defaultTpm}
                onChange={(event) => setDefaultTpm(event.target.value)}
                placeholder='不限'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='md-def-conc'>单租户默认并发</Label>
              <Input
                id='md-def-conc'
                type='number'
                value={defaultConc}
                onChange={(event) => setDefaultConc(event.target.value)}
                placeholder='不限'
              />
            </div>
          </div>
          <div className='flex items-center justify-between rounded-md border px-3 py-2'>
            <Label htmlFor='md-enabled'>启用模型</Label>
            <Switch
              id='md-enabled'
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '保存中…' : '保存'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function RouteFormDialog({
  open,
  onClose,
  route,
  models,
  channels,
}: {
  open: boolean
  onClose: () => void
  route: ModelRoute | null
  models: readonly AdminModel[]
  channels: readonly { id: string; name: string; provider_preset: string }[]
}) {
  const isEdit = Boolean(route)
  const queryClient = useQueryClient()
  const [modelId, setModelId] = useState(route?.model_id ?? models[0]?.id ?? '')
  const [channelId, setChannelId] = useState(
    route?.channel_id ?? channels[0]?.id ?? ''
  )
  const [upstreamModelId, setUpstreamModelId] = useState(
    route?.upstream_model_id ?? ''
  )
  const [routeOperations, setRouteOperations] = useState<Operation[]>(
    (route?.operations ?? []) as Operation[]
  )
  const [subsidyEnabled, setSubsidyEnabled] = useState(
    Boolean(route?.fallback_subsidy_policy?.enabled)
  )
  const [maxSubsidyPerReqUsd, setMaxSubsidyPerReqUsd] = useState(
    route?.fallback_subsidy_policy?.max_subsidy_per_request_atoms
      ? atomsToDecimal(
          route.fallback_subsidy_policy.max_subsidy_per_request_atoms,
          'USD'
        )
      : '0.50'
  )
  const [maxSubsidyPerHourUsd, setMaxSubsidyPerHourUsd] = useState(
    route?.fallback_subsidy_policy?.max_subsidy_per_hour_atoms
      ? atomsToDecimal(
          route.fallback_subsidy_policy.max_subsidy_per_hour_atoms,
          'USD'
        )
      : '10.00'
  )
  const [priority, setPriority] = useState(String(route?.priority ?? 100))
  const [weight, setWeight] = useState(String(route?.weight ?? 100))
  const [policyState, setPolicyState] = useState<RoutePolicyFormState>(() =>
    initRoutePolicyState(route?.request_policy, route?.retry_policy)
  )
  const [enabled, setEnabled] = useState(route?.enabled ?? true)
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      const prio = Number(priority)
      const wt = Number(weight)
      if (!upstreamModelId.trim()) throw new Error('请填写上游模型 ID')
      if (!Number.isInteger(prio) || prio < 0) {
        throw new Error('优先级须为非负整数')
      }
      if (!Number.isInteger(wt) || wt < 0) {
        throw new Error('权重须为非负整数')
      }
      let fallbackSubsidyPolicy: FallbackSubsidyPolicy = { enabled: false }
      if (subsidyEnabled) {
        if (
          !isValidCurrencyAmount(maxSubsidyPerReqUsd, 'USD', {
            allowZero: true,
          })
        ) {
          throw new Error('单次最大补贴额（USD）格式无效')
        }
        if (
          !isValidCurrencyAmount(maxSubsidyPerHourUsd, 'USD', {
            allowZero: true,
          })
        ) {
          throw new Error('每小时最大补贴额（USD）格式无效')
        }
        fallbackSubsidyPolicy = {
          enabled: true,
          max_subsidy_per_request_atoms: decimalToAtoms(
            maxSubsidyPerReqUsd,
            'USD',
            { allowZero: true }
          ),
          max_subsidy_per_hour_atoms: decimalToAtoms(
            maxSubsidyPerHourUsd,
            'USD',
            { allowZero: true }
          ),
        }
      }
      const { requestPolicy, retryPolicy } = buildRoutePolicyPayloads(
        policyState,
        route?.request_policy,
        route?.retry_policy
      )
      if (route) {
        return catalogApi.updateRoute(route.id, {
          upstream_model_id: upstreamModelId.trim(),
          operations: routeOperations,
          request_policy: requestPolicy,
          retry_policy: retryPolicy,
          fallback_subsidy_policy: fallbackSubsidyPolicy,
          priority: prio,
          weight: wt,
          enabled,
        })
      }
      if (!modelId || !channelId) throw new Error('请选择模型与渠道')
      return catalogApi.createRoute({
        model_id: modelId,
        channel_id: channelId,
        upstream_model_id: upstreamModelId.trim(),
        operations: routeOperations,
        request_policy: requestPolicy,
        retry_policy: retryPolicy,
        fallback_subsidy_policy: fallbackSubsidyPolicy,
        priority: prio,
        weight: wt,
        enabled,
      })
    },
    onSuccess: () => {
      toast.success(isEdit ? '路由已更新' : '路由已创建')
      void queryClient.invalidateQueries({ queryKey: ['admin-routes'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  function toggleRouteOp(op: Operation, checked: boolean) {
    setRouteOperations((prev) =>
      checked
        ? prev.includes(op)
          ? prev
          : [...prev, op]
        : prev.filter((item) => item !== op)
    )
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='max-h-[90vh] overflow-y-auto sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>{isEdit ? '编辑模型路由' : '新建模型路由'}</DialogTitle>
          <DialogDescription>
            将对外公开模型绑定到上游渠道及其上游模型名称，支持按操作分流与回退补贴策略。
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
          <div className='grid gap-1.5'>
            <Label htmlFor='rt-model'>对外模型</Label>
            <Select
              value={modelId}
              onValueChange={setModelId}
              disabled={isEdit}
            >
              <SelectTrigger id='rt-model'>
                <SelectValue placeholder='选择模型' />
              </SelectTrigger>
              <SelectContent>
                {models.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.public_id} ({item.display_name})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='rt-channel'>上游渠道</Label>
            <Select
              value={channelId}
              onValueChange={setChannelId}
              disabled={isEdit}
            >
              <SelectTrigger id='rt-channel'>
                <SelectValue placeholder='选择渠道' />
              </SelectTrigger>
              <SelectContent>
                {channels.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name} ({item.provider_preset})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='rt-upstream'>
              上游模型 ID（upstream_model_id）
            </Label>
            <Input
              id='rt-upstream'
              value={upstreamModelId}
              onChange={(event) => setUpstreamModelId(event.target.value)}
              placeholder='gpt-4o-mini'
              required
            />
          </div>
          <div className='grid gap-1.5'>
            <Label>路由适用操作（operations，留空表示全部操作）</Label>
            <OperationCheckboxes
              selected={routeOperations}
              onToggle={toggleRouteOp}
              idPrefix='rt-op'
            />
          </div>
          <div className='grid gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='rt-priority'>优先级</Label>
              <Input
                id='rt-priority'
                type='number'
                value={priority}
                onChange={(event) => setPriority(event.target.value)}
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='rt-weight'>权重</Label>
              <Input
                id='rt-weight'
                type='number'
                value={weight}
                onChange={(event) => setWeight(event.target.value)}
              />
            </div>
          </div>
          <RoutePolicyFields value={policyState} onChange={setPolicyState} />
          <div className='space-y-3 rounded-md border p-3'>
            <div className='flex items-center justify-between'>
              <div>
                <Label htmlFor='rt-subsidy'>回退价差补贴</Label>
                <p className='text-xs text-muted-foreground'>
                  故障转移至高价上游时由平台承担价差（fallback_subsidy_policy）
                </p>
              </div>
              <Switch
                id='rt-subsidy'
                checked={subsidyEnabled}
                onCheckedChange={setSubsidyEnabled}
              />
            </div>
            {subsidyEnabled && (
              <div className='grid gap-3 sm:grid-cols-2'>
                <div className='grid gap-1.5'>
                  <Label htmlFor='rt-sub-req'>单次最大补贴（USD）</Label>
                  <Input
                    id='rt-sub-req'
                    value={maxSubsidyPerReqUsd}
                    onChange={(event) =>
                      setMaxSubsidyPerReqUsd(event.target.value)
                    }
                  />
                </div>
                <div className='grid gap-1.5'>
                  <Label htmlFor='rt-sub-hour'>每小时最大补贴（USD）</Label>
                  <Input
                    id='rt-sub-hour'
                    value={maxSubsidyPerHourUsd}
                    onChange={(event) =>
                      setMaxSubsidyPerHourUsd(event.target.value)
                    }
                  />
                </div>
              </div>
            )}
          </div>
          <div className='flex items-center justify-between rounded-md border px-3 py-2'>
            <Label htmlFor='rt-enabled'>启用路由</Label>
            <Switch
              id='rt-enabled'
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '保存中…' : '保存'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
