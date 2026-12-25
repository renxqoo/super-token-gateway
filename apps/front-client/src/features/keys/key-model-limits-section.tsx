import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { keysApi, orgsApi } from '@/api'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Plus,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import { type MarketplaceModel } from '@/api/marketplace'
import { describeError } from '@/lib/api-error'

export function KeyModelLimitsSection({
  orgId,
  keyId,
  models,
}: {
  orgId: string
  keyId: string
  models: readonly MarketplaceModel[]
}) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [modelId, setModelId] = useState('')
  const [rpm, setRpm] = useState('')
  const [tpm, setTpm] = useState('')
  const [conc, setConc] = useState('')
  const [error, setError] = useState<string | null>(null)

  const limitsQuery = useQuery({
    queryKey: ['client-org-rate-limits', orgId],
    queryFn: () => orgsApi.listRateLimitOverrides(orgId),
    enabled: open,
  })

  const effectiveModelId = modelId || models[0]?.id || ''
  const keyOverrides = useMemo(
    () =>
      (limitsQuery.data?.items ?? []).filter(
        (item) => item.scope_type === 'API_KEY' && item.api_key_id === keyId
      ),
    [limitsQuery.data, keyId]
  )

  const orgCeiling = useMemo(() => {
    const data = limitsQuery.data
    if (!data) return null
    const modelRow = data.model_limits.find(
      (m) => m.model_id === effectiveModelId
    )
    const minNonZero = (
      a: number | null | undefined,
      b: number | null | undefined
    ): number | null => {
      const vals = [a, b].filter(
        (v): v is number => typeof v === 'number' && v > 0
      )
      return vals.length > 0 ? Math.min(...vals) : null
    }
    return {
      rpm: minNonZero(
        data.org_limits.effective_rpm_limit,
        modelRow?.effective_org_rpm_limit
      ),
      tpm: minNonZero(
        data.org_limits.effective_tpm_limit,
        modelRow?.effective_org_tpm_limit
      ),
      conc: minNonZero(
        data.org_limits.max_concurrency,
        modelRow?.effective_org_max_concurrency
      ),
    }
  }, [limitsQuery.data, effectiveModelId])

  const exceedsWarning = useMemo(() => {
    if (!orgCeiling) return null
    const msgs: string[] = []
    if (orgCeiling.rpm && rpm.trim() && Number(rpm) > orgCeiling.rpm) {
      msgs.push(`RPM 超出组织有效上限（${orgCeiling.rpm}）`)
    }
    if (orgCeiling.tpm && tpm.trim() && Number(tpm) > orgCeiling.tpm) {
      msgs.push(`TPM 超出组织有效上限（${orgCeiling.tpm}）`)
    }
    if (orgCeiling.conc && conc.trim() && Number(conc) > orgCeiling.conc) {
      msgs.push(`并发超出组织有效上限（${orgCeiling.conc}）`)
    }
    return msgs.length > 0 ? msgs.join('；') : null
  }, [orgCeiling, rpm, tpm, conc])

  const upsertMutation = useMutation({
    mutationFn: () => {
      if (!effectiveModelId) throw new Error('请选择目标模型')
      const parsePos = (raw: string, label: string) => {
        if (!raw.trim()) return null
        const n = Number(raw.trim())
        if (!Number.isInteger(n) || n < 1) {
          throw new Error(`${label} 必须为正整数`)
        }
        return n
      }
      const nextRpm = parsePos(rpm, 'RPM')
      const nextTpm = parsePos(tpm, 'TPM')
      const nextConc = parsePos(conc, '并发')
      if (nextRpm === null && nextTpm === null && nextConc === null) {
        throw new Error('RPM、TPM、并发至少填写一项')
      }
      return keysApi.upsertModelLimit(orgId, keyId, effectiveModelId, {
        rpm_limit: nextRpm,
        tpm_limit: nextTpm,
        max_concurrency: nextConc,
      })
    },
    onSuccess: () => {
      toast.success('模型细分限流规则已保存')
      setRpm('')
      setTpm('')
      setConc('')
      setError(null)
      void queryClient.invalidateQueries({
        queryKey: ['client-org-rate-limits', orgId],
      })
    },
    onError: (err) => setError(describeError(err).message),
  })

  const deleteMutation = useMutation({
    mutationFn: (targetModelId: string) =>
      keysApi.deleteModelLimit(orgId, keyId, targetModelId),
    onSuccess: () => {
      toast.success('模型细分限流规则已删除')
      void queryClient.invalidateQueries({
        queryKey: ['client-org-rate-limits', orgId],
      })
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <div className='full rounded-md border p-3'>
      <button
        type='button'
        className='flex w-full items-center justify-between text-left text-xs font-medium'
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className='inline-flex items-center gap-1'>
          {open ? (
            <ChevronDown className='size-3.5' />
          ) : (
            <ChevronRight className='size-3.5' />
          )}
          按模型细分限流（可选，+ 添加模型规则）
        </span>
        <Badge variant='secondary' className='text-[10px]'>
          {keyOverrides.length} 条
        </Badge>
      </button>

      {open && (
        <div className='mt-3 space-y-2.5'>
          {error && (
            <Alert variant='destructive'>
              <AlertDescription className='text-xs'>{error}</AlertDescription>
            </Alert>
          )}
          {exceedsWarning && (
            <Alert>
              <AlertTriangle className='size-4 text-amber-500' />
              <AlertDescription className='text-xs'>
                提示：{exceedsWarning}，实际运行时仍受组织配额封顶约束。
              </AlertDescription>
            </Alert>
          )}
          <div className='grid gap-2 sm:grid-cols-4'>
            <Select value={effectiveModelId} onValueChange={setModelId}>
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
              value={rpm}
              onChange={(e) => setRpm(e.target.value)}
              placeholder='RPM'
            />
            <Input
              type='number'
              value={conc}
              onChange={(e) => setConc(e.target.value)}
              placeholder='并发'
            />
          </div>
          <div className='flex items-center gap-2'>
            <Input
              type='number'
              value={tpm}
              onChange={(e) => setTpm(e.target.value)}
              placeholder='TPM（可选）'
            />
            <Button
              type='button'
              size='sm'
              variant='outline'
              disabled={upsertMutation.isPending}
              onClick={() => {
                setError(null)
                upsertMutation.mutate()
              }}
            >
              <Plus className='size-3.5' /> 保存规则
            </Button>
          </div>
          {keyOverrides.map((ov) => (
            <div
              key={ov.id}
              className='flex items-center justify-between rounded border px-2.5 py-1.5 text-xs'
            >
              <span className='font-mono'>
                {ov.model_public_id ?? ov.model_id}: RPM {ov.rpm_limit ?? '—'} /
                TPM {ov.tpm_limit ?? '—'} / 并发 {ov.max_concurrency ?? '—'}
              </span>
              <Button
                type='button'
                size='icon'
                variant='ghost'
                aria-label='删除模型限流'
                onClick={() => deleteMutation.mutate(ov.model_id)}
              >
                <Trash2 className='size-3 text-destructive' />
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
