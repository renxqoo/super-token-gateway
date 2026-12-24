import { createContext, useContext, type ReactNode } from 'react'
import { Header } from '@/components/layout/header'
import { Main } from '@/components/layout/main'
import { ProfileDropdown } from '@/components/profile-dropdown'
import { Search } from '@/components/search'
import { ThemeSwitch } from '@/components/theme-switch'

const EmbeddedPageContext = createContext(false)

export function EmbeddedPageProvider({ children }: { children: ReactNode }) {
  return (
    <EmbeddedPageContext.Provider value={true}>
      {children}
    </EmbeddedPageContext.Provider>
  )
}

type PageLayoutProps = {
  title: string
  description?: string
  actions?: ReactNode
  children: ReactNode
}

export function PageLayout({
  title,
  description,
  actions,
  children,
}: PageLayoutProps) {
  const embedded = useContext(EmbeddedPageContext)
  if (embedded) {
    return (
      <div className='flex flex-1 flex-col gap-5'>
        {(description || actions) && (
          <div className='flex flex-wrap items-center justify-between gap-3'>
            {description && (
              <p className='text-[13px] text-[var(--text-muted)]'>
                {description}
              </p>
            )}
            {actions && (
              <div className='ms-auto flex flex-wrap gap-2'>{actions}</div>
            )}
          </div>
        )}
        {children}
      </div>
    )
  }
  return (
    <>
      <Header
        fixed
        leading={<Search placeholder='搜索页面、模型、组织或命令…' />}
      >
        <ThemeSwitch />
        <ProfileDropdown />
      </Header>
      <Main fluid className='flex flex-1 flex-col gap-6'>
        <div className='flex flex-wrap items-start justify-between gap-4'>
          <div className='min-w-0'>
            <h1 className='text-[22px] leading-[30px] font-bold tracking-[-0.02em] text-[var(--text-primary)]'>
              {title}
            </h1>
            {description && (
              <p className='mt-1 text-[13.5px] leading-[20px] text-[var(--text-muted)]'>
                {description}
              </p>
            )}
          </div>
          {actions && (
            <div className='flex max-w-full min-w-0 flex-wrap items-center gap-2.5'>
              {actions}
            </div>
          )}
        </div>
        {children}
      </Main>
    </>
  )
}
