import { useState } from 'react'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import { Switch } from '@gateway/console-ui/ui/switch'
import { Eye, EyeOff } from 'lucide-react'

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
  const [showPass, setShowPass] = useState(false)
  return (
    <SectionCard
      title='SMTP 服务器与发件人凭据'
      description='配置客户告警邮件与通知投递所用的 SMTP 服务器凭据；密码采用信封加密存储，留空表示保持原密码不变。'
      actions={
        smtpPassConfigured ? (
          <Badge variant='success' className='gap-1.5'>
            <span
              aria-hidden='true'
              className='size-1.5 rounded-full bg-[var(--status-success)]'
            />
            <span>已配置 SMTP 密码</span>
          </Badge>
        ) : (
          <Badge variant='outline'>未配置 SMTP 密码</Badge>
        )
      }
    >
      <div className='space-y-5'>
        <div className='grid grid-cols-1 gap-4 md:grid-cols-2'>
          <div className='token-well flex items-center justify-between gap-3 px-4 py-3'>
            <div className='space-y-0.5'>
              <Label htmlFor='st-smtp-enabled'>启用 SMTP 邮件投递</Label>
              <p className='text-[12px] text-[var(--text-muted)]'>
                开启后 Worker 自动外发待投递任务。
              </p>
            </div>
            <Switch
              id='st-smtp-enabled'
              checked={smtpEnabled}
              onCheckedChange={onSmtpEnabledChange}
            />
          </div>
          <div className='token-well flex items-center justify-between gap-3 px-4 py-3'>
            <div className='space-y-0.5'>
              <Label htmlFor='st-smtp-secure'>启用 TLS / SSL 加密连接</Label>
              <p className='text-[12px] text-[var(--text-muted)]'>
                465 端口通常开启，587 端口使用 STARTTLS 可关闭。
              </p>
            </div>
            <Switch
              id='st-smtp-secure'
              checked={smtpSecure}
              onCheckedChange={onSmtpSecureChange}
            />
          </div>
        </div>

        <div className='grid grid-cols-1 items-start gap-x-6 gap-y-5 md:grid-cols-2'>
          <div className='grid gap-1.5'>
            <Label htmlFor='st-smtp-host'>SMTP 主机</Label>
            <Input
              id='st-smtp-host'
              value={smtpHost}
              onChange={(event) => onSmtpHostChange(event.target.value)}
              placeholder='smtp.example.com'
              className='font-mono-tabular'
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='st-smtp-port'>SMTP 端口</Label>
            <Input
              id='st-smtp-port'
              type='number'
              value={smtpPort}
              onChange={(event) => onSmtpPortChange(event.target.value)}
              placeholder='587'
              className='font-mono-tabular'
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='st-smtp-from'>发件人地址</Label>
            <Input
              id='st-smtp-from'
              value={smtpFrom}
              onChange={(event) => onSmtpFromChange(event.target.value)}
              placeholder='alerts@example.com'
              className='font-mono-tabular'
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='st-smtp-user'>SMTP 用户名</Label>
            <Input
              id='st-smtp-user'
              autoComplete='off'
              value={smtpUser}
              onChange={(event) => onSmtpUserChange(event.target.value)}
              className='font-mono-tabular'
            />
          </div>
          <div className='grid gap-1.5 md:col-span-2'>
            <Label htmlFor='st-smtp-pass'>SMTP 密码（留空保持不变）</Label>
            <div className='relative'>
              <Input
                id='st-smtp-pass'
                type={showPass ? 'text' : 'password'}
                autoComplete='new-password'
                spellCheck={false}
                value={smtpPass}
                disabled={clearSmtpPass}
                onChange={(event) => onSmtpPassChange(event.target.value)}
                placeholder={
                  smtpPassConfigured
                    ? '已加密保存，如需替换请输入新密码'
                    : '输入 SMTP 密码'
                }
                className='pe-10'
              />
              <button
                type='button'
                disabled={clearSmtpPass}
                aria-label='显示或隐藏 SMTP 密码'
                onClick={() => setShowPass((prev) => !prev)}
                className='hover-surface-muted absolute inset-e-1.5 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-40'
              >
                {showPass ? (
                  <EyeOff className='size-4' aria-hidden='true' />
                ) : (
                  <Eye className='size-4' aria-hidden='true' />
                )}
              </button>
            </div>
          </div>
        </div>

        {smtpPassConfigured && (
          <div className='flex items-center justify-between gap-3 rounded-xl border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)]/45 px-4 py-3'>
            <div className='space-y-0.5'>
              <Label
                htmlFor='st-smtp-clear'
                className='text-[var(--status-danger)]'
              >
                清除已保存的 SMTP 密码
              </Label>
              <p className='text-[12px] text-[var(--text-muted)]'>
                开启并保存后将清空信封加密凭据，无认证服务器除外。
              </p>
            </div>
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
