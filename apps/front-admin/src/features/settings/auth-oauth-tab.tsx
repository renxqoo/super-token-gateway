import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  systemSettingsApi,
  type AdminSystemSetting,
  type TestSystemSettingResult,
} from '@/api/system-settings'
import { describeError } from '@/lib/api-error'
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
import { IntegrationCard } from './integration-card'
import { SecretField, type SecretDraftValue } from './secret-field'

type Props = {
  settingsByKey: Map<string, AdminSystemSetting>
}

function AuthPolicyCard({ setting }: { setting: AdminSystemSetting }) {
  const qc = useQueryClient()
  const cfg = setting.config
  const [passwordLogin, setPasswordLogin] = useState(
    Boolean(cfg.password_login_enabled ?? true)
  )
  const [regMode, setRegMode] = useState(
    String(cfg.public_registration_mode ?? 'invite_only')
  )
  const [passwordReset, setPasswordReset] = useState(
    Boolean(cfg.password_reset_enabled ?? true)
  )
  const [autoLink, setAutoLink] = useState(
    Boolean(cfg.auto_link_verified_email ?? false)
  )
  const [err, setErr] = useState<string | null>(null)

  const saveMutation = useMutation({
    mutationFn: () =>
      systemSettingsApi.save('auth', 'policy', {
        enabled: true,
        config: {
          password_login_enabled: passwordLogin,
          public_registration_mode: regMode,
          password_reset_enabled: passwordReset,
          auto_link_verified_email: autoLink,
        },
        expected_version: setting.version,
      }),
    onSuccess: () => {
      setErr(null)
      toast.success('认证策略已保存')
      void qc.invalidateQueries({ queryKey: ['system-settings'] })
    },
    onError: (e) => setErr(describeError(e).message),
  })

  return (
    <IntegrationCard
      setting={setting}
      enabled={true}
      showMasterSwitch={false}
      saving={saveMutation.isPending}
      onSave={() => saveMutation.mutate()}
      errorMessage={err}
    >
      <div className='grid gap-4 sm:grid-cols-2'>
        <div className='flex items-center justify-between rounded-md border p-3'>
          <div>
            <Label className='text-sm'>邮箱 / 用户名密码登录</Label>
            <p className='text-xs text-muted-foreground'>
              至少需保留密码或一个 OAuth 登录方式
            </p>
          </div>
          <Switch checked={passwordLogin} onCheckedChange={setPasswordLogin} />
        </div>

        <div className='flex items-center justify-between rounded-md border p-3'>
          <div>
            <Label className='text-sm'>自助找回密码</Label>
            <p className='text-xs text-muted-foreground'>
              需启用邮件通道后生效
            </p>
          </div>
          <Switch checked={passwordReset} onCheckedChange={setPasswordReset} />
        </div>

        <div className='flex items-center justify-between rounded-md border p-3'>
          <div>
            <Label className='text-sm'>OAuth 已验证邮箱自动关联</Label>
            <p className='text-xs text-muted-foreground'>
              同邮箱登录时自动绑定到现有账号
            </p>
          </div>
          <Switch checked={autoLink} onCheckedChange={setAutoLink} />
        </div>

        <div className='space-y-1.5 rounded-md border p-3'>
          <Label htmlFor='reg-mode'>公开注册模式</Label>
          <Select value={regMode} onValueChange={setRegMode}>
            <SelectTrigger id='reg-mode'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='closed'>关闭公开注册 (closed)</SelectItem>
              <SelectItem value='invite_only'>
                仅限邀请 (invite_only)
              </SelectItem>
              <SelectItem value='open'>开放注册 (open)</SelectItem>
              <SelectItem value='email_verified'>
                邮箱验证码注册 (email_verified)
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
    </IntegrationCard>
  )
}

