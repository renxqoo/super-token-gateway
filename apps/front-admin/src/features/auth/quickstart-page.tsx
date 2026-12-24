import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { authApi, channelsApi, quickstartApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Info,
  Lock,
  Rocket,
} from 'lucide-react'
import { toast } from 'sonner'
import { Logo } from '@/assets/logo'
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
import { cn } from '@/lib/utils'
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
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { ProviderBadge } from '@/components/display/provider-badge'
import { resolveDocumentTitle } from '@/components/layout/route-title'
import { PasswordInput } from '@/components/password-input'
import { AuthLayout } from './auth-layout'
import { QuickstartPreviewPanel } from './quickstart-preview-panel'
import { QuickstartStepper } from './quickstart-stepper'

function buildChatCurlSnippet(apiKey: string, modelId: string): string {
  const origin = resolveGatewayCurlOrigin()
  return [
    `curl ${origin}/v1/chat/completions \\`,
    `  -H "Authorization: Bearer ${apiKey}" \\`,
    '  -H "Content-Type: application/json" \\',
    "  -d '{",
    `    "model": "${modelId}",`,
    '    "messages": [',
    '      {"role": "user", "content": "ping"}',
    '    ]',
    "  }'",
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

  const [activeCategory, setActiveCategory] = useState<string>('')
  const selectedCategory =
    activeCategory && groupedPresets.some(([cat]) => cat === activeCategory)
      ? activeCategory
      : (groupedPresets[0]?.[0] ?? 'global_frontier')

  const visibleCategoryPresets = useMemo(() => {
    return (
      groupedPresets.find(([cat]) => cat === selectedCategory)?.[1] ??
      presets.slice(0, 6)
    )
  }, [groupedPresets, selectedCategory, presets])

  const needsAdminAccount = statusQuery.data
    ? !statusQuery.data.has_super_admin
    : !session
  const requiresBootstrapToken = Boolean(
    needsAdminAccount && statusQuery.data?.requires_bootstrap_token
  )
  const bootstrapLocked = Boolean(
    needsAdminAccount && statusQuery.data?.bootstrap_locked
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
      setActiveCategory(matched.category)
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
            <div className='flex size-9 shrink-0 items-center justify-center rounded-lg bg-[var(--brand-soft)] text-[var(--brand-primary)]'>
              <Lock className='size-4' />
            </div>
            <div className='space-y-1'>
              <h1 className='text-[18px] font-bold tracking-tight text-[var(--text-primary)]'>
                平台已完成初始化
              </h1>
              <p className='text-[13px] text-[var(--text-secondary)]'>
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
                  <code className='font-mono-tabular rounded bg-[var(--bg-surface)] px-1 py-0.5'>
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

  const previewModelId =
    result?.models[0]?.public_id ?? (publicModelId.trim() || 'gpt-4o-mini')
  const previewSecret = result?.demo_api_key?.secret_key ?? 'sk_live_YOUR_KEY'
  const previewCurl = buildChatCurlSnippet(previewSecret, previewModelId)
  const step1Done =
    !needsAdminAccount ||
    (adminEmail.trim().length > 0 && adminPassword.length >= 8)
  const step2Done =
    Boolean(result) ||
    (channelName.trim().length > 0 && apiKey.trim().length > 0)
  const isAlreadyInitialized = Boolean(
    statusQuery.data?.initialized ||
    statusQuery.data?.has_channel ||
    statusQuery.data?.has_model ||
    (!needsAdminAccount && session)
  )

  return (
    <div className='flex min-h-svh w-full flex-col bg-[var(--bg-surface-subtle)]'>
      <header className='flex h-[56px] shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 lg:px-8'>
        <div className='flex items-center gap-3'>
          <Logo />
          <h1 className='text-[15px] font-bold tracking-tight text-[var(--text-primary)]'>
            60 秒快速启动向导
          </h1>
          <Badge variant='brand'>{presets.length} 个内置预设</Badge>
        </div>

        {session ? (
          <Button size='sm' variant='outline' asChild>
            <Link to='/'>返回控制台</Link>
          </Button>
        ) : (
          <Link
            to='/sign-in'
            className='flex items-center gap-1 text-[13px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          >
            <span>已有账号？去登录</span>
            <ArrowRight className='size-3.5 text-[var(--brand-primary)]' />
          </Link>
        )}
      </header>

      <main className='mx-auto flex w-full max-w-[1160px] flex-1 flex-col gap-6 px-6 py-7 lg:px-8'>
        {bootstrapLocked && (
          <Alert variant='destructive'>
            <Lock className='size-4' />
            <AlertTitle>生产环境初始化保护已生效</AlertTitle>
            <AlertDescription>
              当前处于生产模式（INSECURE_LOCAL_DEV=0）且尚未配置服务端环境变量
              ADMIN_BOOTSTRAP_TOKEN，系统已拒绝未认证的首次管理员注册。请先在服务端配置
              ADMIN_BOOTSTRAP_TOKEN 并重启 Console API 后再执行初始化。
            </AlertDescription>
          </Alert>
        )}

        {isAlreadyInitialized && (
          <Alert variant='info'>
            <Info className='size-4' />
            <AlertTitle>平台已完成初始化</AlertTitle>
            <AlertDescription>
              当前平台已完成初始化，提交后将追加新的上游渠道、模型与定价，不会覆盖现有配置。
            </AlertDescription>
          </Alert>
        )}

        <QuickstartStepper
          step1Done={step1Done}
          step2Done={step2Done}
          completed={Boolean(result)}
          step1Subtitle={
            !needsAdminAccount
              ? `已完成 · ${session?.user.email ?? '管理员会话'}`
              : `默认币种 ${defaultCurrency}`
          }
        />

        {formError && (
          <Alert variant='destructive'>
            <AlertTitle>初始化失败</AlertTitle>
            <AlertDescription>{formError}</AlertDescription>
          </Alert>
        )}

        <div className='grid grid-cols-12 items-start gap-6'>
          <form
            onSubmit={handleSubmit}
            className='col-span-12 flex flex-col gap-4 lg:col-span-7'
          >
            {needsAdminAccount ? (
              <section className='token-card flex flex-col gap-4 p-5'>
                <div className='flex items-center justify-between'>
                  <h2 className='text-[15px] font-semibold text-[var(--text-primary)]'>
                    1. 创建平台超级管理员与结算币种
                  </h2>
                  <Badge variant='brand'>首次初始化</Badge>
                </div>
                <div className='grid gap-3.5 sm:grid-cols-2'>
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
                      <SelectTrigger id='qs-currency' className='w-full'>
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
              </section>
            ) : (
              <section className='token-card flex flex-col gap-2 px-5 py-4'>
                <div className='flex items-center justify-between gap-2'>
                  <h2 className='text-[15px] font-semibold text-[var(--text-primary)]'>
                    1. 管理员与结算币种
                  </h2>
                  <Badge variant='success' className='gap-1'>
                    <Check className='size-3' /> 已完成
                  </Badge>
                </div>
                <p className='text-[13px] text-[var(--text-secondary)]'>
                  已使用超级管理员身份：
                  <span className='font-mono-tabular font-semibold text-[var(--text-primary)]'>
                    {session?.user.email}
                  </span>
                  （追加配置不会更改平台默认结算币种）
                </p>
              </section>
            )}

            <section className='token-card flex flex-col gap-4 border-[var(--brand-border)] p-5'>
              <div className='flex items-center justify-between gap-2'>
                <h2 className='text-[15px] font-semibold text-[var(--text-primary)]'>
                  2. 配置上游供应商与密钥
                </h2>
                <Badge variant='brand' className='font-mono-tabular'>
                  AES-256-GCM 加密
                </Badge>
              </div>

              <div
                role='tablist'
                aria-label='供应商分类'
                className='no-scrollbar flex items-center gap-1 overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-1'
              >
                {groupedPresets.map(([category]) => {
                  const active = selectedCategory === category
                  return (
                    <button
                      key={category}
                      type='button'
                      role='tab'
                      aria-selected={active}
                      onClick={() => setActiveCategory(category)}
                      className={cn(
                        'shrink-0 rounded-md px-2.5 py-1 text-[12px] transition-colors',
                        active
                          ? 'bg-[var(--bg-surface)] font-semibold text-[var(--brand-on-soft)] shadow-xs'
                          : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      )}
                    >
                      {PROVIDER_CATEGORY_LABELS[
                        category as keyof typeof PROVIDER_CATEGORY_LABELS
                      ] ?? category}
                    </button>
                  )
                })}
              </div>

              <div className='grid grid-cols-2 gap-2.5 sm:grid-cols-3'>
                {visibleCategoryPresets.slice(0, 6).map((item) => {
                  const selected = presetKey === item.key
                  return (
                    <button
                      key={item.key}
                      type='button'
                      aria-pressed={selected}
                      onClick={() => handlePresetChange(item.key)}
                      className={cn(
                        'allow-wrap flex items-center justify-between rounded-xl border p-3 text-left transition-colors',
                        selected
                          ? 'border-2 border-[var(--brand-primary)] bg-[var(--brand-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-subtle)]'
                      )}
                    >
                      <span className='flex min-w-0 items-center gap-2'>
                        <ProviderBadge provider={item.key} />
                        <span className='flex min-w-0 flex-col'>
                          <span
                            className={cn(
                              'truncate text-[12.5px]',
                              selected
                                ? 'font-semibold text-[var(--brand-on-soft)]'
                                : 'font-medium text-[var(--text-primary)]'
                            )}
                          >
                            {item.display_name}
                          </span>
                          <span className='font-mono-tabular truncate text-[11px] text-[var(--text-muted)]'>
                            {item.key}
                          </span>
                        </span>
                      </span>
                      {selected && (
                        <span className='flex size-4 shrink-0 items-center justify-center rounded-full bg-[var(--brand-primary)] text-white'>
                          <Check className='size-2.5' />
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>

              <div className='grid gap-3.5 sm:grid-cols-2'>
                <div className='grid gap-1.5'>
                  <Label htmlFor='qs-preset'>供应商预设</Label>
                  <Select value={presetKey} onValueChange={handlePresetChange}>
                    <SelectTrigger id='qs-preset' className='w-full'>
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
                    className='font-mono-tabular'
                  />
                </div>
                <div className='grid gap-1.5'>
                  <Label htmlFor='qs-api-key'>
                    上游 API Key（AES-256-GCM 加密存储）
                  </Label>
                  <PasswordInput
                    id='qs-api-key'
                    required
                    autoComplete='new-password'
                    spellCheck={false}
                    value={apiKey}
                    onChange={(event) => setApiKey(event.target.value)}
                    placeholder='sk-...'
                    inputClassName='font-mono-tabular'
                  />
                </div>
                <div className='grid gap-1.5'>
                  <Label htmlFor='qs-key-label'>密钥标签</Label>
                  <Input
                    id='qs-key-label'
                    value={keyLabel}
                    onChange={(event) => setKeyLabel(event.target.value)}
                    placeholder='primary'
                    className='font-mono-tabular'
                  />
                </div>
              </div>
            </section>

            <section className='token-card flex flex-col gap-4 p-5'>
              <div className='flex items-center justify-between'>
                <h2 className='text-[15px] font-semibold text-[var(--text-primary)]'>
                  3. 首个模型与每百万 Token 定价（USD）
                </h2>
                <span className='text-[12px] text-[var(--text-muted)]'>
                  精确有理数费率
                </span>
              </div>

              <div className='grid gap-3.5 sm:grid-cols-2'>
                <div className='grid gap-1.5'>
                  <Label htmlFor='qs-public-model'>对外公开模型 ID</Label>
                  <Input
                    id='qs-public-model'
                    required
                    value={publicModelId}
                    onChange={(event) => setPublicModelId(event.target.value)}
                    placeholder='gpt-4o-mini'
                    className='font-mono-tabular'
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
                    className='font-mono-tabular'
                  />
                </div>
                <div className='grid gap-1.5'>
                  <Label htmlFor='qs-input-rate'>
                    输入单价（USD / 1M tokens）
                  </Label>
                  <Input
                    id='qs-input-rate'
                    value={inputRateUsd}
                    onChange={(event) => setInputRateUsd(event.target.value)}
                    placeholder='0.15'
                    className='font-mono-tabular text-right'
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
                    className='font-mono-tabular text-right'
                  />
                </div>
              </div>

              <div className='flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3.5'>
                <div className='flex items-center gap-2.5'>
                  <Switch
                    id='qs-demo-key'
                    checked={createDemoKey}
                    onCheckedChange={setCreateDemoKey}
                  />
                  <Label htmlFor='qs-demo-key' className='text-[13px]'>
                    自动签发首个可用 Gateway API Key
                  </Label>
                </div>

                <Button
                  type='submit'
                  size='lg'
                  disabled={bootstrapMutation.isPending || bootstrapLocked}
                >
                  <Rocket className='size-4' />
                  {bootstrapMutation.isPending
                    ? '正在初始化…'
                    : '一键部署并生成 API Key'}
                </Button>
              </div>
            </section>
          </form>

          <QuickstartPreviewPanel
            result={result}
            previewModelId={previewModelId}
            previewCurl={previewCurl}
            onCopyCurl={(snippet) => void copyCurl(snippet)}
            onReset={() => setResult(null)}
            onEnterAdmin={() => void navigate({ to: '/', replace: true })}
          />
        </div>
      </main>
    </div>
  )
}
