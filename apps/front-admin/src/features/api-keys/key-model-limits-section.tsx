import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { catalogApi, riskControlApi } from '@/api'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { ChevronDown, ChevronRight, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api-error'

export function KeyModelLimitsSection({
  apiKeyId,
  isRevoked,
  onError,
}: {
  apiKeyId: string
  isRevoked: boolean
  onError: (message: string) => void
}) {
  const queryClient = useQueryClient()
  const [modelLimitsOpen, setModelLimitsOpen] = useState(false)
  const [selectedModelId, setSelectedModelId] = useState('')
  const [kmRpm, setKmRpm] = useState('')
  const [kmTpm, setKmTpm] = useState('')
  const [kmConc, setKmConc] = useState('')

  const modelsQuery = useQuery({
    queryKey: ['admin-models'],
    queryFn: () => catalogApi.listModels(),
    enabled: modelLimitsOpen,
  })
  const keyOverridesQuery = useQuery({
    queryKey: ['admin-rate-limit-overrides', 'API_KEY', apiKeyId],
    queryFn: () =>
      riskControlApi.listRateLimitOverrides({
        api_key_id: apiKeyId,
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
        scope_id: apiKeyId,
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
        queryKey: ['admin-rate-limit-overrides', 'API_KEY', apiKeyId],
      })
    },
    onError: (err) => onError(describeError(err).message),
  })

  const deleteKeyOverrideMutation = useMutation({
    mutationFn: (overrideId: string) =>
      riskControlApi.deleteRateLimitOverride(overrideId),
    onSuccess: () => {
      toast.success('API Key 模型级限流已删除')
      void queryClient.invalidateQueries({
        queryKey: ['admin-rate-limit-overrides', 'API_KEY', apiKeyId],
      })
    },
    onError: (err) => onError(describeError(err).message),
  })

  return (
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
                  onChange={(event) => setKmRpm(event.target.value)}
                  placeholder='RPM'
                  className='font-mono-tabular bg-[var(--bg-surface)]'
                />
                <Input
                  type='number'
                  value={kmConc}
                  onChange={(event) => setKmConc(event.target.value)}
                  placeholder='并发'
                  className='font-mono-tabular bg-[var(--bg-surface)]'
                />
              </div>
              <div className='flex items-center gap-2'>
                <Input
                  type='number'
                  value={kmTpm}
                  onChange={(event) => setKmTpm(event.target.value)}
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
                {ov.model_public_id ?? ov.model_id}: RPM {ov.rpm_limit ?? '—'} /
                TPM {ov.tpm_limit ?? '—'} / 并发 {ov.max_concurrency ?? '—'}
              </span>
              {!isRevoked && (
                <Button
                  type='button'
                  size='icon'
                  variant='ghost'
                  aria-label='删除模型限流'
                  onClick={() => deleteKeyOverrideMutation.mutate(ov.id)}
                >
                  <Trash2 className='size-3 text-[var(--status-danger)]' />
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