function TurnstileCard({ setting }: { setting: AdminSystemSetting }) {
  const qc = useQueryClient()
  const [enabled, setEnabled] = useState(setting.enabled)
  const [siteKey, setSiteKey] = useState(String(setting.config.site_key ?? ''))
  const [secretKey, setSecretKey] = useState<SecretDraftValue>(undefined)
  const [protectLogin, setProtectLogin] = useState(
    Boolean(setting.config.protect_login ?? true)
  )
  const [protectRegister, setProtectRegister] = useState(
    Boolean(setting.config.protect_register ?? true)
  )
  const [protectReset, setProtectReset] = useState(
    Boolean(setting.config.protect_password_reset ?? true)
  )
  const [err, setErr] = useState<string | null>(null)
  const [testResult, setTestResult] = useState<TestSystemSettingResult | null>(
    null
  )

  const buildPayload = () => ({
    enabled,
    config: {
      site_key: siteKey.trim(),
      protect_login: protectLogin,
      protect_register: protectRegister,
      protect_password_reset: protectReset,
    },
    ...(secretKey !== undefined ? { secrets: { secret_key: secretKey } } : {}),
  })

  const saveMutation = useMutation({
    mutationFn: () =>
      systemSettingsApi.save('auth', 'turnstile', {
        ...buildPayload(),
        expected_version: setting.version,
      }),
    onSuccess: () => {
      setErr(null)
      setSecretKey(undefined)
      toast.success('Turnstile 配置已保存')
      void qc.invalidateQueries({ queryKey: ['system-settings'] })
    },
    onError: (e) => setErr(describeError(e).message),
  })

  const testMutation = useMutation({
    mutationFn: () =>
      systemSettingsApi.test('auth', 'turnstile', buildPayload()),
    onSuccess: (res) => setTestResult(res.data),
    onError: (e) => setErr(describeError(e).message),
  })

  return (
    <IntegrationCard
      setting={setting}
      enabled={enabled}
      onEnabledChange={setEnabled}
      saving={saveMutation.isPending}
      testing={testMutation.isPending}
      onSave={() => saveMutation.mutate()}
      onTest={() => testMutation.mutate()}
      testResult={testResult}
      errorMessage={err}
    >
      <div className='grid gap-4 sm:grid-cols-2'>
        <div className='space-y-1.5'>
          <Label htmlFor='ts-site-key'>Site Key</Label>
          <Input
            id='ts-site-key'
            value={siteKey}
            onChange={(e) => setSiteKey(e.target.value)}
            placeholder='0x4AAAAAA...'
            className='font-mono text-xs'
          />
        </div>
        <SecretField
          id='ts-secret-key'
          label='Secret Key'
          mask={setting.secrets.secret_key}
          value={secretKey}
          onChange={setSecretKey}
          placeholder='0x4AAAAAA...'
        />
      </div>
      <div className='grid gap-3 sm:grid-cols-3'>
        <label className='flex items-center justify-between rounded-md border p-2.5 text-sm'>
          <span>保护登录</span>
          <Switch checked={protectLogin} onCheckedChange={setProtectLogin} />
        </label>
        <label className='flex items-center justify-between rounded-md border p-2.5 text-sm'>
          <span>保护注册</span>
          <Switch
            checked={protectRegister}
            onCheckedChange={setProtectRegister}
          />
        </label>
        <label className='flex items-center justify-between rounded-md border p-2.5 text-sm'>
          <span>保护找回密码</span>
          <Switch checked={protectReset} onCheckedChange={setProtectReset} />
        </label>
      </div>
    </IntegrationCard>
  )
}

