import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { enterpriseApi } from '@/api'
import { type PlaygroundOperation } from '@gateway/ai/values'
import { Bookmark, Save, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api-error'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

export type SavedPlaygroundPreset = {
  protocol: PlaygroundOperation
  model: string
  suffix: '' | ':floor' | ':nitro' | ':thinking'
  maxTokens: string
  temperature: string
  stream: boolean
  systemPrompt: string
  userPrompt: string
}

function parsePresets(
  raw: Record<string, unknown> | undefined
): Record<string, SavedPlaygroundPreset> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, SavedPlaygroundPreset> = {}
  for (const [name, entry] of Object.entries(raw)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const rec = entry as Record<string, unknown>
    if (typeof rec.protocol !== 'string') continue
    out[name] = {
      protocol: rec.protocol as PlaygroundOperation,
      model: typeof rec.model === 'string' ? rec.model : '',
      suffix:
        rec.suffix === ':floor' ||
        rec.suffix === ':nitro' ||
        rec.suffix === ':thinking'
          ? rec.suffix
          : '',
      maxTokens: typeof rec.maxTokens === 'string' ? rec.maxTokens : '512',
      temperature:
        typeof rec.temperature === 'string' ? rec.temperature : '0.7',
      stream: rec.stream !== false,
      systemPrompt:
        typeof rec.systemPrompt === 'string' ? rec.systemPrompt : '',
      userPrompt: typeof rec.userPrompt === 'string' ? rec.userPrompt : '',
    }
  }
  return out
}

export function PlaygroundPresetsBar({
  orgId,
  isPersonal = false,
  canManage,
  currentState,
  onLoadPreset,
}: {
  orgId: string | null
  isPersonal?: boolean
  canManage: boolean
  currentState: SavedPlaygroundPreset
  onLoadPreset: (preset: SavedPlaygroundPreset) => void
}) {
  const queryClient = useQueryClient()
  const [selectedName, setSelectedName] = useState('')
  const [presetName, setPresetName] = useState('')

  const prefsQuery = useQuery({
    queryKey: ['client-org-preferences', orgId],
    queryFn: () => enterpriseApi.getPreferences(orgId!),
    enabled: Boolean(orgId),
  })

  const presets = useMemo(
    () => parsePresets(prefsQuery.data?.preferences.playground_presets),
    [prefsQuery.data]
  )
  const presetNames = useMemo(() => Object.keys(presets).sort(), [presets])

  const saveMutation = useMutation({
    mutationFn: (nextPresets: Record<string, SavedPlaygroundPreset>) => {
      const current = prefsQuery.data?.preferences
      return enterpriseApi.updatePreferences(orgId!, {
        default_provider_sort: current?.default_provider_sort ?? 'default',
        allowed_providers: current?.allowed_providers ?? [],
        ignored_providers: current?.ignored_providers ?? [],
        fallback_models: current?.fallback_models ?? [],
        zdr_only: current?.zdr_only ?? false,
        playground_presets: nextPresets,
      })
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ['client-org-preferences', orgId],
      })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  function handleSave() {
    const name = presetName.trim()
    if (!name) {
      toast.error('请输入预设名称')
      return
    }
    const next = { ...presets, [name]: currentState }
    saveMutation.mutate(next, {
      onSuccess: () => {
        setSelectedName(name)
        setPresetName('')
        toast.success(`预设「${name}」已保存`)
      },
    })
  }

  function handleDelete() {
    if (!selectedName || !presets[selectedName]) return
    const next = { ...presets }
    delete next[selectedName]
    const removed = selectedName
    saveMutation.mutate(next, {
      onSuccess: () => {
        setSelectedName('')
        toast.success(`预设「${removed}」已删除`)
      },
    })
  }

  if (!orgId) return null

  return (
    <div className='space-y-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-3'>
      <div className='flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]'>
        <Bookmark className='size-3.5 text-[var(--brand-primary)]' />
        {isPersonal ? '预设模板' : '组织预设模板'}
      </div>
      {presetNames.length > 0 && (
        <div className='flex items-center gap-2'>
          <Select
            value={selectedName}
            onValueChange={(name) => {
              setSelectedName(name)
              const target = presets[name]
              if (target) {
                onLoadPreset(target)
                toast.success(`已加载预设「${name}」`)
              }
            }}
          >
            <SelectTrigger
              aria-label='选择已保存预设'
              className='h-8 flex-1 text-xs'
            >
              <SelectValue placeholder='选择已保存预设…' />
            </SelectTrigger>
            <SelectContent>
              {presetNames.map((name) => (
                <SelectItem key={name} value={name}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {canManage && selectedName && (
            <Button
              type='button'
              size='icon'
              variant='outline'
              className='size-8'
              aria-label='删除当前预设'
              disabled={saveMutation.isPending}
              onClick={handleDelete}
            >
              <Trash2 className='size-3.5' />
            </Button>
          )}
        </div>
      )}
      {canManage && (
        <div className='flex items-end gap-2'>
          <div className='grid flex-1 gap-1'>
            <Label htmlFor='cpg-preset-name' className='text-[11px]'>
              将当前配置保存为预设
            </Label>
            <Input
              id='cpg-preset-name'
              value={presetName}
              onChange={(event) => setPresetName(event.target.value)}
              placeholder='例如：代码审查-Claude'
              className='h-8 text-xs'
            />
          </div>
          <Button
            type='button'
            size='sm'
            variant='outline'
            className='h-8'
            disabled={saveMutation.isPending || !presetName.trim()}
            onClick={handleSave}
          >
            <Save className='size-3.5' /> 保存
          </Button>
        </div>
      )}
    </div>
  )
}
