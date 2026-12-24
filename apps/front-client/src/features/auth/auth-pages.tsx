import { useMemo, useState, type ReactNode } from 'react'
import { z } from 'zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useRouter } from '@tanstack/react-router'
import { authApi, orgsApi } from '@/api'
import { Logo } from '@/assets/logo'
import { toClientSession } from '@/api/auth'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { describeError } from '@/lib/api-error'
import { currencySelectLabel } from '@/lib/money'
import { safeRedirect } from '@/lib/safe-redirect'
import {
  currencyCodeSchema,
  emailSchema,
  newPasswordSchema,
  requiredText,
} from '@/lib/validation'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  ApiForm,
  PasswordField,
  SelectField,
  TextField,
} from '@/components/form'
import { ThemeSwitch } from '@/components/theme-switch'
import { OAuthButtons } from './oauth-buttons'

function AuthShell({
  title,
  description,
  children,
}: {
  title: string
  description: string
  children: ReactNode
}) {
  return (
    <div className='relative flex min-h-svh items-center justify-center bg-[var(--bg-surface-subtle)] p-4'>
      <div className='fixed top-4 right-4 z-10'>
        <ThemeSwitch />
      </div>
      <div className='w-full max-w-md space-y-5'>
        <div className='flex items-center justify-center gap-2.5'>
          <Logo className='size-9' />
          <div className='leading-tight'>
            <div className='text-[15px] font-bold tracking-tight text-[var(--text-primary)]'>
              Super Token Gateway
            </div>
            <div className='text-[12px] text-[var(--text-muted)]'>
              开发者门户
            </div>
          </div>
        </div>
        <Card>
          <CardHeader className='border-b border-[var(--border-subtle)] pb-4'>
            <CardTitle>{title}</CardTitle>
            <CardDescription>{description}</CardDescription>
          </CardHeader>
          <CardContent className='space-y-4'>{children}</CardContent>
        </Card>
      </div>
    </div>
  )
}

const signInSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, '请填写密码').max(128, '密码过长'),
})

export function SignInPage({
  redirect,
  referralCode,
}: {
  redirect?: string
  referralCode?: string
}) {
  const router = useRouter()
  const setSession = useAuthStore((state) => state.setSession)
  const target = safeRedirect(redirect)

  return (
    <AuthShell
      title='登录开发者控制台'
      description='使用 GitHub、Google 或邮箱密码登录，管理组织 API Keys、计费与多协议 Playground。'
    >
      <OAuthButtons returnTo={target} referralCode={referralCode} />
      <ApiForm
        schema={signInSchema}
        defaultValues={{ email: '', password: '' }}
        submitText='登录'
        successText='登录成功'
        onSubmit={(values) => authApi.login(values)}
        onDone={({ data }) => {
          setSession(toClientSession(data))
          void router.navigate({ href: target })
        }}
      >
        {({ control }) => (
          <>
            <div className='full'>
              <TextField
                control={control}
                name='email'
                label='邮箱'
                type='email'
                autoComplete='email'
              />
            </div>
            <div className='full'>
              <PasswordField
                control={control}
                name='password'
                label='密码'
                autoComplete='current-password'
              />
            </div>
          </>
        )}
      </ApiForm>
      <div className='flex flex-wrap justify-between gap-2 text-xs text-muted-foreground'>
        <Link
          to='/register'
          search={{
            redirect: target !== '/' ? target : undefined,
            referral_code: referralCode,
          }}
          className='underline underline-offset-4'
        >
          注册新账号
        </Link>
        <Link to='/reset-password' className='underline underline-offset-4'>
          忘记密码？
        </Link>
        <Link to='/join' className='underline underline-offset-4'>
          接受组织邀请
        </Link>
      </div>
    </AuthShell>
  )
}

const registerSchema = z
  .object({
    email: emailSchema,
    name: requiredText('名称', 120),
    password: newPasswordSchema,
    confirmation: z.string(),
    settlement_currency: currencyCodeSchema,
    referral_code: z.string().trim().max(64),
  })
  .refine((val) => val.password === val.confirmation, {
    path: ['confirmation'],
    error: '两次填写的密码不一致',
  })

