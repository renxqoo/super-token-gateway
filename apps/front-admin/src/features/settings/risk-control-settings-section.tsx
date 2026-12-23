import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SectionCard } from '@/components/page/section-card'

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
      title='全局默认限流、L0 边缘 IP 防护与企业开通策略'
      description='为未单独配置限流的客户账户提供默认 RPM/TPM 天花板，配置边缘撞库拦截与开发者端企业开通准入策略。'
    >
      <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-3'>
        <div className='grid gap-1.5'>
          <Label htmlFor='st-ent-mode'>企业客户开通策略</Label>
          <Select
            value={enterpriseOnboardingMode}
            onValueChange={(v) =>
              onEnterpriseOnboardingModeChange(
                v as 'APPROVAL' | 'AUTO' | 'ADMIN_ONLY'
              )
            }
          >
            <SelectTrigger id='st-ent-mode'>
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
        </div>
        <div className='grid gap-1.5'>
          <Label htmlFor='st-def-org-rpm'>默认组织 RPM（留空不限）</Label>
          <Input
            id='st-def-org-rpm'
            type='number'
            value={defaultOrgRpm}
            onChange={(event) => onDefaultOrgRpmChange(event.target.value)}
            placeholder='留空不限'
          />
        </div>
        <div className='grid gap-1.5'>
          <Label htmlFor='st-def-org-tpm'>默认组织 TPM（留空不限）</Label>
          <Input
            id='st-def-org-tpm'
            type='number'
            value={defaultOrgTpm}
            onChange={(event) => onDefaultOrgTpmChange(event.target.value)}
            placeholder='留空不限'
          />
        </div>
        <div className='grid gap-1.5'>
          <Label htmlFor='st-ip-auth-fail'>
            L0 无效 Key 撞库阈值（次/分钟，0 关闭）
          </Label>
          <Input
            id='st-ip-auth-fail'
            type='number'
            value={authFailLimit}
            onChange={(event) => onAuthFailLimitChange(event.target.value)}
          />
        </div>
        <div className='grid gap-1.5'>
          <Label htmlFor='st-ip-auth-block'>L0 撞库封禁时长（秒）</Label>
          <Input
            id='st-ip-auth-block'
            type='number'
            value={authBlockSec}
            onChange={(event) => onAuthBlockSecChange(event.target.value)}
          />
        </div>
        <div className='grid gap-1.5'>
          <Label htmlFor='st-ip-rpm'>
            L0 单 IP 全局突发 RPM（默认 0 关闭）
          </Label>
          <Input
            id='st-ip-rpm'
            type='number'
            value={ipRpmLimit}
            onChange={(event) => onIpRpmLimitChange(event.target.value)}
          />
        </div>
      </div>
    </SectionCard>
  )
}
