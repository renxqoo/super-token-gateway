import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { ArrowUpRight, MailCheck, Save, Send } from 'lucide-react'
import {
  type PlatformSettingsMap,
  type UpdatePlatformSettingsInput,
} from '@/api/ops'
import { PageLayout } from '@/components/page/page-layout'
import {
  usePlatformSettingsQuery,
  useSavePlatformSettings,
} from './settings-shared'
import { SmtpSettingsSection } from './smtp-settings-section'

const MAIL_FORM_ID = 'settings-mail-form'

function MailSettingsForm({
  settings,
  onPendingChange,
}: {
  settings: PlatformSettingsMap
  onPendingChange: (pending: boolean) => void
}) {
  const [smtpEnabled, setSmtpEnabled] = useState(Boolean(settings.smtp_enabled))
  const [smtpHost, setSmtpHost] = useState(
    typeof settings.smtp_host === 'string' ? settings.smtp_host : ''
  )
  const [smtpPort, setSmtpPort] = useState(
    typeof settings.smtp_port === 'number' ? String(settings.smtp_port) : '587'
  )
  const [smtpUser, setSmtpUser] = useState(
    typeof settings.smtp_user === 'string' ? settings.smtp_user : ''
  )
  const [smtpPass, setSmtpPass] = useState('')
  const [clearSmtpPass, setClearSmtpPass] = useState(false)
  const [smtpFrom, setSmtpFrom] = useState(
    typeof settings.smtp_from === 'string' ? settings.smtp_from : ''
  )
  const [smtpSecure, setSmtpSecure] = useState(Boolean(settings.smtp_secure))
  const [error, setError] = useState<string | null>(null)

  const smtpPassConfigured = Boolean(settings.smtp_pass_configured)

  const mutation = useSavePlatformSettings({
    successMessage: 'SMTP 邮件配置已保存',
    onSuccess: () => {
      setSmtpPass('')
      setClearSmtpPass(false)
      setError(null)
      onPendingChange(false)
    },
    onError: (msg) => {
      setError(msg)
      onPendingChange(false)
    },
  })

  function buildPayload(): UpdatePlatformSettingsInput {
    let parsedSmtpPort: number | null = null
    if (smtpPort.trim()) {
      const portNum = Number(smtpPort.trim())
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65_535) {
        throw new Error('SMTP 端口必须为 1–65535 整数')
      }
      parsedSmtpPort = portNum
    }

    const payload: UpdatePlatformSettingsInput = {
      smtp_enabled: smtpEnabled,
      smtp_host: smtpHost.trim() ? smtpHost.trim() : null,
      smtp_port: parsedSmtpPort,
      smtp_user: smtpUser.trim() ? smtpUser.trim() : null,
      smtp_from: smtpFrom.trim() ? smtpFrom.trim() : null,
      smtp_secure: smtpSecure,
    }
    if (clearSmtpPass) {
      payload.smtp_pass = null
    } else if (smtpPass.length > 0) {
      payload.smtp_pass = smtpPass
    }
    return payload
  }

  return (
    <form
      id={MAIL_FORM_ID}
      onSubmit={(event) => {
        event.preventDefault()
        setError(null)
        onPendingChange(true)
        mutation.mutate(buildPayload)
      }}
      className='space-y-6'
    >
      {error && (
        <Alert variant='destructive'>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <SmtpSettingsSection
        smtpPassConfigured={smtpPassConfigured}
        smtpEnabled={smtpEnabled}
        onSmtpEnabledChange={setSmtpEnabled}
        smtpSecure={smtpSecure}
        onSmtpSecureChange={setSmtpSecure}
        smtpHost={smtpHost}
        onSmtpHostChange={setSmtpHost}
        smtpPort={smtpPort}
        onSmtpPortChange={setSmtpPort}
        smtpFrom={smtpFrom}
        onSmtpFromChange={setSmtpFrom}
        smtpUser={smtpUser}
        onSmtpUserChange={setSmtpUser}
        smtpPass={smtpPass}
        onSmtpPassChange={setSmtpPass}
        clearSmtpPass={clearSmtpPass}
        onClearSmtpPassChange={setClearSmtpPass}
      />

      <div className='token-well flex flex-wrap items-center justify-between gap-4 p-5'>
        <div className='flex items-start gap-3.5'>
          <div className='flex size-10 shrink-0 items-center justify-center rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand-primary)]'>
            <MailCheck className='size-5' aria-hidden='true' />
          </div>
          <div className='space-y-1'>
            <div className='text-[14px] font-semibold text-[var(--text-primary)]'>
              邮件投递日志与失败重试
            </div>
            <p className='text-[12.5px] text-[var(--text-muted)]'>
              账号激活、密码重置、组织邀请与余额告警的外发状态及失败重试记录已独立收纳于「观测与风控
              / 邮件投递日志」。
            </p>
          </div>
        </div>
        <Button asChild variant='outline' size='sm'>
          <Link to='/mail-jobs'>
            <span>前往邮件投递日志</span>
            <ArrowUpRight className='size-3.5' aria-hidden='true' />
          </Link>
        </Button>
      </div>
    </form>
  )
}

export function MailSettingsPage() {
  const settingsQuery = usePlatformSettingsQuery()
  const [saving, setSaving] = useState(false)

  return (
    <PageLayout
      title='SMTP 邮件配置'
      description='配置平台外发邮件服务器与发件人凭据，用于账号激活、密码重置、组织邀请、邮箱验证与余额告警邮件投递。'
      actions={
        <div className='flex flex-col items-end gap-1'>
          <div className='flex items-center gap-2'>
            <Button asChild variant='outline'>
              <Link to='/mail-jobs'>
                <Send className='size-4' aria-hidden='true' />
                <span>查看投递日志</span>
              </Link>
            </Button>
            <Button
              type='submit'
              form={MAIL_FORM_ID}
              disabled={!settingsQuery.data || saving}
            >
              <Save className='size-4' aria-hidden='true' />
              <span>{saving ? '保存中…' : '保存邮件配置'}</span>
            </Button>
          </div>
          <span className='text-[11.5px] text-[var(--text-muted)]'>
            保存后自动刷新网关 Epoch
          </span>
        </div>
      }
    >
      <QueryContent query={settingsQuery}>
        {({ settings }) => (
          <MailSettingsForm
            key={JSON.stringify(settings)}
            settings={settings}
            onPendingChange={setSaving}
          />
        )}
      </QueryContent>
    </PageLayout>
  )
}
