import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { catalogApi } from '@/api'
import { type Operation } from '@gateway/ai/values'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { Switch } from '@gateway/console-ui/ui/switch'
import { toast } from 'sonner'
import {
  type AdminModel,
  type FallbackSubsidyPolicy,
  type ModelRoute,
} from '@/api/catalog'
import { describeError } from '@/lib/api-error'
import { ProviderBadge } from '@/components/display/provider-badge'
import { OperationCheckboxes } from './model-dialogs'
import { RoutePolicyFields } from './route-policy-fields'
import {
  buildRoutePolicyPayloads,
  initRoutePolicyState,
  type RoutePolicyFormState,
} from './route-policy-helpers'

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

  const selectedChannel = channels.find((item) => item.id === channelId)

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
      <DialogContent className='flex max-h-[90svh] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-[640px]'>
        <DialogHeader className='shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-4'>
          <div className='flex items-center gap-2.5'>
            <ProviderBadge
              provider={selectedChannel?.provider_preset}
              size='md'
            />
            <DialogTitle>
              {isEdit ? '编辑模型路由' : '新建模型路由'}
            </DialogTitle>
          </div>
          <DialogDescription>
            将对外公开模型绑定到上游渠道及其上游模型名称，支持按操作分流、协议转换与回退补贴策略。
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='flex min-h-0 flex-1 flex-col overflow-hidden'
        >
          <div className='flex-1 space-y-4 overflow-y-auto overscroll-contain px-6 py-5'>
            {error && (
              <Alert variant='destructive'>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className='grid gap-4 sm:grid-cols-2'>
              <div className='grid gap-1.5'>
                <Label htmlFor='rt-model'>对外模型</Label>
                <Select
                  value={modelId}
                  onValueChange={setModelId}
                  disabled={isEdit}
                >
                  <SelectTrigger id='rt-model' className='w-full'>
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
                  <SelectTrigger id='rt-channel' className='w-full'>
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
            </div>

            <div className='grid gap-4 sm:grid-cols-3'>
              <div className='grid gap-1.5 sm:col-span-2'>
                <Label htmlFor='rt-upstream'>
                  上游模型 ID（upstream_model_id）
                </Label>
                <Input
                  id='rt-upstream'
                  className='font-mono-tabular'
                  value={upstreamModelId}
                  onChange={(event) => setUpstreamModelId(event.target.value)}
                  placeholder='gpt-4o-mini'
                  required
                />
              </div>
              <div className='grid grid-cols-2 gap-2'>
                <div className='grid gap-1.5'>
                  <Label htmlFor='rt-priority'>优先级</Label>
                  <Input
                    id='rt-priority'
                    type='number'
                    className='font-mono-tabular'
                    value={priority}
                    onChange={(event) => setPriority(event.target.value)}
                  />
                </div>
                <div className='grid gap-1.5'>
                  <Label htmlFor='rt-weight'>权重</Label>
                  <Input
                    id='rt-weight'
                    type='number'
                    className='font-mono-tabular'
                    value={weight}
                    onChange={(event) => setWeight(event.target.value)}
                  />
                </div>
              </div>
            </div>

            <div className='space-y-2'>
              <div className='flex flex-wrap items-center justify-between gap-2'>
                <Label>路由适用操作</Label>
                <span className='text-[11.5px] text-[var(--text-muted)]'>
                  留空表示承接该模型全部操作
                </span>
              </div>
              <OperationCheckboxes
                selected={routeOperations}
                onToggle={toggleRouteOp}
                idPrefix='rt-op'
              />
            </div>

            <RoutePolicyFields value={policyState} onChange={setPolicyState} />

            <div className='token-well space-y-3 p-4'>
              <div className='flex items-center justify-between gap-3'>
                <div>
                  <Label
                    htmlFor='rt-subsidy'
                    className='cursor-pointer text-[13px] font-semibold text-[var(--text-primary)]'
                  >
                    回退价差补贴
                  </Label>
                  <p className='mt-0.5 text-[11.5px] text-[var(--text-muted)]'>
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
                    <Label htmlFor='rt-sub-req' className='text-[12px]'>
                      单次最大补贴（USD）
                    </Label>
                    <Input
                      id='rt-sub-req'
                      className='font-mono-tabular h-9 bg-[var(--bg-surface)]'
                      value={maxSubsidyPerReqUsd}
                      onChange={(event) =>
                        setMaxSubsidyPerReqUsd(event.target.value)
                      }
                    />
                  </div>
                  <div className='grid gap-1.5'>
                    <Label htmlFor='rt-sub-hour' className='text-[12px]'>
                      每小时最大补贴（USD）
                    </Label>
                    <Input
                      id='rt-sub-hour'
                      className='font-mono-tabular h-9 bg-[var(--bg-surface)]'
                      value={maxSubsidyPerHourUsd}
                      onChange={(event) =>
                        setMaxSubsidyPerHourUsd(event.target.value)
                      }
                    />
                  </div>
                </div>
              )}
            </div>

            <div className='flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-4 py-3'>
              <div>
                <Label
                  htmlFor='rt-enabled'
                  className='cursor-pointer text-[13px] font-semibold text-[var(--text-primary)]'
                >
                  启用路由
                </Label>
                <p className='mt-0.5 text-[12px] text-[var(--text-muted)]'>
                  关闭后流量将自动跳过该渠道并按优先级回退至其他可用路由。
                </p>
              </div>
              <Switch
                id='rt-enabled'
                checked={enabled}
                onCheckedChange={setEnabled}
              />
            </div>
          </div>

          <DialogFooter className='shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-6 py-3.5'>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending
                ? '保存中…'
                : isEdit
                  ? '保存路由'
                  : '创建路由'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
