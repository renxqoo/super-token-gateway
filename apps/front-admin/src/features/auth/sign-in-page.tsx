import { useEffect } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { authApi, quickstartApi } from '@/api'
import { Logo } from '@gateway/console-ui/chrome/logo'
import { ApiForm, PasswordField, TextField } from '@gateway/console-ui/form'
import { safeRedirect } from '@gateway/console-ui/lib/safe-redirect'
import { emailSchema } from '@gateway/console-ui/lib/validation'
import { Activity, ArrowRight, Coins, Lock, ShieldCheck } from 'lucide-react'
import { useAuthStore } from '@/stores/auth-store'
import { resolveDocumentTitle } from '@/components/layout/route-title'

const signInSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, '请填写密码').max(128, '密码过长'),
})

type SignInPageProps = {
  redirectTo?: string
}

const CAPABILITIES = [
  {
    icon: Coins,
    title: '原生多币种与精确有理数清结算',
    description: 'USD / CNY / POINTS 实时汇率换算与零浮点误差账本',
  },
  {
    icon: Activity,
    title: '多密钥池 SLA 探测与智能自动切流',
    description: '毫秒级识别 429 / 5xx 异常，自动摘流并无缝切换备用上游',
  },
  {
    icon: ShieldCheck,
    title: 'V11 公式定价引擎与 I1–I6 资金守恒',
    description: '支持阶梯倍率、缓存折扣 DSL 与全链路资金对账校验',
  },
] as const

