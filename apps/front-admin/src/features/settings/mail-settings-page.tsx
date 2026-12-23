import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Save, Send } from 'lucide-react'
import {
  type PlatformSettingsMap,
  type UpdatePlatformSettingsInput,
} from '@/api/ops'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import {
  usePlatformSettingsQuery,
  useSavePlatformSettings,
} from './settings-shared'
import { SmtpSettingsSection } from './smtp-settings-section'

function MailSettingsForm({ settings }: { settings: PlatformSettingsMap }) {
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
    },
    onError: setError,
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
      onSubmit={(event) => {
        event.preventDefault()
        setError(null)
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

      <div className='flex justify-end'>
        <Button type='submit' disabled={mutation.isPending}>
          <Save className='size-4' />
          {mutation.isPending ? '保存中…' : '保存邮件配置'}
        </Button>
      </div>
    </form>
  )
}

export function MailSettingsPage() {
  const settingsQuery = usePlatformSettingsQuery()

  return (
    <PageLayout
      title='SMTP 邮件配置'
      description='配置平台外发邮件服务器与发件人凭据，用于账号激活、密码重置、团队邀请、邮箱验证与余额告警邮件投递。'
      actions={
        <Button asChild size='sm' variant='outline'>
          <Link to='/mail-jobs'>
            <Send className='size-4' /> 查看投递日志
          </Link>
        </Button>
      }
    >
      <QueryContent query={settingsQuery}>
        {({ settings }) => (
          <MailSettingsForm
            key={JSON.stringify(settings)}
            settings={settings}
          />
        )}
      </QueryContent>
    </PageLayout>
  )
}
