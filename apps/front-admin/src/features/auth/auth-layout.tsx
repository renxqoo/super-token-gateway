import { type ReactNode } from 'react'
import { Logo } from '@gateway/console-ui/chrome/logo'

type AuthLayoutProps = {
  children: ReactNode
  wide?: boolean
}

export function AuthLayout({ children, wide = false }: AuthLayoutProps) {
  return (
    <div className='flex min-h-svh flex-col items-center justify-center bg-[var(--bg-surface-subtle)] px-4 py-10'>
      <div
        className={
          wide ? 'w-full max-w-4xl space-y-6' : 'w-full max-w-md space-y-6'
        }
      >
        <div className='flex items-center justify-center gap-2.5'>
          <Logo />
          <div className='leading-tight'>
            <p className='text-[15px] font-bold tracking-tight text-[var(--text-primary)]'>
              Super Token Gateway
            </p>
            <p className='text-[12px] text-[var(--text-muted)]'>
              平台控制面 v6
            </p>
          </div>
        </div>
        <div className='token-card p-6'>{children}</div>
      </div>
    </div>
  )
}
