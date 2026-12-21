import { type ReactNode } from 'react'

type PageLayoutProps = {
  title: string
  description?: ReactNode
  actions?: ReactNode
  children: ReactNode
}

export function PageLayout({
  title,
  description,
  actions,
  children,
}: PageLayoutProps) {
  return (
    <div className='space-y-6'>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div className='space-y-1'>
          <h1 className='text-2xl font-bold tracking-tight'>{title}</h1>
          {description && (
            <div className='text-sm text-muted-foreground'>{description}</div>
          )}
        </div>
        {actions && <div className='flex flex-wrap gap-2'>{actions}</div>}
      </div>
      {children}
    </div>
  )
}
