import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { authApi, channelsApi, quickstartApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  KeyRound,
  Lock,
  Rocket,
  Terminal,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  type QuickstartBootstrapInput,
  type QuickstartBootstrapResult,
} from '@/api/quickstart'
import { useAuthStore } from '@/stores/auth-store'
import { describeError } from '@/lib/api-error'
import { formatCurrencyOptionLabel } from '@/lib/money'
import {
  BUILTIN_PROVIDER_PRESETS,
  PROVIDER_CATEGORY_LABELS,
  type ProviderPresetSummary,
} from '@/lib/provider-presets'
import { resolveGatewayCurlOrigin } from '@/lib/quickstart'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { CopyableText } from '@/components/display/copyable-text'
import { resolveDocumentTitle } from '@/components/layout/route-title'
import { AuthLayout } from './auth-layout'

function buildChatCurlSnippet(apiKey: string, modelId: string): string {
  const origin = resolveGatewayCurlOrigin()
  return [
    `curl ${origin}/v1/chat/completions \\`,
    `  -H "Authorization: Bearer ${apiKey}" \\`,
    '  -H "Content-Type: application/json" \\',
    `  -d '{"model":"${modelId}","messages":[{"role":"user","content":"Hello from Super Token Gateway!"}]}'`,
  ].join('\n')
}

