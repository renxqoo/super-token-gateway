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
        <div className='min-w-0 space-y-1'>
          <h1 className='text-[22px] leading-[30px] font-bold tracking-[-0.02em] text-[var(--text-primary)]'>
            {title}
          </h1>
          {description && (
            <div className='text-[13.5px] leading-[20px] text-[var(--text-muted)]'>
              {description}
            </div>
          )}
        </div>
        {actions && (
          <div className='flex shrink-0 flex-wrap items-center gap-2'>
            {actions}
          </div>
        )}
      </div>
      {children}
    </div>
  )
}
