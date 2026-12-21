import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { catalogApi } from '@/api'
import { toast } from 'sonner'
import { type AdminModel, type ModelRoute } from '@/api/catalog'
import { describeError } from '@/lib/api-error'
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
  const [contextWindow, setContextWindow] = useState(
    String(model?.context_window ?? 128_000)
  )
  const [maxOutputTokens, setMaxOutputTokens] = useState(
    String(model?.max_output_tokens ?? 8_192)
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
      const capabilities = capabilitiesText
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
      if (model) {
        return catalogApi.updateModel(model.id, {
          display_name: displayName.trim(),
          provider_family: providerFamily.trim(),
          capabilities,
          context_window: ctxWin,
          max_output_tokens: maxOut,
          enabled,
        })
      }
      return catalogApi.createModel({
        public_id: publicId.trim(),
        display_name: displayName.trim(),
        provider_family: providerFamily.trim(),
        capabilities,
        context_window: ctxWin,
        max_output_tokens: maxOut,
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

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>{isEdit ? '编辑模型' : '新建模型'}</DialogTitle>
          <DialogDescription>
            配置对外暴露的模型标识、能力标签与上下文规格。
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
  const [priority, setPriority] = useState(String(route?.priority ?? 100))
  const [weight, setWeight] = useState(String(route?.weight ?? 100))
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
      if (route) {
        return catalogApi.updateRoute(route.id, {
          upstream_model_id: upstreamModelId.trim(),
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

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>{isEdit ? '编辑模型路由' : '新建模型路由'}</DialogTitle>
          <DialogDescription>
            将对外公开模型绑定到上游渠道及其上游模型名称。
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
