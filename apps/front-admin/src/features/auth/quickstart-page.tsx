import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { authApi, channelsApi, quickstartApi } from '@/api'
import { buildPlaygroundCurl } from '@gateway/ai/playground'
import { Logo } from '@gateway/console-ui/chrome/logo'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { publicInferencePath } from '@gateway/contracts/public-inference'
import { type SettlementCurrency } from '@gateway/kernel'
import { ArrowRight, Info, Lock } from 'lucide-react'
import { toast } from 'sonner'
import {
  type QuickstartBootstrapInput,
  type QuickstartBootstrapResult,
} from '@/api/quickstart'
import { useAuthStore } from '@/stores/auth-store'
import { describeError } from '@/lib/api-error'
import {
  BUILTIN_PROVIDER_PRESETS,
  type ProviderPresetSummary,
} from '@/lib/provider-presets'
import { resolveGatewayCurlOrigin } from '@/lib/quickstart'
import { useCurrencies } from '@/hooks/use-currencies'
import { resolveDocumentTitle } from '@/components/layout/route-title'
import { QuickstartAdminStep } from './quickstart-admin-step'
import {
  QuickstartBlockedView,
  QuickstartLoadingView,
} from './quickstart-blocked-view'
import { QuickstartModelStep } from './quickstart-model-step'
import { QuickstartPreviewPanel } from './quickstart-preview-panel'
import { QuickstartProviderStep } from './quickstart-provider-step'
import { QuickstartStepper } from './quickstart-stepper'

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
    return <QuickstartLoadingView />
  }

  if (blockedByExistingAdmin) {
    return (
      <QuickstartBlockedView
        noActiveAdmin={statusQuery.data?.has_active_super_admin === false}
      />
    )
  }

  const previewModelId =
    result?.models[0]?.public_id ?? (publicModelId.trim() || 'gpt-4o-mini')
  const previewSecret = result?.demo_api_key?.secret_key ?? 'sk_live_YOUR_KEY'
  const previewCurl = buildPlaygroundCurl({
    url: `${resolveGatewayCurlOrigin()}${publicInferencePath('chat', previewModelId, false)}`,
    authHeaders: { Authorization: `Bearer ${previewSecret}` },
    operation: 'chat',
    model: previewModelId,
    body: {
      model: previewModelId,
      messages: [{ role: 'user', content: 'ping' }],
    },
  })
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
            <QuickstartAdminStep
              needsAdminAccount={needsAdminAccount}
              requiresBootstrapToken={requiresBootstrapToken}
              sessionEmail={session?.user.email}
              adminEmail={adminEmail}
              adminPassword={adminPassword}
              adminName={adminName}
              bootstrapToken={bootstrapToken}
              defaultCurrency={defaultCurrency}
              settlementCurrencies={settlementCurrencies}
              onAdminEmailChange={setAdminEmail}
              onAdminPasswordChange={setAdminPassword}
              onAdminNameChange={setAdminName}
              onBootstrapTokenChange={setBootstrapToken}
              onDefaultCurrencyChange={setDefaultCurrency}
            />

            <QuickstartProviderStep
              groupedPresets={groupedPresets}
              selectedCategory={selectedCategory}
              visibleCategoryPresets={visibleCategoryPresets}
              presetKey={presetKey}
              channelName={channelName}
              baseUrl={baseUrl}
              apiKey={apiKey}
              keyLabel={keyLabel}
              onCategoryChange={setActiveCategory}
              onPresetChange={handlePresetChange}
              onChannelNameChange={setChannelName}
              onBaseUrlChange={setBaseUrl}
              onApiKeyChange={setApiKey}
              onKeyLabelChange={setKeyLabel}
            />

            <QuickstartModelStep
              publicModelId={publicModelId}
              upstreamModelId={upstreamModelId}
              inputRateUsd={inputRateUsd}
              outputRateUsd={outputRateUsd}
              createDemoKey={createDemoKey}
              isPending={bootstrapMutation.isPending}
              bootstrapLocked={bootstrapLocked}
              onPublicModelIdChange={setPublicModelId}
              onUpstreamModelIdChange={setUpstreamModelId}
              onInputRateUsdChange={setInputRateUsd}
              onOutputRateUsdChange={setOutputRateUsd}
              onCreateDemoKeyChange={setCreateDemoKey}
            />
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
