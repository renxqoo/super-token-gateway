import { type ReactNode } from 'react'
import { Logo } from '@/assets/logo'
import { Card, CardContent } from '@/components/ui/card'

type AuthLayoutProps = {
  children: ReactNode
  wide?: boolean
}

export function AuthLayout({ children, wide = false }: AuthLayoutProps) {
  return (
    <div className='flex min-h-svh flex-col items-center justify-center bg-muted/30 px-4 py-10'>
      <div
        className={
          wide ? 'w-full max-w-3xl space-y-6' : 'w-full max-w-md space-y-6'
        }
      >
        <div className='flex items-center justify-center gap-2.5'>
          <Logo className='size-7' />
          <div className='leading-tight'>
            <p className='text-base font-bold tracking-tight'>
              Super Token Gateway
            </p>
            <p className='text-xs text-muted-foreground'>平台管理后台</p>
          </div>
        </div>
        <Card>
          <CardContent className='pt-6'>{children}</CardContent>
        </Card>
      </div>
    </div>
  )
}
