import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { catalogApi, opsApi, riskControlApi } from '@/api'
import {
  ChevronDown,
  ChevronRight,
  Plus,
  ShieldAlert,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import { type AdminOrg } from '@/api/ops'
import { describeError } from '@/lib/api-error'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { ConfirmDialog } from '@/components/confirm-dialog'

type LimitMode = 'inherit' | 'unlimited' | 'custom'

function toMode(val: number | null | undefined): LimitMode {
  if (val === 0) return 'unlimited'
  if (typeof val === 'number' && val > 0) return 'custom'
  return 'inherit'
}

function parseCidrLines(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

export function OrgRiskControlPanel({ org }: { org: AdminOrg }) {
  const queryClient = useQueryClient()
  const entityLabel = org.kind === 'TEAM' ? '组织' : '个人账户'
  const [rpmMode, setRpmMode] = useState<LimitMode>(() => toMode(org.rpm_limit))
  const [rpmCustom, setRpmCustom] = useState(
    org.rpm_limit && org.rpm_limit > 0 ? String(org.rpm_limit) : ''
  )
  const [tpmMode, setTpmMode] = useState<LimitMode>(() => toMode(org.tpm_limit))
  const [tpmCustom, setTpmCustom] = useState(
    org.tpm_limit && org.tpm_limit > 0 ? String(org.tpm_limit) : ''
  )
  const [cidrsText, setCidrsText] = useState(
    (org.allowed_ip_cidrs ?? []).join('\n')
  )
  const [enforceConsole, setEnforceConsole] = useState(
    Boolean(org.enforce_ip_allowlist_on_console)
  )
  const [allowMemberKeyCreation, setAllowMemberKeyCreation] = useState(
    org.allow_member_key_creation !== false
  )
  const [unlockOpen, setUnlockOpen] = useState(false)
  const [unlockClearCidrs, setUnlockClearCidrs] = useState(false)
  const [unlockReason, setUnlockReason] = useState('')
  const [overridesOpen, setOverridesOpen] = useState(false)
  const [selectedModelId, setSelectedModelId] = useState('')
  const [ovRpm, setOvRpm] = useState('')
  const [ovTpm, setOvTpm] = useState('')
  const [ovConc, setOvConc] = useState('')
  const [error, setError] = useState<string | null>(null)

  const modelsQuery = useQuery({
    queryKey: ['admin-models'],
    queryFn: () => catalogApi.listModels(),
  })
  const overridesQuery = useQuery({
    queryKey: ['admin-rate-limit-overrides', 'ORG', org.id],
    queryFn: () =>
      riskControlApi.listRateLimitOverrides({
        organization_id: org.id,
        scope_type: 'ORG',
      }),
  })

  const models = modelsQuery.data?.items ?? []
  const overrides = overridesQuery.data?.items ?? []
  const effectiveModelId = selectedModelId || models[0]?.id || ''

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['admin-orgs'] })
    void queryClient.invalidateQueries({
      queryKey: ['admin-org-detail', org.id],
    })
    void queryClient.invalidateQueries({
      queryKey: ['admin-rate-limit-overrides', 'ORG', org.id],
    })
  }

  const saveOrgMutation = useMutation({
    mutationFn: () => {
      const resolveLimit = (
        mode: LimitMode,
        raw: string,
        label: string
      ): number | null => {
        if (mode === 'inherit') return null
        if (mode === 'unlimited') return 0
        const n = Number(raw.trim())
        if (!Number.isInteger(n) || n < 1) {
          throw new Error(`${label} 自定义上限必须为正整数`)
        }
        return n
      }
      const nextRpm = resolveLimit(rpmMode, rpmCustom, `${entityLabel} RPM`)
      const nextTpm = resolveLimit(tpmMode, tpmCustom, `${entityLabel} TPM`)
      const cidrs = parseCidrLines(cidrsText)
      return opsApi.updateOrg(org.id, {
        rpm_limit: nextRpm,
        tpm_limit: nextTpm,
        allowed_ip_cidrs: cidrs,
        enforce_ip_allowlist_on_console: enforceConsole,
        ...(org.kind === 'TEAM'
          ? { allow_member_key_creation: allowMemberKeyCreation }
          : {}),
      })
    },
    onSuccess: () => {
      toast.success(`${entityLabel}风控与限流配置已保存并热同步至网关`)
      setError(null)
      invalidateAll()
    },
    onError: (err) => setError(describeError(err).message),
  })

  const unlockMutation = useMutation({
    mutationFn: () =>
      riskControlApi.unlockOrgIpAllowlist(org.id, {
        clear_cidrs: unlockClearCidrs,
        ...(unlockReason.trim() ? { reason: unlockReason.trim() } : {}),
      }),
    onSuccess: () => {
      toast.success(`已紧急解锁${entityLabel}控制台 IP 白名单并写入审计日志`)
      setEnforceConsole(false)
      if (unlockClearCidrs) setCidrsText('')
      setUnlockOpen(false)
      setUnlockReason('')
      setUnlockClearCidrs(false)
      invalidateAll()
    },
    onError: (err) => toast.error(describeError(err).message),
  })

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
        scope_id: org.id,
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
      setError(null)
      invalidateAll()
    },
    onError: (err) => setError(describeError(err).message),
  })

  const deleteOverrideMutation = useMutation({
    mutationFn: (overrideId: string) =>
      riskControlApi.deleteRateLimitOverride(overrideId),
    onSuccess: () => {
      toast.success('模型限流覆盖已删除')
      invalidateAll()
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  return (
    <div className='space-y-5'>
      {error && (
        <Alert variant='destructive'>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <div className='token-card space-y-4 p-5'>
        <div>
          <h3 className='text-[14px] font-semibold text-[var(--text-primary)]'>
            {entityLabel}总限流与 IP 白名单（三态继承）
          </h3>
          <p className='mt-0.5 text-[12px] text-[var(--text-muted)]'>
            配置{entityLabel}级 RPM / TPM 限流与来源 CIDR
            白名单，保存后热同步至网关。
          </p>
        </div>

        <div className='grid gap-4 sm:grid-cols-2'>
          <div className='space-y-2'>
            <Label htmlFor='org-rpm-mode'>{entityLabel} RPM 策略</Label>
            <Select
              value={rpmMode}
              onValueChange={(val) => setRpmMode(val as LimitMode)}
            >
              <SelectTrigger id='org-rpm-mode' className='w-full'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='inherit'>跟随全局默认（NULL）</SelectItem>
                <SelectItem value='unlimited'>显式不限 VIP（0）</SelectItem>
                <SelectItem value='custom'>自定义上限</SelectItem>
              </SelectContent>
            </Select>
            {rpmMode === 'custom' && (
              <Input
                type='number'
                value={rpmCustom}
                onChange={(event) => setRpmCustom(event.target.value)}
                placeholder='正整数 RPM'
                className='font-mono-tabular'
              />
            )}
          </div>
          <div className='space-y-2'>
            <Label htmlFor='org-tpm-mode'>{entityLabel} TPM 策略</Label>
            <Select
              value={tpmMode}
              onValueChange={(val) => setTpmMode(val as LimitMode)}
            >
              <SelectTrigger id='org-tpm-mode' className='w-full'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='inherit'>跟随全局默认（NULL）</SelectItem>
                <SelectItem value='unlimited'>显式不限 VIP（0）</SelectItem>
                <SelectItem value='custom'>自定义上限</SelectItem>
              </SelectContent>
            </Select>
            {tpmMode === 'custom' && (
              <Input
                type='number'
                value={tpmCustom}
                onChange={(event) => setTpmCustom(event.target.value)}
                placeholder='正整数 TPM'
                className='font-mono-tabular'
              />
            )}
          </div>
        </div>

        <div className='space-y-1.5'>
          <Label htmlFor='org-ip-cidrs'>
            {entityLabel} IP 白名单（每行或逗号分隔一条 CIDR，留空不限，最多 128
            条）
          </Label>
          <Textarea
            id='org-ip-cidrs'
            rows={3}
            className='font-mono-tabular text-[12px]'
            value={cidrsText}
            onChange={(event) => setCidrsText(event.target.value)}
            placeholder={'203.0.113.0/24\n2001:db8:1::/48'}
          />
        </div>

        <div className='token-well flex items-center justify-between gap-3 px-4 py-3'>
          <div className='space-y-0.5'>
            <Label htmlFor='org-ip-console'>同步保护开发者控制台</Label>
            <p className='text-[12px] text-[var(--text-muted)]'>
              开启后仅白名单内 IP 可访问该{entityLabel}的开发者后台接口。
            </p>
          </div>
          <Switch
            id='org-ip-console'
            checked={enforceConsole}
            onCheckedChange={setEnforceConsole}
          />
        </div>

        {org.kind === 'TEAM' && (
          <div className='token-well flex items-center justify-between gap-3 px-4 py-3'>
            <div className='space-y-0.5'>
              <Label htmlFor='org-allow-member-key-creation'>
                允许普通成员自主创建 API Key
              </Label>
              <p className='text-[12px] text-[var(--text-muted)]'>
                关闭后仅组织 OWNER 与 ADMIN 可创建新 API
                Key，普通成员无法自主签发密钥。
              </p>
            </div>
            <Switch
              id='org-allow-member-key-creation'
              checked={allowMemberKeyCreation}
              onCheckedChange={setAllowMemberKeyCreation}
            />
          </div>
        )}

        <div className='flex flex-wrap items-center justify-between gap-2 pt-1'>
          <Button
            type='button'
            variant='outline'
            size='sm'
            onClick={() => setUnlockOpen(true)}
            className='border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)] hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)] hover:opacity-90'
          >
            <ShieldAlert className='size-3.5' aria-hidden='true' />
            <span>紧急解锁控制台白名单</span>
          </Button>
          <Button
            type='button'
            size='sm'
            disabled={saveOrgMutation.isPending}
            onClick={() => {
              setError(null)
              saveOrgMutation.mutate()
            }}
          >
            {saveOrgMutation.isPending
              ? '保存中…'
              : `保存${entityLabel}风控配置`}
          </Button>
        </div>
      </div>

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
                  onChange={(e) => setOvRpm(e.target.value)}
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
                  onChange={(e) => setOvConc(e.target.value)}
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
                  onChange={(e) => setOvTpm(e.target.value)}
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
                    setError(null)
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
                            onClick={() =>
                              deleteOverrideMutation.mutate(item.id)
                            }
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

      <ConfirmDialog
        open={unlockOpen}
        onOpenChange={setUnlockOpen}
        title={`紧急解锁${entityLabel}控制台 IP 白名单`}
        desc={
          <div className='space-y-3 pt-1'>
            <p className='text-[12px]'>
              立即关闭{entityLabel}「{org.name}」的开发者控制台 IP
              白名单拦截，解除异地误锁；该操作会写入不可篡改审计日志。
            </p>
            <label className='flex cursor-pointer items-center gap-2 text-[12px] text-[var(--text-primary)]'>
              <Checkbox
                checked={unlockClearCidrs}
                onCheckedChange={(val) => setUnlockClearCidrs(Boolean(val))}
              />
              <span>同时清空 Gateway 推理 IP 白名单（allowed_ip_cidrs）</span>
            </label>
            <Input
              value={unlockReason}
              onChange={(event) => setUnlockReason(event.target.value)}
              placeholder='解锁原因（可选，如：客户异地办公紧急协助）'
              className='bg-[var(--bg-surface)] text-[var(--text-primary)]'
            />
          </div>
        }
        cancelBtnText='取消'
        confirmText='确认紧急解锁'
        destructive
        isLoading={unlockMutation.isPending}
        handleConfirm={() => unlockMutation.mutate()}
      />
    </div>
  )
}
