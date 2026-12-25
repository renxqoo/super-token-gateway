import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { catalogApi, riskControlApi } from '@/api'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { ChevronDown, ChevronRight, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api-error'

export function OrgModelRateOverridesSection({
  orgId,
  entityLabel,
  onError,
  onMutated,
}: {
  orgId: string
  entityLabel: string
  onError: (message: string | null) => void
  onMutated: () => void
}) {
  const [overridesOpen, setOverridesOpen] = useState(false)
  const [selectedModelId, setSelectedModelId] = useState('')
  const [ovRpm, setOvRpm] = useState('')
  const [ovTpm, setOvTpm] = useState('')
  const [ovConc, setOvConc] = useState('')

  const modelsQuery = useQuery({
    queryKey: ['admin-models'],
    queryFn: () => catalogApi.listModels(),
  })
  const overridesQuery = useQuery({
    queryKey: ['admin-rate-limit-overrides', 'ORG', orgId],
    queryFn: () =>
      riskControlApi.listRateLimitOverrides({
        organization_id: orgId,
        scope_type: 'ORG',
      }),
  })

  const models = modelsQuery.data?.items ?? []
  const overrides = overridesQuery.data?.items ?? []
  const effectiveModelId = selectedModelId || models[0]?.id || ''

  const upsertOverrideMutation = useMutation({
    mutationFn: () => {
      if (!effectiveModelId) throw new Error('请选择目标模型')
      const parseNonNeg = (raw: string, label: string) => {
        if (!raw.trim()) return null
        const n = Number(raw.trim())
        if (!Number.isInteger(n) || n < 0) {
          throw new Error(`${label} 须为非负整数（0 表示显式豁免模型默认）`)
        }
        return n
      }
      const rpm = parseNonNeg(ovRpm, 'RPM')
      const tpm = parseNonNeg(ovTpm, 'TPM')
      const conc = parseNonNeg(ovConc, '并发')
      if (rpm === null && tpm === null && conc === null) {
        throw new Error('RPM、TPM、并发至少填写一项')
      }
      return riskControlApi.upsertRateLimitOverride({
        scope_type: 'ORG',
        scope_id: orgId,
        model_id: effectiveModelId,
        rpm_limit: rpm,
        tpm_limit: tpm,
        max_concurrency: conc,
      })
    },
    onSuccess: () => {
      toast.success(`${entityLabel}级模型限流覆盖已保存`)
      setOvRpm('')
      setOvTpm('')
      setOvConc('')
      onError(null)
      onMutated()
    },
    onError: (err) => onError(describeError(err).message),
  })

  const deleteOverrideMutation = useMutation({
    mutationFn: (overrideId: string) =>
      riskControlApi.deleteRateLimitOverride(overrideId),
    onSuccess: () => {
      toast.success('模型限流覆盖已删除')
      onMutated()
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  return (
    <div className='token-card p-5'>
      <button
        type='button'
        className='flex w-full items-center justify-between text-left text-[13.5px] font-semibold text-[var(--text-primary)]'
        onClick={() => setOverridesOpen((prev) => !prev)}
      >
        <span className='inline-flex items-center gap-1.5'>
          {overridesOpen ? (
            <ChevronDown className='size-4' aria-hidden='true' />
          ) : (
            <ChevronRight className='size-4' aria-hidden='true' />
          )}
          <span>按模型覆盖限流</span>
        </span>
        <Badge variant='secondary' className='font-mono-tabular'>
          {overrides.length} 条
        </Badge>
      </button>

      {overridesOpen && (
        <div className='mt-4 space-y-4 border-t border-[var(--border-subtle)] pt-4'>
          <div className='grid gap-3.5 sm:grid-cols-2'>
            <div className='grid gap-1.5 sm:col-span-2'>
              <Label htmlFor='ov-model'>目标模型</Label>
              <Select
                value={effectiveModelId}
                onValueChange={setSelectedModelId}
              >
                <SelectTrigger id='ov-model' className='w-full'>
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
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='ov-rpm'>RPM（0=豁免）</Label>
              <Input
                id='ov-rpm'
                type='number'
                value={ovRpm}
                onChange={(event) => setOvRpm(event.target.value)}
                placeholder='留空继承'
                className='font-mono-tabular'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='ov-conc'>并发（0=豁免）</Label>
              <Input
                id='ov-conc'
                type='number'
                value={ovConc}
                onChange={(event) => setOvConc(event.target.value)}
                placeholder='留空继承'
                className='font-mono-tabular'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='ov-tpm'>TPM（0=豁免）</Label>
              <Input
                id='ov-tpm'
                type='number'
                value={ovTpm}
                onChange={(event) => setOvTpm(event.target.value)}
                placeholder='留空继承'
                className='font-mono-tabular'
              />
            </div>
            <div className='flex items-end justify-end'>
              <Button
                type='button'
                size='sm'
                disabled={upsertOverrideMutation.isPending}
                onClick={() => {
                  onError(null)
                  upsertOverrideMutation.mutate()
                }}
              >
                <Plus className='size-3.5' aria-hidden='true' />
                <span>保存模型覆盖</span>
              </Button>
            </div>
          </div>

          {overrides.length > 0 && (
            <div className='overflow-hidden rounded-lg border border-[var(--border-subtle)]'>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>模型</TableHead>
                    <TableHead>RPM</TableHead>
                    <TableHead>TPM</TableHead>
                    <TableHead>并发</TableHead>
                    <TableHead className='w-px text-right'>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {overrides.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell className='font-mono-tabular text-[12px] font-medium'>
                        {item.model_public_id ?? item.model_id}
                      </TableCell>
                      <TableCell className='font-mono-tabular text-[12px]'>
                        {item.rpm_limit === 0
                          ? '0 (豁免)'
                          : (item.rpm_limit ?? '继承')}
                      </TableCell>
                      <TableCell className='font-mono-tabular text-[12px]'>
                        {item.tpm_limit === 0
                          ? '0 (豁免)'
                          : (item.tpm_limit ?? '继承')}
                      </TableCell>
                      <TableCell className='font-mono-tabular text-[12px]'>
                        {item.max_concurrency === 0
                          ? '0 (豁免)'
                          : (item.max_concurrency ?? '继承')}
                      </TableCell>
                      <TableCell className='w-px text-right'>
                        <Button
                          type='button'
                          size='icon'
                          variant='ghost'
                          aria-label='删除模型覆盖'
                          onClick={() => deleteOverrideMutation.mutate(item.id)}
                          className='hover-danger-bg size-8 text-[var(--status-danger)] hover:text-[var(--status-danger)]'
                        >
                          <Trash2 className='size-3.5' aria-hidden='true' />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
