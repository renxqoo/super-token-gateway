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
import { IntegrationCard } from './integration-card'
import { SecretField, type SecretDraftValue } from './secret-field'

type Props = {
  settingsByKey: Map<string, AdminSystemSetting>
}

function MailProviderCard({ setting }: { setting: AdminSystemSetting }) {
  const qc = useQueryClient()
  const [enabled, setEnabled] = useState(setting.enabled)
  const [endpointUrl, setEndpointUrl] = useState(
    String(setting.config.endpoint_url ?? '')
  )
  const [fromAddress, setFromAddress] = useState(
    String(setting.config.from_address ?? '')
  )
  const [portalUrl, setPortalUrl] = useState(
    String(setting.config.portal_url ?? '')
  )
  const [hourlyLimit, setHourlyLimit] = useState(
    String(setting.config.invite_hourly_limit ?? 1000)
  )
  const [apiToken, setApiToken] = useState<SecretDraftValue>(undefined)
  const [err, setErr] = useState<string | null>(null)
  const [testResult, setTestResult] = useState<TestSystemSettingResult | null>(
    null
  )

  const buildPayload = () => ({
    enabled,
    config: {
      driver: 'http',
      endpoint_url: endpointUrl.trim(),
      from_address: fromAddress.trim(),
      portal_url: portalUrl.trim(),
      invite_hourly_limit: Number(hourlyLimit) || 1000,
    },
    ...(apiToken !== undefined ? { secrets: { api_token: apiToken } } : {}),
  })

  const saveMutation = useMutation({
    mutationFn: () =>
      systemSettingsApi.save('mail', 'provider', {
        ...buildPayload(),
        expected_version: setting.version,
      }),
    onSuccess: () => {
      setErr(null)
      setApiToken(undefined)
      toast.success('邮件服务配置已保存')
      void qc.invalidateQueries({ queryKey: ['system-settings'] })
    },
    onError: (e) => setErr(describeError(e).message),
  })

  const testMutation = useMutation({
    mutationFn: () =>
      systemSettingsApi.test('mail', 'provider', buildPayload()),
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
          <Label htmlFor='mail-endpoint'>HTTP 邮件网关地址</Label>
          <Input
            id='mail-endpoint'
            value={endpointUrl}
            onChange={(e) => setEndpointUrl(e.target.value)}
            placeholder='https://api.resend.com/emails'
            className='font-mono text-xs'
          />
        </div>
        <div className='space-y-1.5'>
          <Label htmlFor='mail-from'>发件人地址</Label>
          <Input
            id='mail-from'
            value={fromAddress}
            onChange={(e) => setFromAddress(e.target.value)}
            placeholder='no-reply@oneaster.com'
          />
        </div>
        <div className='space-y-1.5'>
          <Label htmlFor='mail-portal'>前台门户地址 (用于激活/邀请链接)</Label>
          <Input
            id='mail-portal'
            value={portalUrl}
            onChange={(e) => setPortalUrl(e.target.value)}
            placeholder='https://portal.oneaster.com'
            className='font-mono text-xs'
          />
        </div>
        <div className='space-y-1.5'>
          <Label htmlFor='mail-limit'>每小时邀请邮件上限</Label>
          <Input
            id='mail-limit'
            type='number'
            min={1}
            value={hourlyLimit}
            onChange={(e) => setHourlyLimit(e.target.value)}
          />
        </div>
        <div className='sm:col-span-2'>
          <SecretField
            id='mail-token'
            label='API Token'
            mask={setting.secrets.api_token}
            value={apiToken}
            onChange={setApiToken}
          />
        </div>
      </div>
    </IntegrationCard>
  )
}

function SupportPolicyCard({ setting }: { setting: AdminSystemSetting }) {
  const qc = useQueryClient()
  const [enabled, setEnabled] = useState(setting.enabled)
  const [maxBytes, setMaxBytes] = useState(
    String(setting.config.max_attachment_bytes ?? 5_242_880)
  )
  const [mimes, setMimes] = useState(
    Array.isArray(setting.config.allowed_mime_types)
      ? setting.config.allowed_mime_types.join(', ')
      : 'image/png, image/jpeg, image/webp, application/pdf, text/plain'
  )
  const [err, setErr] = useState<string | null>(null)

  const saveMutation = useMutation({
    mutationFn: () =>
      systemSettingsApi.save('support', 'policy', {
        enabled,
        config: {
          max_attachment_bytes: Number(maxBytes) || 5_242_880,
          allowed_mime_types: mimes
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          categories: Array.isArray(setting.config.categories)
            ? setting.config.categories
            : ['billing', 'technical', 'account', 'enterprise', 'other'],
        },
        expected_version: setting.version,
      }),
    onSuccess: () => {
      setErr(null)
      toast.success('工单策略已保存')
      void qc.invalidateQueries({ queryKey: ['system-settings'] })
    },
    onError: (e) => setErr(describeError(e).message),
  })

  return (
    <IntegrationCard
      setting={setting}
      enabled={enabled}
      onEnabledChange={setEnabled}
      saving={saveMutation.isPending}
      onSave={() => saveMutation.mutate()}
      errorMessage={err}
    >
      <div className='grid gap-4 sm:grid-cols-2'>
        <div className='space-y-1.5'>
          <Label htmlFor='support-max-bytes'>单附件大小上限 (Bytes)</Label>
          <Input
            id='support-max-bytes'
            type='number'
            min={65536}
            max={5242880}
            value={maxBytes}
            onChange={(e) => setMaxBytes(e.target.value)}
          />
        </div>
        <div className='space-y-1.5'>
          <Label htmlFor='support-mimes'>允许的 MIME 类型 (逗号分隔)</Label>
          <Input
            id='support-mimes'
            value={mimes}
            onChange={(e) => setMimes(e.target.value)}
            className='font-mono text-xs'
          />
        </div>
      </div>
    </IntegrationCard>
  )
}

function StorageObjectCard({ setting }: { setting: AdminSystemSetting }) {
  const qc = useQueryClient()
  const [driver, setDriver] = useState<'local' | 's3'>(
    setting.config.driver === 's3' ? 's3' : 'local'
  )
  const [localDir, setLocalDir] = useState(
    String(setting.config.local_dir ?? '.local/console-storage')
  )
  const [endpoint, setEndpoint] = useState(
    String(setting.config.endpoint ?? '')
  )
  const [region, setRegion] = useState(String(setting.config.region ?? 'auto'))
  const [bucket, setBucket] = useState(String(setting.config.bucket ?? ''))
  const [accessKeyId, setAccessKeyId] = useState<SecretDraftValue>(undefined)
  const [secretAccessKey, setSecretAccessKey] =
    useState<SecretDraftValue>(undefined)
  const [err, setErr] = useState<string | null>(null)

  const saveMutation = useMutation({
    mutationFn: () => {
      const secrets: Record<string, string | null | undefined> = {}
      if (accessKeyId !== undefined) secrets.access_key_id = accessKeyId
      if (secretAccessKey !== undefined)
        secrets.secret_access_key = secretAccessKey
      return systemSettingsApi.save('storage', 'object', {
        enabled: true,
        config: {
          driver,
          local_dir: localDir.trim() || '.local/console-storage',
          endpoint: endpoint.trim(),
          region: region.trim() || 'auto',
          bucket: bucket.trim(),
        },
        ...(Object.keys(secrets).length > 0 ? { secrets } : {}),
        expected_version: setting.version,
      })
    },
    onSuccess: () => {
      setErr(null)
      setAccessKeyId(undefined)
      setSecretAccessKey(undefined)
      toast.success('对象存储配置已保存')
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
        <div className='space-y-1.5'>
          <Label htmlFor='storage-driver'>存储驱动</Label>
          <Select
            value={driver}
            onValueChange={(v) => setDriver(v === 's3' ? 's3' : 'local')}
          >
            <SelectTrigger id='storage-driver'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='local'>本地文件系统 (local)</SelectItem>
              <SelectItem value='s3'>S3 / Cloudflare R2 / OSS (s3)</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {driver === 'local' ? (
          <div className='space-y-1.5'>
            <Label htmlFor='storage-local-dir'>本地存储目录</Label>
            <Input
              id='storage-local-dir'
              value={localDir}
              onChange={(e) => setLocalDir(e.target.value)}
              className='font-mono text-xs'
            />
          </div>
        ) : (
          <>
            <div className='space-y-1.5'>
              <Label htmlFor='storage-endpoint'>S3 Endpoint</Label>
              <Input
                id='storage-endpoint'
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
                placeholder='https://<account>.r2.cloudflarestorage.com'
                className='font-mono text-xs'
              />
            </div>
            <div className='space-y-1.5'>
              <Label htmlFor='storage-bucket'>Bucket 名称</Label>
              <Input
                id='storage-bucket'
                value={bucket}
                onChange={(e) => setBucket(e.target.value)}
                className='font-mono text-xs'
              />
            </div>
            <div className='space-y-1.5'>
              <Label htmlFor='storage-region'>Region</Label>
              <Input
                id='storage-region'
                value={region}
                onChange={(e) => setRegion(e.target.value)}
                placeholder='auto'
                className='font-mono text-xs'
              />
            </div>
            <SecretField
              id='storage-ak'
              label='Access Key ID'
              mask={setting.secrets.access_key_id}
              value={accessKeyId}
              onChange={setAccessKeyId}
            />
            <SecretField
              id='storage-sk'
              label='Secret Access Key'
              mask={setting.secrets.secret_access_key}
              value={secretAccessKey}
              onChange={setSecretAccessKey}
            />
          </>
        )}
      </div>
    </IntegrationCard>
  )
}

export function InfraTab({ settingsByKey }: Props) {
  const mail = settingsByKey.get('mail/provider')
  const support = settingsByKey.get('support/policy')
  const storage = settingsByKey.get('storage/object')

  return (
    <div className='space-y-6'>
      {mail && <MailProviderCard key={`mail-${mail.version}`} setting={mail} />}
      {support && (
        <SupportPolicyCard
          key={`support-${support.version}`}
          setting={support}
        />
      )}
      {storage && (
        <StorageObjectCard
          key={`storage-${storage.version}`}
          setting={storage}
        />
      )}
    </div>
  )
}