export function RegisterPage({
  redirect,
  referralCode,
}: {
  redirect?: string
  referralCode?: string
}) {
  const router = useRouter()
  const setSession = useAuthStore((state) => state.setSession)
  const setOrg = useWorkspaceStore((state) => state.setOrg)
  const { settlementCurrencies } = useCurrencies()
  const target = safeRedirect(redirect)

  const currencyOptions = useMemo(
    () =>
      settlementCurrencies.map((item) => ({
        value: item.code,
        label: currencySelectLabel(item),
      })),
    [settlementCurrencies]
  )

  const defaultCurrency =
    settlementCurrencies.find((item) => item.code === 'USD')?.code ??
    settlementCurrencies[0]?.code ??
    'USD'

  return (
    <AuthShell
      title='注册开发者账号'
      description='注册后系统会自动为你创建个人组织和钱包。在产生首笔账务活动前，可随时在组织设置中切换结算币种。'
    >
      <OAuthButtons returnTo={target} referralCode={referralCode} />
      <ApiForm
        schema={registerSchema}
        defaultValues={{
          email: '',
          name: '',
          password: '',
          confirmation: '',
          settlement_currency: defaultCurrency,
          referral_code: referralCode ?? '',
        }}
        submitText='注册并登录'
        successText='注册成功'
        onSubmit={({ confirmation: _confirmation, referral_code, ...values }) =>
          authApi.register({
            ...values,
            ...(referral_code ? { referral_code } : {}),
          })
        }
        onDone={({ data }) => {
          setSession(toClientSession(data))
          setOrg(data.organization.id)
          void router.navigate({ href: target })
        }}
      >
        {({ control }) => (
          <>
            <div className='full'>
              <TextField
                control={control}
                name='email'
                label='邮箱'
                type='email'
                autoComplete='email'
              />
            </div>
            <div className='full'>
              <TextField control={control} name='name' label='名称' />
            </div>
            <PasswordField
              control={control}
              name='password'
              label='密码'
              autoComplete='new-password'
            />
            <PasswordField
              control={control}
              name='confirmation'
              label='确认密码'
              autoComplete='new-password'
            />
            <div className='full'>
              <SelectField
                control={control}
                name='settlement_currency'
                label='个人工作空间结算币种'
                description='首笔账务活动产生前可随时在组织设置中修改'
                options={currencyOptions}
              />
            </div>
            <div className='full'>
              <TextField
                control={control}
                name='referral_code'
                label='推荐码（选填）'
                placeholder='输入邀请方的组织推荐码'
              />
            </div>
          </>
        )}
      </ApiForm>
      <div className='text-center text-xs text-muted-foreground'>
        已有账号？
        <Link
          to='/sign-in'
          search={{
            redirect: target !== '/' ? target : undefined,
            referral_code: referralCode,
          }}
          className='ml-1 underline underline-offset-4'
        >
          返回登录
        </Link>
      </div>
    </AuthShell>
  )
}

export function JoinOrgPage({ initialToken }: { initialToken?: string }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const session = useAuthStore((state) => state.session)
  const setOrg = useWorkspaceStore((state) => state.setOrg)
  const [token, setToken] = useState(initialToken ?? '')
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: (value: string) => orgsApi.acceptInvitation(value),
    onSuccess: ({ data }) => {
      if (data.organization_id) {
        setOrg(data.organization_id)
      }
      queryClient.removeQueries({ queryKey: ['client-orgs'] })
      setDone(true)
      setError(null)
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <AuthShell
      title='接受组织邀请'
      description='输入组织邀请令牌，将当前账号加入目标团队工作空间。'
    >
      {!session ? (
        <div className='space-y-3'>
          <p className='text-sm text-muted-foreground'>
            请先登录与受邀邮箱一致的开发者账号，再接受组织邀请。
          </p>
          <Button asChild className='w-full'>
            <Link
              to='/sign-in'
              search={{
                redirect: token
                  ? `/join?token=${encodeURIComponent(token)}`
                  : '/join',
              }}
            >
              前往登录
            </Link>
          </Button>
        </div>
      ) : done ? (
        <div className='space-y-3'>
          <Alert>
            <AlertTitle>已加入组织</AlertTitle>
            <AlertDescription>
              你现在可以在控制台左上角切换至新的组织工作空间。
            </AlertDescription>
          </Alert>
          <Button className='w-full' onClick={() => void navigate({ to: '/' })}>
            进入控制台
          </Button>
        </div>
      ) : (
        <div className='space-y-4'>
          {error && (
            <Alert variant='destructive'>
              <AlertTitle>接受邀请失败</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className='grid gap-1.5'>
            <Label htmlFor='join-token'>邀请令牌</Label>
            <Input
              id='join-token'
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder='粘贴邀请令牌…'
            />
          </div>
          <Button
            className='w-full'
            disabled={token.trim().length < 16 || mutation.isPending}
            onClick={() => mutation.mutate(token.trim())}
          >
            {mutation.isPending ? '提交中…' : '接受邀请并加入'}
          </Button>
        </div>
      )}
    </AuthShell>
  )
}