function OAuthProviderCard({
  setting,
  provider,
}: {
  setting: AdminSystemSetting
  provider: 'github' | 'google'
}) {
  const qc = useQueryClient()
  const [enabled, setEnabled] = useState(setting.enabled)
  const [clientId, setClientId] = useState(
    String(setting.config.client_id ?? '')
  )
  const [clientSecret, setClientSecret] = useState<SecretDraftValue>(undefined)
  const [allowSignUp, setAllowSignUp] = useState(
    Boolean(setting.config.allow_sign_up ?? true)
  )
  const [extraField, setExtraField] = useState(
    provider === 'github'
      ? String(setting.config.scopes ?? 'read:user user:email')
      : String(setting.config.hosted_domain ?? '')
  )
  const [err, setErr] = useState<string | null>(null)
  const [testResult, setTestResult] = useState<TestSystemSettingResult | null>(
    null
  )

  const buildPayload = () => ({
    enabled,
    config:
      provider === 'github'
        ? {
            client_id: clientId.trim(),
            allow_sign_up: allowSignUp,
            scopes: extraField.trim() || 'read:user user:email',
          }
        : {
            client_id: clientId.trim(),
            allow_sign_up: allowSignUp,
            hosted_domain: extraField.trim(),
          },
    ...(clientSecret !== undefined
      ? { secrets: { client_secret: clientSecret } }
      : {}),
  })

  const saveMutation = useMutation({
    mutationFn: () =>
      systemSettingsApi.save('oauth', provider, {
        ...buildPayload(),
        expected_version: setting.version,
      }),
    onSuccess: () => {
      setErr(null)
      setClientSecret(undefined)
      toast.success(`${setting.title} 已保存`)
      void qc.invalidateQueries({ queryKey: ['system-settings'] })
    },
    onError: (e) => setErr(describeError(e).message),
  })

  const testMutation = useMutation({
    mutationFn: () => systemSettingsApi.test('oauth', provider, buildPayload()),
    onSuccess: (res) => setTestResult(res.data),
    onError: (e) => setErr(describeError(e).message),
  })

  return (
    <IntegrationCard
      setting={setting}
      enabled={enabled}
      onEnabledChange={setEnabled}
      endpointLabel='OAuth 回调路径 (配置到第三方平台)'
      endpointPath={setting.callback_path ?? `/oauth/${provider}`}
      saving={saveMutation.isPending}
      testing={testMutation.isPending}
      onSave={() => saveMutation.mutate()}
      onTest={() => testMutation.mutate()}
      testResult={testResult}
      errorMessage={err}
    >
      <div className='grid gap-4 sm:grid-cols-2'>
        <div className='space-y-1.5'>
          <Label htmlFor={`oauth-${provider}-id`}>Client ID / App ID</Label>
          <Input
            id={`oauth-${provider}-id`}
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder={
              provider === 'github'
                ? 'Ov23li...'
                : '1234567890-xxxx.apps.googleusercontent.com'
            }
            className='font-mono text-xs'
          />
        </div>
        <SecretField
          id={`oauth-${provider}-secret`}
          label='Client Secret'
          mask={setting.secrets.client_secret}
          value={clientSecret}
          onChange={setClientSecret}
        />
        <div className='space-y-1.5'>
          <Label htmlFor={`oauth-${provider}-extra`}>
            {provider === 'github' ? 'Scopes' : 'Hosted Domain (可选限制域名)'}
          </Label>
          <Input
            id={`oauth-${provider}-extra`}
            value={extraField}
            onChange={(e) => setExtraField(e.target.value)}
            placeholder={
              provider === 'github' ? 'read:user user:email' : '留空不限制域名'
            }
            className='font-mono text-xs'
          />
        </div>
        <div className='flex items-center justify-between rounded-md border p-3'>
          <div>
            <Label className='text-sm'>允许新用户注册</Label>
            <p className='text-xs text-muted-foreground'>
              关闭后仅允许已存在账号登录
            </p>
          </div>
          <Switch checked={allowSignUp} onCheckedChange={setAllowSignUp} />
        </div>
      </div>
    </IntegrationCard>
  )
}

export function AuthOAuthTab({ settingsByKey }: Props) {
  const authPolicy = settingsByKey.get('auth/policy')
  const turnstile = settingsByKey.get('auth/turnstile')
  const github = settingsByKey.get('oauth/github')
  const google = settingsByKey.get('oauth/google')

  return (
    <div className='space-y-6'>
      {authPolicy && (
        <AuthPolicyCard
          key={`auth-policy-${authPolicy.version}`}
          setting={authPolicy}
        />
      )}
      {github && (
        <OAuthProviderCard
          key={`oauth-github-${github.version}`}
          setting={github}
          provider='github'
        />
      )}
      {google && (
        <OAuthProviderCard
          key={`oauth-google-${google.version}`}
          setting={google}
          provider='google'
        />
      )}
      {turnstile && (
        <TurnstileCard
          key={`turnstile-${turnstile.version}`}
          setting={turnstile}
        />
      )}
    </div>
  )
}
