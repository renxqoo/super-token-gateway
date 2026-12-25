import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { catalogApi } from '@/api'
import { type Operation } from '@gateway/ai/values'
import { cn } from '@gateway/console-ui/lib/utils'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { Checkbox } from '@gateway/console-ui/ui/checkbox'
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
import { Switch } from '@gateway/console-ui/ui/switch'
import { Lock, Plus, X } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminModel } from '@/api/catalog'
import { describeError } from '@/lib/api-error'
import { SIMULATOR_OPERATIONS } from '@/lib/pricing'
import { ProviderBadge } from '@/components/display/provider-badge'

export { RouteFormDialog } from './route-form-dialog'

const SUGGESTED_CAPABILITIES = [
  'chat',
  'text',
  'vision',
  'tools',
  'thinking',
  'reasoning',
  'embeddings',
  'images',
  'speech',
  'videos',
] as const

export function OperationCheckboxes({
  selected,
  onToggle,
  idPrefix,
}: {
  selected: readonly Operation[]
  onToggle: (op: Operation, checked: boolean) => void
  idPrefix: string
}) {
  return (
    <div className='grid max-h-48 grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-4'>
      {SIMULATOR_OPERATIONS.map((op) => {
        const checked = selected.includes(op.value)
        return (
          <label
            key={op.value}
            htmlFor={`${idPrefix}-${op.value}`}
            className={cn(
              'font-mono-tabular flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[11.5px] transition-colors select-none',
              checked
                ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] font-semibold text-[var(--brand-on-soft)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-subtle)]'
            )}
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
  const [capabilities, setCapabilities] = useState<string[]>(
    model?.capabilities && model.capabilities.length > 0
      ? [...model.capabilities]
      : ['text']
  )
  const [capDraft, setCapDraft] = useState('')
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

  function addCapabilities(raw: string) {
    const incoming = raw
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
    if (incoming.length === 0) return
    setCapabilities((prev) => {
      const next = [...prev]
      for (const tag of incoming) {
        if (!next.includes(tag)) next.push(tag)
      }
      return next
    })
    setCapDraft('')
  }

  function removeCapability(tag: string) {
    setCapabilities((prev) => prev.filter((item) => item !== tag))
  }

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

      const finalCapabilities = [...capabilities]
      if (capDraft.trim()) {
        for (const tag of capDraft
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)) {
          if (!finalCapabilities.includes(tag)) finalCapabilities.push(tag)
        }
      }

      if (model) {
        return catalogApi.updateModel(model.id, {
          display_name: displayName.trim(),
          provider_family: providerFamily.trim(),
          capabilities: finalCapabilities,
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
        capabilities: finalCapabilities,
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

  const unusedSuggestions = SUGGESTED_CAPABILITIES.filter(
    (tag) => !capabilities.includes(tag)
  )

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='flex max-h-[90svh] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-[640px]'>
        <DialogHeader className='shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-4'>
          <div className='flex items-center gap-2.5'>
            <ProviderBadge provider={providerFamily || publicId} size='md' />
            <DialogTitle>
              {isEdit ? (
                <>
                  编辑模型：
                  <span className='font-mono-tabular'>{model!.public_id}</span>
                </>
              ) : (
                '新建模型'
              )}
            </DialogTitle>
          </div>
          <DialogDescription>
            配置对外公开模型元数据、能力标签、上下文规格及允许调用的接口白名单。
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
          <div className='flex-1 space-y-5 overflow-y-auto overscroll-contain px-6 py-5'>
            {error && (
              <Alert variant='destructive'>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            <div className='grid gap-4 sm:grid-cols-2'>
              <div className='grid gap-1.5'>
                <Label htmlFor='md-public-id'>公开模型 ID</Label>
                <div className='relative flex items-center'>
                  <Input
                    id='md-public-id'
                    value={publicId}
                    disabled={isEdit}
                    className={cn(
                      'font-mono-tabular',
                      isEdit &&
                        'bg-[var(--bg-surface-muted)] pr-8 text-[var(--text-secondary)]'
                    )}
                    onChange={(event) => setPublicId(event.target.value)}
                    placeholder='openai/gpt-4o-mini'
                    required
                  />
                  {isEdit && (
                    <Lock
                      aria-hidden='true'
                      className='pointer-events-none absolute right-2.5 size-3.5 text-[var(--text-muted)]'
                    />
                  )}
                </div>
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='md-display-name'>展示名称</Label>
                <Input
                  id='md-display-name'
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  placeholder='Claude Sonnet 4.5'
                  required
                />
              </div>
            </div>

            <div className='grid gap-4 sm:grid-cols-3'>
              <div className='grid gap-1.5'>
                <Label htmlFor='md-family'>模型家族</Label>
                <Input
                  id='md-family'
                  value={providerFamily}
                  onChange={(event) => setProviderFamily(event.target.value)}
                  placeholder='anthropic / openai'
                  required
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='md-ctx'>上下文窗口</Label>
                <Input
                  id='md-ctx'
                  type='number'
                  className='font-mono-tabular'
                  value={contextWindow}
                  onChange={(event) => setContextWindow(event.target.value)}
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='md-max-out'>最大输出 Token</Label>
                <Input
                  id='md-max-out'
                  type='number'
                  className='font-mono-tabular'
                  value={maxOutputTokens}
                  onChange={(event) => setMaxOutputTokens(event.target.value)}
                />
              </div>
            </div>

            <div className='space-y-2'>
              <Label htmlFor='md-caps'>能力标签</Label>
              <div className='flex flex-wrap items-center gap-1.5'>
                {capabilities.map((tag) => (
                  <span
                    key={tag}
                    className='font-mono-tabular inline-flex h-7 items-center gap-1 rounded-md border border-[var(--brand-border)] bg-[var(--brand-soft)] px-2.5 text-[12px] font-medium text-[var(--brand-on-soft)]'
                  >
                    <span>{tag}</span>
                    <button
                      type='button'
                      aria-label={`移除能力标签 ${tag}`}
                      onClick={() => removeCapability(tag)}
                      className='rounded p-0.5 hover:bg-[var(--brand-border)]/50'
                    >
                      <X className='size-3' />
                    </button>
                  </span>
                ))}
                <div className='inline-flex items-center gap-1'>
                  <Input
                    id='md-caps'
                    value={capDraft}
                    onChange={(event) => setCapDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ',') {
                        event.preventDefault()
                        addCapabilities(capDraft)
                      }
                    }}
                    placeholder='输入标签回车添加'
                    className='font-mono-tabular h-7 w-36 text-[12px]'
                  />
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    className='h-7 px-2 text-[11.5px]'
                    onClick={() => addCapabilities(capDraft)}
                  >
                    <Plus className='size-3' /> 添加
                  </Button>
                </div>
              </div>
              {unusedSuggestions.length > 0 && (
                <div className='flex flex-wrap items-center gap-1.5 pt-0.5'>
                  <span className='text-[11px] text-[var(--text-muted)]'>
                    快捷添加：
                  </span>
                  {unusedSuggestions.slice(0, 6).map((tag) => (
                    <button
                      key={tag}
                      type='button'
                      onClick={() => addCapabilities(tag)}
                      className='font-mono-tabular rounded-md border border-dashed border-[var(--border-strong)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--brand-border)] hover:bg-[var(--brand-soft)] hover:text-[var(--brand-on-soft)]'
                    >
                      + {tag}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className='space-y-2'>
              <div className='flex flex-wrap items-center justify-between gap-2'>
                <Label>允许操作白名单</Label>
                <span className='text-[11.5px] text-[var(--text-muted)]'>
                  仅允许勾选的 API 端点路由至此模型（留空表示不限）
                </span>
              </div>
              <OperationCheckboxes
                selected={allowedOperations}
                onToggle={toggleAllowedOp}
                idPrefix='md-op'
              />
            </div>

            <div className='token-well space-y-2.5 p-3.5'>
              <div className='text-[12px] font-semibold text-[var(--text-primary)]'>
                单组织默认流控上限（可选）
              </div>
              <div className='grid gap-3 sm:grid-cols-3'>
                <div className='grid gap-1'>
                  <Label htmlFor='md-def-rpm' className='text-[12px]'>
                    默认 RPM
                  </Label>
                  <Input
                    id='md-def-rpm'
                    type='number'
                    className='font-mono-tabular h-8 bg-[var(--bg-surface)] text-[12.5px]'
                    value={defaultRpm}
                    onChange={(event) => setDefaultRpm(event.target.value)}
                    placeholder='不限'
                  />
                </div>
                <div className='grid gap-1'>
                  <Label htmlFor='md-def-tpm' className='text-[12px]'>
                    默认 TPM
                  </Label>
                  <Input
                    id='md-def-tpm'
                    type='number'
                    className='font-mono-tabular h-8 bg-[var(--bg-surface)] text-[12.5px]'
                    value={defaultTpm}
                    onChange={(event) => setDefaultTpm(event.target.value)}
                    placeholder='不限'
                  />
                </div>
                <div className='grid gap-1'>
                  <Label htmlFor='md-def-conc' className='text-[12px]'>
                    默认并发
                  </Label>
                  <Input
                    id='md-def-conc'
                    type='number'
                    className='font-mono-tabular h-8 bg-[var(--bg-surface)] text-[12.5px]'
                    value={defaultConc}
                    onChange={(event) => setDefaultConc(event.target.value)}
                    placeholder='不限'
                  />
                </div>
              </div>
            </div>

            <div className='flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-4 py-3'>
              <div>
                <Label
                  htmlFor='md-enabled'
                  className='cursor-pointer text-[13px] font-semibold text-[var(--text-primary)]'
                >
                  启用模型
                </Label>
                <p className='mt-0.5 text-[12px] text-[var(--text-muted)]'>
                  关闭后所有关联路由将暂停对外响应，已进行的流式请求不受影响。
                </p>
              </div>
              <Switch
                id='md-enabled'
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
                  ? '保存模型'
                  : '创建模型'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
