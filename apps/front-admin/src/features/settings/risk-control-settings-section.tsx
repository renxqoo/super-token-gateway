import { SectionCard } from '@gateway/console-ui/page/section-card'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'

export function RiskControlSettingsSection({
  defaultOrgRpm,
  onDefaultOrgRpmChange,
  defaultOrgTpm,
  onDefaultOrgTpmChange,
  authFailLimit,
  onAuthFailLimitChange,
  authBlockSec,
  onAuthBlockSecChange,
  ipRpmLimit,
  onIpRpmLimitChange,
  enterpriseOnboardingMode,
  onEnterpriseOnboardingModeChange,
}: {
  defaultOrgRpm: string
  onDefaultOrgRpmChange: (value: string) => void
  defaultOrgTpm: string
  onDefaultOrgTpmChange: (value: string) => void
  authFailLimit: string
  onAuthFailLimitChange: (value: string) => void
  authBlockSec: string
  onAuthBlockSecChange: (value: string) => void
  ipRpmLimit: string
  onIpRpmLimitChange: (value: string) => void
  enterpriseOnboardingMode: 'APPROVAL' | 'AUTO' | 'ADMIN_ONLY'
  onEnterpriseOnboardingModeChange: (
    value: 'APPROVAL' | 'AUTO' | 'ADMIN_ONLY'
  ) => void
}) {
  return (
    <SectionCard
      title='全局默认限流、L0 边缘 IP 防护与组织开通策略'
      description='为未单独配置限流的客户账户提供默认 RPM/TPM 天花板，配置边缘撞库拦截与开发者端组织开通准入策略。'
    >
      <div className='grid grid-cols-1 items-start gap-x-6 gap-y-5 md:grid-cols-2'>
        <div className='grid gap-1.5'>
          <Label htmlFor='st-ent-mode'>组织客户开通策略</Label>
          <Select
            value={enterpriseOnboardingMode}
            onValueChange={(v) =>
              onEnterpriseOnboardingModeChange(
                v as 'APPROVAL' | 'AUTO' | 'ADMIN_ONLY'
              )
            }
          >
            <SelectTrigger id='st-ent-mode' className='w-full'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='APPROVAL'>
                需提交申请，管理员审核通过
              </SelectItem>
              <SelectItem value='AUTO'>开发者自助申请即自动开通</SelectItem>
              <SelectItem value='ADMIN_ONLY'>
                仅平台管理员后台直接开通
              </SelectItem>
            </SelectContent>
          </Select>
          <p className='text-[12px] text-[var(--text-muted)]'>
            控制个人开发者在门户端申请升级为组织客户的审批模式。
          </p>
        </div>

        <div className='grid gap-1.5'>
          <Label htmlFor='st-ip-rpm'>
            L0 单 IP 全局突发 RPM（默认 0 关闭）
          </Label>
          <div className='relative'>
            <Input
              id='st-ip-rpm'
              type='number'
              value={ipRpmLimit}
              onChange={(event) => onIpRpmLimitChange(event.target.value)}
              className='font-mono-tabular pe-14 font-semibold'
            />
            <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
              RPM
            </span>
          </div>
          <p className='text-[12px] text-[var(--text-muted)]'>
            边缘网关单来源 IP 全局速率保护，填 0 表示关闭。
          </p>
        </div>

        <div className='grid gap-1.5'>
          <Label htmlFor='st-def-org-rpm'>默认组织 RPM（留空不限）</Label>
          <div className='relative'>
            <Input
              id='st-def-org-rpm'
              type='number'
              value={defaultOrgRpm}
              onChange={(event) => onDefaultOrgRpmChange(event.target.value)}
              placeholder='留空不限'
              className='font-mono-tabular pe-14 font-semibold'
            />
            <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
              RPM
            </span>
          </div>
        </div>

        <div className='grid gap-1.5'>
          <Label htmlFor='st-def-org-tpm'>默认组织 TPM（留空不限）</Label>
          <div className='relative'>
            <Input
              id='st-def-org-tpm'
              type='number'
              value={defaultOrgTpm}
              onChange={(event) => onDefaultOrgTpmChange(event.target.value)}
              placeholder='留空不限'
              className='font-mono-tabular pe-14 font-semibold'
            />
            <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
              TPM
            </span>
          </div>
        </div>

        <div className='grid gap-1.5'>
          <Label htmlFor='st-ip-auth-fail'>
            L0 无效 Key 撞库阈值（次/分钟，0 关闭）
          </Label>
          <div className='relative'>
            <Input
              id='st-ip-auth-fail'
              type='number'
              value={authFailLimit}
              onChange={(event) => onAuthFailLimitChange(event.target.value)}
              className='font-mono-tabular pe-18 font-semibold'
            />
            <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
              次/分钟
            </span>
          </div>
        </div>

        <div className='grid gap-1.5'>
          <Label htmlFor='st-ip-auth-block'>L0 撞库封禁时长（秒）</Label>
          <div className='relative'>
            <Input
              id='st-ip-auth-block'
              type='number'
              value={authBlockSec}
              onChange={(event) => onAuthBlockSecChange(event.target.value)}
              className='font-mono-tabular pe-12 font-semibold'
            />
            <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
              秒
            </span>
          </div>
        </div>
      </div>
    </SectionCard>
  )
}