export function QuickstartPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const session = useAuthStore((state) => state.session)
  const { settlementCurrencies } = useCurrencies({ enabled: Boolean(session) })

  useEffect(() => {
    document.title = resolveDocumentTitle('/quickstart')
  }, [])

  const statusQuery = useQuery({
    queryKey: ['quickstart-status'],
    queryFn: () => quickstartApi.getStatus(),
    retry: false,
  })

  const presetsQuery = useQuery({
    queryKey: ['provider-presets'],
    queryFn: () => channelsApi.listPresets(),
    retry: false,
  })

  const presets: readonly ProviderPresetSummary[] = useMemo(() => {
    if (presetsQuery.data?.items && presetsQuery.data.items.length > 0) {
      return presetsQuery.data.items
    }
    return BUILTIN_PROVIDER_PRESETS
  }, [presetsQuery.data])

  const groupedPresets = useMemo(() => {
    const groups = new Map<string, ProviderPresetSummary[]>()
    for (const preset of presets) {
      const list = groups.get(preset.category) ?? []
      list.push(preset)
      groups.set(preset.category, list)
    }
    return [...groups.entries()]
  }, [presets])

  const needsAdminAccount = statusQuery.data
    ? !statusQuery.data.has_super_admin
    : !session
  const requiresBootstrapToken = Boolean(
    needsAdminAccount && statusQuery.data?.requires_bootstrap_token
  )
  const blockedByExistingAdmin = Boolean(
    statusQuery.data?.has_super_admin && !session
  )

  const [adminEmail, setAdminEmail] = useState('')
  const [adminPassword, setAdminPassword] = useState('')
  const [adminName, setAdminName] = useState('Platform Admin')
  const [bootstrapToken, setBootstrapToken] = useState('')
  const [defaultCurrency, setDefaultCurrency] =
    useState<SettlementCurrency>('USD')

  const [presetKey, setPresetKey] = useState('openai')
  const [baseUrl, setBaseUrl] = useState('https://api.openai.com')
  const [channelName, setChannelName] = useState('OpenAI Primary')
  const [apiKey, setApiKey] = useState('')
  const [keyLabel, setKeyLabel] = useState('primary')

  const [publicModelId, setPublicModelId] = useState('gpt-4o-mini')
  const [upstreamModelId, setUpstreamModelId] = useState('gpt-4o-mini')
  const [inputRateUsd, setInputRateUsd] = useState('0.15')
  const [outputRateUsd, setOutputRateUsd] = useState('0.60')
  const [createDemoKey, setCreateDemoKey] = useState(true)
  const [formError, setFormError] = useState<string | null>(null)
  const [result, setResult] = useState<QuickstartBootstrapResult | null>(null)

  const bootstrapMutation = useMutation({
    mutationFn: ({
      payload,
      token,
    }: {
      payload: QuickstartBootstrapInput
      token?: string
    }) => quickstartApi.bootstrap(payload, token),
    onSuccess: async ({ data }) => {
      setResult(data)
      setFormError(null)
      toast.success('网关快速初始化完成')
      void queryClient.invalidateQueries({ queryKey: ['quickstart-status'] })
      if (!useAuthStore.getState().session) {
        useAuthStore.getState().reset()
        await authApi.ensureSession()
      }
    },
    onError: (err) => {
      setFormError(describeError(err).message)
    },
  })

  function handlePresetChange(nextKey: string) {
    setPresetKey(nextKey)
    const matched = presets.find((item) => item.key === nextKey)
    if (matched) {
      setBaseUrl(matched.default_base_url)
      setChannelName(`${matched.display_name} Primary`)
    }
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFormError(null)
    if (needsAdminAccount) {
      if (!adminEmail.trim() || adminPassword.length < 8) {
        setFormError('首次初始化请填写管理员邮箱与至少 8 位密码')
        return
      }
      if (requiresBootstrapToken && !bootstrapToken.trim()) {
        setFormError('当前实例要求填写初始化令牌（ADMIN_BOOTSTRAP_TOKEN）')
        return
      }
    }
    if (!channelName.trim() || !apiKey.trim()) {
      setFormError('请填写渠道名称与上游 API Key')
      return
    }
    if (!publicModelId.trim() || !upstreamModelId.trim()) {
      setFormError('请填写公开模型 ID 与上游模型 ID')
      return
    }
    const rates = {
      input: inputRateUsd.trim() || '0',
      output: outputRateUsd.trim() || '0',
    }
    const payload: QuickstartBootstrapInput = {
      ...(needsAdminAccount
        ? {
            admin_email: adminEmail.trim(),
            admin_password: adminPassword,
            admin_name: adminName.trim() || 'Platform Admin',
            default_settlement_currency: defaultCurrency,
          }
        : {}),
      channel_name: channelName.trim(),
      provider_preset: presetKey,
      ...(baseUrl.trim() ? { base_url: baseUrl.trim() } : {}),
      api_key: apiKey.trim(),
      key_label: keyLabel.trim() || 'primary',
      models: [
        {
          public_id: publicModelId.trim(),
          upstream_model_id: upstreamModelId.trim(),
          display_name: publicModelId.trim(),
          supplier_rates_usd: rates,
          customer_rates_usd: rates,
        },
      ],
      create_demo_api_key: createDemoKey,
    }
    bootstrapMutation.mutate({
      payload,
      token: requiresBootstrapToken ? bootstrapToken.trim() : undefined,
    })
  }

  async function copyCurl(snippet: string) {
    try {
      await navigator.clipboard.writeText(snippet)
      toast.success('cURL 命令已复制')
    } catch {
      toast.error('复制失败，请手动复制')
    }
  }

  if (result) {
    const modelId = result.models[0]?.public_id ?? publicModelId
    const demoSecret = result.demo_api_key?.secret_key ?? 'sk_live_YOUR_KEY'
    const curlSnippet = buildChatCurlSnippet(demoSecret, modelId)
    return (
      <AuthLayout wide>
        <div className='space-y-6'>
          <div className='flex items-start gap-3'>
            <CheckCircle2 className='mt-0.5 size-6 shrink-0 text-emerald-600' />
            <div className='space-y-1'>
              <h1 className='text-xl font-semibold tracking-tight'>
                网关已就绪，立即开始调用
              </h1>
              <p className='text-sm text-muted-foreground'>
                渠道「{result.channel.name}」、模型「{modelId}
                」与路由已原子创建并生效。
              </p>
            </div>
          </div>

          {result.demo_api_key && (
            <Alert>
              <KeyRound className='size-4' />
              <AlertTitle>
                您的 Gateway API Key（仅展示一次，请立即保存）
              </AlertTitle>
              <AlertDescription className='mt-2 space-y-2'>
                <div className='flex flex-wrap items-center gap-2 rounded-md border bg-background px-3 py-2'>
                  <CopyableText
                    value={result.demo_api_key.secret_key}
                    className='max-w-full font-mono text-xs font-semibold'
                  />
                </div>
                <p className='text-xs text-muted-foreground'>
                  密钥前缀：{result.demo_api_key.key_prefix} · 所属组织 ID：
                  <span className='font-mono'>{result.organization_id}</span>
                </p>
              </AlertDescription>
            </Alert>
          )}

          <div className='space-y-2'>
            <div className='flex items-center justify-between'>
              <Label className='flex items-center gap-1.5 text-sm font-medium'>
                <Terminal className='size-4' /> 快速测试
                cURL（/v1/chat/completions）
              </Label>
              <Button
                type='button'
                size='sm'
                variant='outline'
                onClick={() => void copyCurl(curlSnippet)}
              >
                <Copy className='size-3.5' /> 复制 cURL
              </Button>
            </div>
            <pre className='overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap'>
              {curlSnippet}
            </pre>
          </div>

          <div className='flex flex-wrap items-center justify-end gap-2'>
            <Button
              type='button'
              variant='outline'
              onClick={() => setResult(null)}
            >
              继续添加渠道
            </Button>
            <Button
              type='button'
              onClick={() => void navigate({ to: '/', replace: true })}
            >
              进入管理后台
            </Button>
          </div>
        </div>
      </AuthLayout>
    )
  }

  if (statusQuery.isPending && !session) {
    return (
      <AuthLayout>
        <div className='space-y-4' role='status' aria-label='加载初始化状态'>
          <Skeleton className='h-6 w-44' />
          <Skeleton className='h-20 w-full' />
          <Skeleton className='h-10 w-32' />
        </div>
      </AuthLayout>
    )
  }

  if (blockedByExistingAdmin) {
    const noActiveAdmin = statusQuery.data?.has_active_super_admin === false
    return (
      <AuthLayout>
        <div className='space-y-6'>
          <div className='flex items-start gap-3'>
            <Lock className='mt-0.5 size-6 shrink-0 text-primary' />
            <div className='space-y-1'>
              <h1 className='text-xl font-semibold tracking-tight'>
                平台已完成初始化
              </h1>
              <p className='text-sm text-muted-foreground'>
                当前实例已存在平台超级管理员账号，匿名访问快速向导已关闭。请先使用管理员账号登录后再管理渠道或模型。
              </p>
            </div>
          </div>

          {noActiveAdmin && (
            <Alert variant='destructive'>
              <AlertTriangle className='size-4' />
              <AlertTitle>当前无可用的启用中超级管理员</AlertTitle>
              <AlertDescription className='space-y-1 text-xs'>
                <p>
                  检测到平台所有超级管理员账号均已停用，无法直接通过 Web
                  登录恢复。
                </p>
                <p>
                  请在服务端终端执行{' '}
                  <code className='rounded bg-muted px-1 py-0.5 font-mono'>
                    console:reset-password
                  </code>{' '}
                  CLI 命令重新启用管理员并重置密码。
                </p>
              </AlertDescription>
            </Alert>
          )}

          <div className='flex justify-end'>
            <Button asChild>
              <Link to='/sign-in'>前往管理员登录</Link>
            </Button>
          </div>
        </div>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout wide>
      <form onSubmit={handleSubmit} className='space-y-6'>
        <div className='flex flex-wrap items-start justify-between gap-3'>
          <div className='space-y-1'>
            <div className='flex items-center gap-2'>
              <Rocket className='size-5 text-primary' />
              <h1 className='text-xl font-semibold tracking-tight'>
                60 秒快速启动向导
              </h1>
              <Badge variant='secondary'>{presets.length} 个内置预设</Badge>
            </div>
            <p className='text-sm text-muted-foreground'>
              {needsAdminAccount
                ? '单屏完成管理员账号、默认结算币种、上游供应商渠道、首个模型定价与测试 API Key 的一键部署。'
                : '快速添加新的上游供应商渠道、模型与路由（不更改现有平台默认结算币种）。'}
            </p>
          </div>
          {session ? (
            <Button size='sm' variant='outline' asChild>
              <Link to='/'>返回控制台</Link>
            </Button>
          ) : (
            <Button size='sm' variant='outline' asChild>
              <Link to='/sign-in'>已有账号？去登录</Link>
            </Button>
          )}
        </div>

        {formError && (
          <Alert variant='destructive'>
            <AlertTitle>初始化失败</AlertTitle>
            <AlertDescription>{formError}</AlertDescription>
          </Alert>
        )}

        {needsAdminAccount && (
          <>
            <div className='space-y-3'>
              <h2 className='text-sm font-semibold'>1. 创建平台超级管理员</h2>
              <div className='grid gap-4 sm:grid-cols-2'>
                <div className='grid gap-1.5'>
                  <Label htmlFor='qs-admin-email'>管理员邮箱</Label>
                  <Input
                    id='qs-admin-email'
                    type='email'
                    required
                    value={adminEmail}
                    onChange={(event) => setAdminEmail(event.target.value)}
                    placeholder='admin@example.com'
                  />
                </div>
                <div className='grid gap-1.5'>
                  <Label htmlFor='qs-admin-password'>
                    管理员密码（至少 8 位）
                  </Label>
                  <Input
                    id='qs-admin-password'
                    type='password'
                    required
                    value={adminPassword}
                    onChange={(event) => setAdminPassword(event.target.value)}
                    placeholder='至少 8 位强密码'
                  />
                </div>
                <div className='grid gap-1.5'>
                  <Label htmlFor='qs-admin-name'>管理员名称</Label>
                  <Input
                    id='qs-admin-name'
                    value={adminName}
                    onChange={(event) => setAdminName(event.target.value)}
                    placeholder='Platform Admin'
                  />
                </div>
                <div className='grid gap-1.5'>
                  <Label htmlFor='qs-currency'>平台默认结算币种</Label>
                  <Select
                    value={defaultCurrency}
                    onValueChange={(value) => setDefaultCurrency(value)}
                  >
                    <SelectTrigger id='qs-currency'>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {settlementCurrencies.map((item) => (
                        <SelectItem key={item.code} value={item.code}>
                          {formatCurrencyOptionLabel(item)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {requiresBootstrapToken && (
                  <div className='grid gap-1.5 sm:col-span-2'>
                    <Label htmlFor='qs-bootstrap-token'>
                      初始化令牌（ADMIN_BOOTSTRAP_TOKEN）
                    </Label>
                    <Input
                      id='qs-bootstrap-token'
                      type='password'
                      required
                      value={bootstrapToken}
                      onChange={(event) =>
                        setBootstrapToken(event.target.value)
                      }
                      placeholder='请填写服务端配置的初始化令牌'
                    />
                  </div>
                )}
              </div>
            </div>
            <Separator />
          </>
        )}

        <div className='space-y-3'>
          <h2 className='text-sm font-semibold'>
            {needsAdminAccount ? '2. ' : '1. '}配置上游供应商与密钥
          </h2>
          <div className='grid gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='qs-preset'>供应商预设</Label>
              <Select value={presetKey} onValueChange={handlePresetChange}>
                <SelectTrigger id='qs-preset'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {groupedPresets.map(([category, items]) => (
                    <SelectGroup key={category}>
                      <SelectLabel>
                        {PROVIDER_CATEGORY_LABELS[
                          category as keyof typeof PROVIDER_CATEGORY_LABELS
                        ] ?? category}
                      </SelectLabel>
                      {items.map((item) => (
                        <SelectItem key={item.key} value={item.key}>
                          {item.display_name} ({item.key})
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='qs-channel-name'>渠道名称</Label>
              <Input
                id='qs-channel-name'
                required
                value={channelName}
                onChange={(event) => setChannelName(event.target.value)}
                placeholder='OpenAI Primary'
              />
            </div>
            <div className='grid gap-1.5 sm:col-span-2'>
              <Label htmlFor='qs-base-url'>上游 Base URL</Label>
              <Input
                id='qs-base-url'
                required
                value={baseUrl}
                onChange={(event) => setBaseUrl(event.target.value)}
                placeholder='https://api.openai.com'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='qs-api-key'>
                上游 API Key（AES-256-GCM 加密存储）
              </Label>
              <Input
                id='qs-api-key'
                type='password'
                required
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                placeholder='sk-...'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='qs-key-label'>密钥标签</Label>
              <Input
                id='qs-key-label'
                value={keyLabel}
                onChange={(event) => setKeyLabel(event.target.value)}
                placeholder='primary'
              />
            </div>
          </div>
        </div>

        <Separator />

        <div className='space-y-3'>
          <h2 className='text-sm font-semibold'>
            {needsAdminAccount ? '3. ' : '2. '}首个模型与每百万 Token
            定价（USD）
          </h2>
          <div className='grid gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='qs-public-model'>对外公开模型 ID</Label>
              <Input
                id='qs-public-model'
                required
                value={publicModelId}
                onChange={(event) => setPublicModelId(event.target.value)}
                placeholder='gpt-4o-mini'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='qs-upstream-model'>上游实际模型 ID</Label>
              <Input
                id='qs-upstream-model'
                required
                value={upstreamModelId}
                onChange={(event) => setUpstreamModelId(event.target.value)}
                placeholder='gpt-4o-mini'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='qs-input-rate'>输入单价（USD / 1M tokens）</Label>
              <Input
                id='qs-input-rate'
                value={inputRateUsd}
                onChange={(event) => setInputRateUsd(event.target.value)}
                placeholder='0.15'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='qs-output-rate'>
                输出单价（USD / 1M tokens）
              </Label>
              <Input
                id='qs-output-rate'
                value={outputRateUsd}
                onChange={(event) => setOutputRateUsd(event.target.value)}
                placeholder='0.60'
              />
            </div>
          </div>
          <div className='flex items-center justify-between rounded-md border px-3 py-2.5'>
            <div className='space-y-0.5'>
              <Label htmlFor='qs-demo-key'>
                自动签发首个可用 Gateway API Key
              </Label>
              <p className='text-xs text-muted-foreground'>
                完成后立即展示 `sk_live_...` 密钥与可执行 cURL 示例
              </p>
            </div>
            <Switch
              id='qs-demo-key'
              checked={createDemoKey}
              onCheckedChange={setCreateDemoKey}
            />
          </div>
        </div>

        <div className='flex justify-end gap-2'>
          <Button type='submit' disabled={bootstrapMutation.isPending}>
            <Rocket className='size-4' />
            {bootstrapMutation.isPending
              ? '正在初始化…'
              : '一键部署并生成 API Key'}
          </Button>
        </div>
      </form>
    </AuthLayout>
  )
}
