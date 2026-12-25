import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { orgsApi, riskControlApi } from '@/api'
import { ConfirmDialog } from '@gateway/console-ui/chrome/confirm-dialog'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { Checkbox } from '@gateway/console-ui/ui/checkbox'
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
import { Textarea } from '@gateway/console-ui/ui/textarea'
import { ShieldAlert } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminOrg } from '@/api/orgs'
import { describeError } from '@/lib/api-error'
import { OrgModelRateOverridesSection } from './org-model-rate-overrides-section'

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
  const [error, setError] = useState<string | null>(null)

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
      return orgsApi.updateOrg(org.id, {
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

      <OrgModelRateOverridesSection
        orgId={org.id}
        entityLabel={entityLabel}
        onError={setError}
        onMutated={invalidateAll}
      />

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
