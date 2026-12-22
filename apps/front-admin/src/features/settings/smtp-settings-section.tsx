import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { SectionCard } from '@/components/page/section-card'

type SmtpSettingsSectionProps = {
  smtpPassConfigured: boolean
  smtpEnabled: boolean
  onSmtpEnabledChange: (value: boolean) => void
  smtpSecure: boolean
  onSmtpSecureChange: (value: boolean) => void
  smtpHost: string
  onSmtpHostChange: (value: string) => void
  smtpPort: string
  onSmtpPortChange: (value: string) => void
  smtpFrom: string
  onSmtpFromChange: (value: string) => void
  smtpUser: string
  onSmtpUserChange: (value: string) => void
  smtpPass: string
  onSmtpPassChange: (value: string) => void
  clearSmtpPass: boolean
  onClearSmtpPassChange: (value: boolean) => void
}

export function SmtpSettingsSection({
  smtpPassConfigured,
  smtpEnabled,
  onSmtpEnabledChange,
  smtpSecure,
  onSmtpSecureChange,
  smtpHost,
  onSmtpHostChange,
  smtpPort,
  onSmtpPortChange,
  smtpFrom,
  onSmtpFromChange,
  smtpUser,
  onSmtpUserChange,
  smtpPass,
  onSmtpPassChange,
  clearSmtpPass,
  onClearSmtpPassChange,
}: SmtpSettingsSectionProps) {
  return (
    <SectionCard
      title='SMTP 邮件配置'
      description='配置客户告警邮件与通知投递所用的 SMTP 服务器凭据；密码采用信封加密存储，留空表示保持原密码不变。'
      actions={
        smtpPassConfigured ? (
          <Badge variant='secondary'>已配置 SMTP 密码</Badge>
        ) : (
          <Badge variant='outline'>未配置 SMTP 密码</Badge>
        )
      }
    >
      <div className='space-y-4'>
        <div className='grid gap-4 sm:grid-cols-2'>
          <div className='flex items-center justify-between rounded-md border px-3 py-2'>
            <Label htmlFor='st-smtp-enabled'>启用 SMTP 邮件投递</Label>
            <Switch
              id='st-smtp-enabled'
              checked={smtpEnabled}
              onCheckedChange={onSmtpEnabledChange}
            />
          </div>
          <div className='flex items-center justify-between rounded-md border px-3 py-2'>
            <Label htmlFor='st-smtp-secure'>
              启用 TLS / SSL（smtp_secure）
            </Label>
            <Switch
              id='st-smtp-secure'
              checked={smtpSecure}
              onCheckedChange={onSmtpSecureChange}
            />
          </div>
        </div>
        <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-3'>
          <div className='grid gap-1.5'>
            <Label htmlFor='st-smtp-host'>SMTP 主机（smtp_host）</Label>
            <Input
              id='st-smtp-host'
              value={smtpHost}
              onChange={(event) => onSmtpHostChange(event.target.value)}
              placeholder='smtp.example.com'
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='st-smtp-port'>SMTP 端口（smtp_port）</Label>
            <Input
              id='st-smtp-port'
              type='number'
              value={smtpPort}
              onChange={(event) => onSmtpPortChange(event.target.value)}
              placeholder='587'
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='st-smtp-from'>发件人地址（smtp_from）</Label>
            <Input
              id='st-smtp-from'
              value={smtpFrom}
              onChange={(event) => onSmtpFromChange(event.target.value)}
              placeholder='alerts@example.com'
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='st-smtp-user'>SMTP 用户名（smtp_user）</Label>
            <Input
              id='st-smtp-user'
              value={smtpUser}
              onChange={(event) => onSmtpUserChange(event.target.value)}
            />
          </div>
          <div className='grid gap-1.5 sm:col-span-2'>
            <Label htmlFor='st-smtp-pass'>
              SMTP 密码（smtp_pass，留空保持不变）
            </Label>
            <Input
              id='st-smtp-pass'
              type='password'
              value={smtpPass}
              disabled={clearSmtpPass}
              onChange={(event) => onSmtpPassChange(event.target.value)}
              placeholder={
                smtpPassConfigured
                  ? '已加密保存，如需替换请输入新密码'
                  : '输入 SMTP 密码'
              }
            />
          </div>
        </div>
        {smtpPassConfigured && (
          <div className='flex items-center justify-between rounded-md border px-3 py-2'>
            <Label htmlFor='st-smtp-clear'>清除已保存的 SMTP 密码</Label>
            <Switch
              id='st-smtp-clear'
              checked={clearSmtpPass}
              onCheckedChange={onClearSmtpPassChange}
            />
          </div>
        )}
      </div>
    </SectionCard>
  )
}