export function SignInPage({ redirectTo }: SignInPageProps) {
  const navigate = useNavigate()
  const setSession = useAuthStore((state) => state.setSession)

  useEffect(() => {
    document.title = resolveDocumentTitle('/sign-in')
  }, [])

  const statusQuery = useQuery({
    queryKey: ['quickstart-status'],
    queryFn: () => quickstartApi.getStatus(),
    retry: false,
  })

  useEffect(() => {
    if (
      statusQuery.data &&
      !statusQuery.data.initialized &&
      !statusQuery.data.has_super_admin
    ) {
      void navigate({ to: '/quickstart', replace: true })
    }
  }, [navigate, statusQuery.data])

  const needsSetup =
    statusQuery.data !== undefined && !statusQuery.data.initialized
  const showQuickstartLink =
    statusQuery.data !== undefined && !statusQuery.data.has_super_admin

  return (
    <div className='grid min-h-svh w-full grid-cols-12 bg-[var(--bg-canvas)]'>
      <aside
        className='relative col-span-12 hidden min-h-svh flex-col justify-between overflow-hidden border-e border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-10 py-10 lg:col-span-5 lg:flex xl:px-12'
        style={{
          backgroundImage:
            'radial-gradient(circle at 18% 15%, var(--brand-soft) 0%, transparent 62%), radial-gradient(circle at 85% 82%, var(--brand-soft) 0%, transparent 58%)',
        }}
      >
        <svg
          className='pointer-events-none absolute inset-0 size-full opacity-45'
          viewBox='0 0 640 960'
          fill='none'
          aria-hidden='true'
        >
          <path
            d='M80 180 C220 180, 260 320, 420 320'
            stroke='var(--brand-border)'
            strokeWidth='1.25'
            strokeDasharray='4 4'
          />
          <path
            d='M120 740 C260 740, 320 580, 520 580'
            stroke='var(--brand-border)'
            strokeWidth='1.25'
          />
          <path
            d='M420 320 C490 320, 520 450, 520 580'
            stroke='var(--brand-border)'
            strokeWidth='1.25'
            strokeDasharray='3 3'
          />
          <circle
            cx='80'
            cy='180'
            r='5'
            fill='var(--brand-soft)'
            stroke='var(--brand-primary)'
            strokeWidth='1.5'
          />
          <circle
            cx='420'
            cy='320'
            r='6'
            fill='var(--brand-soft)'
            stroke='var(--brand-primary)'
            strokeWidth='1.75'
          />
          <circle
            cx='520'
            cy='580'
            r='5'
            fill='var(--brand-soft)'
            stroke='var(--brand-primary)'
            strokeWidth='1.5'
          />
          <circle
            cx='120'
            cy='740'
            r='4'
            fill='var(--brand-soft)'
            stroke='var(--brand-primary)'
            strokeWidth='1.5'
          />
        </svg>

        <div className='relative z-10 flex items-center gap-3'>
          <Logo className='size-10 rounded-xl' />
          <div className='flex flex-col'>
            <span className='text-[15px] font-bold tracking-tight text-[var(--text-primary)]'>
              Super Token Gateway
            </span>
            <span className='text-[12px] font-medium text-[var(--text-secondary)]'>
              平台控制面 v6
            </span>
          </div>
        </div>

        <div className='relative z-10 my-auto flex flex-col gap-7 py-8'>
          <div className='flex flex-col gap-3'>
            <span className='inline-flex items-center gap-2 self-start rounded-full border border-[var(--brand-border)] bg-[var(--brand-soft)] px-2.5 py-1 text-[12px] font-medium text-[var(--brand-on-soft)]'>
              <span className='size-1.5 rounded-full bg-[var(--brand-primary)]' />
              企业级 AI 基础设施控制面
            </span>
            <h1 className='text-[26px] leading-snug font-bold tracking-tight text-[var(--text-primary)] xl:text-[28px]'>
              下一代多币种 AI 推理网关与清结算控制面
            </h1>
            <p className='text-[14px] leading-relaxed text-[var(--text-secondary)]'>
              为高并发大模型路由、实时多密钥池容灾与高精度金融清结算提供统一、可审计的运营工作台。
            </p>
          </div>

          <div className='flex flex-col gap-3'>
            {CAPABILITIES.map((item) => (
              <div
                key={item.title}
                className='flex items-start gap-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/90 p-4 shadow-[var(--shadow-card)] backdrop-blur-xs'
              >
                <div className='flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--brand-soft)] text-[var(--brand-primary)]'>
                  <item.icon className='size-4' />
                </div>
                <div className='flex flex-col gap-0.5'>
                  <div className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
                    {item.title}
                  </div>
                  <div className='text-[12px] leading-normal text-[var(--text-secondary)]'>
                    {item.description}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className='relative z-10 flex items-center justify-between text-[12px] text-[var(--text-muted)]'>
          <div className='flex items-center gap-2'>
            <Lock className='size-3.5' />
            <span>HttpOnly Host-Only Cookie 会话安全保护</span>
          </div>
          <span className='font-mono-tabular'>v6</span>
        </div>
      </aside>

      <main className='col-span-12 flex flex-col items-center justify-center bg-[var(--bg-canvas)] px-6 py-12 lg:col-span-7 lg:px-12'>
        <div className='flex w-full max-w-[400px] flex-col gap-5'>
          <div className='flex items-center justify-center gap-2.5 lg:hidden'>
            <Logo />
            <div className='leading-tight'>
              <div className='text-[15px] font-bold text-[var(--text-primary)]'>
                Super Token Gateway
              </div>
              <div className='text-[12px] text-[var(--text-muted)]'>
                平台控制面 v6
              </div>
            </div>
          </div>

          {needsSetup && (
            <div className='flex items-center justify-between gap-2 rounded-xl border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-3.5 py-2.5 text-[12.5px] font-medium text-[var(--status-warning)]'>
              <div className='flex items-center gap-2'>
                <span className='size-2 shrink-0 rounded-full bg-[var(--status-warning)]' />
                <span>
                  {showQuickstartLink
                    ? '平台尚未完成初始化配置 · 进入 60 秒快速向导'
                    : '平台尚未完成初始化配置，请先登录超级管理员账号'}
                </span>
              </div>
              {showQuickstartLink && (
                <Link
                  to='/quickstart'
                  className='inline-flex shrink-0 items-center gap-1 font-semibold underline'
                >
                  <span>进入</span>
                  <ArrowRight className='size-3.5' />
                </Link>
              )}
            </div>
          )}

          <div className='token-card flex flex-col gap-6 rounded-2xl p-8'>
            <div className='flex flex-col gap-1.5'>
              <h2 className='text-[22px] leading-snug font-bold tracking-tight text-[var(--text-primary)]'>
                管理员登录
              </h2>
              <p className='text-[13.5px] leading-normal text-[var(--text-secondary)]'>
                使用平台超级管理员账号登录管理后台
              </p>
            </div>

            <ApiForm
              schema={signInSchema}
              defaultValues={{ email: '', password: '' }}
              submitText='登录管理后台'
              submitIcon={<ArrowRight aria-hidden='true' className='size-4' />}
              fullWidthSubmit
              footerClassName='pt-1'
              successText='登录成功'
              onSubmit={(values) => authApi.login(values)}
              onDone={({ data }) => {
                setSession({ user: data.user, session: data.session })
                if (needsSetup) {
                  void navigate({ to: '/quickstart', replace: true })
                  return
                }
                const target = safeRedirect(redirectTo)
                void navigate({ href: target, replace: true })
              }}
            >
              {({ control }) => (
                <div className='full space-y-4'>
                  <TextField
                    control={control}
                    name='email'
                    label='管理员邮箱'
                    type='email'
                    placeholder='admin@example.com'
                    autoComplete='username'
                    inputClassName='font-mono-tabular h-10 px-3.5 text-[13.5px]'
                  />
                  <PasswordField
                    control={control}
                    name='password'
                    label='密码'
                    autoComplete='current-password'
                    placeholder='请输入管理员密码'
                    inputClassName='h-10 ps-3.5 text-[13.5px]'
                  />
                </div>
              )}
            </ApiForm>

            <div className='flex items-center justify-between border-t border-[var(--border-subtle)] pt-4 text-[12px] text-[var(--text-muted)]'>
              <span>仅限平台超级管理员访问</span>
              <span className='font-mono-tabular'>HttpOnly Cookie</span>
            </div>
          </div>

          {showQuickstartLink && (
            <div className='text-center text-[12.5px] text-[var(--text-muted)]'>
              <Link
                to='/quickstart'
                className='font-medium text-[var(--brand-text)] underline underline-offset-4 hover:opacity-80'
              >
                首次部署？前往 60 秒快速向导
              </Link>
            </div>
          )}

          <p className='text-center text-[12px] text-[var(--text-muted)]'>
            受组织安全策略保护 · 所有管理操作均记录不可篡改审计日志
          </p>
        </div>
      </main>
    </div>
  )
}
