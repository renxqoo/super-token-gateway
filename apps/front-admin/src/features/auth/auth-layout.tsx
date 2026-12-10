import { type ReactNode } from 'react'
import { Logo } from '@/assets/logo'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'

type AuthLayoutProps = {
  title: string
  description: string
  footer: ReactNode
  children: ReactNode
}

export function AuthLayout({
  title,
  description,
  footer,
  children,
}: AuthLayoutProps) {
  return (
    <main className='grid min-h-svh place-items-center p-4'>
      <div className='w-full max-w-md space-y-6'>
        <div className='flex items-center justify-center'>
          <Logo className='me-2' />
          <span className='text-xl font-medium'>
            Super Token Gateway 管理后台
          </span>
        </div>
        <Card>
          <CardHeader>
            <CardTitle>
              <h1>{title}</h1>
            </CardTitle>
            <CardDescription>{description}</CardDescription>
          </CardHeader>
          <CardContent>{children}</CardContent>
          <CardFooter className='text-sm text-muted-foreground'>
            {footer}
          </CardFooter>
        </Card>
      </div>
    </main>
  )
}
