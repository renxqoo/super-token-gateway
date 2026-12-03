import { useEffect, useState } from 'react'
import { z } from 'zod'
import { useMutation } from '@tanstack/react-query'
import { Link, useNavigate, useRouter } from '@tanstack/react-router'
import { authApi, orgsApi } from '@/api'
import { type ActivationPreview } from '@/api/auth'
import { toSession } from '@/api/http'
import { useAuthStore } from '@/stores/auth-store'
import { describeError } from '@/lib/api-error'
import { safeRedirect } from '@/lib/safe-redirect'
import {
  currencySchema,
  emailSchema,
  newPasswordSchema,
  requiredText,
} from '@/lib/validation'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { ApiForm, PasswordField, TextField } from '@/components/form'

function AuthShell({
  title,
  description,
  children,
}: {
  title: string
  description: string
  children: React.ReactNode
}) {
  return (
    <div className='flex min-h-svh items-center justify-center bg-muted/30 p-4'>
      <div className='w-full max-w-md space-y-4'>
        <div className='flex items-center justify-center gap-2.5'>
          <div className='flex size-9 items-center justify-center rounded-lg bg-primary text-sm font-bold text-primary-foreground'>
            ST
          </div>
          <div>
            <div className='font-semibold'>Super Token Gateway</div>
            <div className='text-xs text-muted-foreground'>开发者控制台</div>
          </div>
        </div>
        <Card>
          <CardHeader>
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

export function SignInPage({ redirect }: { redirect?: string }) {
  const router = useRouter()
  const setSession = useAuthStore((state) => state.setSession)

  return (
    <AuthShell
      title='登录开发者控制台'
      description='使用邮箱和密码登录以管理 API Keys、体验多协议 Playground 与查看用量账单。'
    >
      <ApiForm
        schema={signInSchema}
        defaultValues={{ email: '', password: '' }}
        submitText='登录'
        successText='登录成功'
        onSubmit={(values) => authApi.login(values)}
        onDone={({ data }) => {
          setSession(toSession(data))
          void router.navigate({ href: safeRedirect(redirect) })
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
        <Link to='/register' className='underline underline-offset-4'>
          注册新账号
        </Link>
        <Link to='/activate' className='underline underline-offset-4'>
          通过邀请激活账号
        </Link>
      </div>
    </AuthShell>
  )
}

const registerSchema = z
  .object({
    email: emailSchema,
    display_name: requiredText('显示名称', 120),
    billing_currency: currencySchema,
    password: newPasswordSchema,
    confirmation: z.string(),
    registration_token: z.string().trim().max(128),
  })
  .refine((val) => val.password === val.confirmation, {
    path: ['confirmation'],
    error: '两次填写的密码不一致',
  })

export function RegisterPage() {
  const navigate = useNavigate()
  const setSession = useAuthStore((state) => state.setSession)

  return (
    <AuthShell
      title='注册开发者账号'
      description='注册后系统会自动为你创建个人工作空间与默认计费账户。'
    >
      <ApiForm
        schema={registerSchema}
        defaultValues={{
          email: '',
          display_name: '',
          billing_currency: 'USD',
          password: '',
          confirmation: '',
          registration_token: '',
        }}
        submitText='注册并登录'
        successText='注册成功'
        onSubmit={({
          confirmation: _confirmation,
          registration_token,
          ...values
        }) =>
          authApi.register({
            ...values,
            ...(registration_token ? { registration_token } : {}),
          })
        }
        onDone={({ data }) => {
          setSession(toSession(data))
          void navigate({ to: '/' })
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
              />
            </div>
            <TextField control={control} name='display_name' label='显示名称' />
            <TextField
              control={control}
              name='billing_currency'
              label='默认币种'
              placeholder='USD'
            />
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
              <TextField
                control={control}
                name='registration_token'
                label='注册令牌（若平台开启限制则必填）'
              />
            </div>
          </>
        )}
      </ApiForm>
      <div className='text-center text-xs text-muted-foreground'>
        已有账号？
        <Link to='/sign-in' className='ml-1 underline underline-offset-4'>
          返回登录
        </Link>
      </div>
    </AuthShell>
  )
}

const activateSchema = z.object({
  invitation_token: z.string().trim().min(24, '请填写有效的邀请令牌').max(128),
  email: emailSchema,
  display_name: requiredText('显示名称', 120),
  billing_currency: currencySchema,
  password: newPasswordSchema,
})

export function ActivatePage({ initialToken }: { initialToken?: string }) {
  const navigate = useNavigate()
  const setSession = useAuthStore((state) => state.setSession)
  const [preview, setPreview] = useState<ActivationPreview | null>(null)
  const [confirmEnterprise, setConfirmEnterprise] = useState(true)
  const [previewError, setPreviewError] = useState<string | null>(null)

  const previewMutation = useMutation({
    mutationFn: (token: string) =>
      authApi.previewUserInvitation({ invitation_token: token }),
    onSuccess: ({ data }) => {
      setPreview(data)
      setPreviewError(null)
    },
    onError: (err) => {
      setPreview(null)
      setPreviewError(describeError(err).message)
    },
  })

  const { mutate: triggerPreview } = previewMutation

  useEffect(() => {
    if (initialToken && initialToken.length >= 24) {
      triggerPreview(initialToken)
    }
  }, [initialToken, triggerPreview])

  return (
    <AuthShell
      title='激活受邀账号'
      description='输入管理员签发的邀请令牌并设置登录密码以激活账号。'
    >
      {preview && (
        <Alert>
          <AlertTitle>邀请验证通过</AlertTitle>
          <AlertDescription>
            邮箱：{preview.email}
            {preview.enterprise_opening
              ? ` · 将自动成为企业「${preview.enterprise_opening.name}」所有者`
              : ''}
          </AlertDescription>
        </Alert>
      )}
      {previewError && (
        <Alert variant='destructive'>
          <AlertTitle>邀请预览失败</AlertTitle>
          <AlertDescription>{previewError}</AlertDescription>
        </Alert>
      )}
      <ApiForm
        key={preview?.email ?? 'initial'}
        schema={activateSchema}
        defaultValues={{
          invitation_token: initialToken ?? '',
          email: preview?.email ?? '',
          display_name: preview?.display_name ?? '',
          billing_currency:
            preview?.enterprise_opening?.billing_currency ?? 'USD',
          password: '',
        }}
        submitText='激活并登录'
        successText='账号已激活'
        onSubmit={(values) =>
          authApi.acceptUserInvitation({
            ...values,
            ...(preview?.enterprise_opening
              ? { confirm_enterprise_owner: confirmEnterprise }
              : {}),
          })
        }
        onDone={({ data }) => {
          setSession(toSession(data))
          void navigate({ to: '/' })
        }}
      >
        {({ control, getValues }) => (
          <>
            <div className='full space-y-2'>
              <TextField
                control={control}
                name='invitation_token'
                label='邀请令牌'
              />
              <Button
                type='button'
                size='sm'
                variant='outline'
                disabled={previewMutation.isPending}
                onClick={() => {
                  const token = getValues('invitation_token').trim()
                  if (token) previewMutation.mutate(token)
                }}
              >
                {previewMutation.isPending ? '验证中…' : '验证令牌'}
              </Button>
            </div>
            <div className='full'>
              <TextField
                control={control}
                name='email'
                label='邮箱'
                type='email'
              />
            </div>
            <TextField control={control} name='display_name' label='显示名称' />
            <TextField
              control={control}
              name='billing_currency'
              label='个人币种'
            />
            <div className='full'>
              <PasswordField
                control={control}
                name='password'
                label='设置密码'
                autoComplete='new-password'
              />
            </div>
            {preview?.enterprise_opening && (
              <div className='full flex items-center gap-2'>
                <Checkbox
                  id='confirm-ent'
                  checked={confirmEnterprise}
                  onCheckedChange={(checked) =>
                    setConfirmEnterprise(checked === true)
                  }
                />
                <Label htmlFor='confirm-ent' className='text-xs'>
                  确认开通企业「{preview.enterprise_opening.name}」并担任所有者
                </Label>
              </div>
            )}
          </>
        )}
      </ApiForm>
      <div className='text-center text-xs text-muted-foreground'>
        <Link to='/sign-in' className='underline underline-offset-4'>
          返回登录
        </Link>
      </div>
    </AuthShell>
  )
}

export function JoinOrgPage({ initialToken }: { initialToken?: string }) {
  const navigate = useNavigate()
  const session = useAuthStore((state) => state.session)
  const [token, setToken] = useState(initialToken ?? '')
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mutation = useMutation({
    mutationFn: (value: string) => orgsApi.acceptInvitation(value),
    onSuccess: () => {
      setDone(true)
      setError(null)
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <AuthShell
      title='接受组织邀请'
      description='输入组织邀请令牌，将当前账号加入目标企业或团队工作空间。'
    >
      {!session ? (
        <div className='space-y-3'>
          <p className='text-sm text-muted-foreground'>
            请先登录开发者账号，再接受组织邀请。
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
            <input
              id='join-token'
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder='粘贴邀请令牌…'
              className='flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-xs'
            />
          </div>
          <Button
            className='w-full'
            disabled={!token.trim() || mutation.isPending}
            onClick={() => mutation.mutate(token.trim())}
          >
            {mutation.isPending ? '提交中…' : '接受邀请并加入'}
          </Button>
        </div>
      )}
    </AuthShell>
  )
}
