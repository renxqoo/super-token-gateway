import { type ComponentType, type ReactNode } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { EmbeddedPageProvider } from '../context/embedded-page'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs'

export type PageTab = {
  value: string
  label: string
  badge?: ReactNode
  content: ReactNode
}

export type PageShellProps = {
  title: string
  description?: ReactNode
  actions?: ReactNode
  children: ReactNode
}

function DefaultPageShell({
  title,
  description,
  actions,
  children,
}: PageShellProps) {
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

export type TabbedPageLayoutProps = {
  title: string
  description?: ReactNode
  actions?: ReactNode
  ariaLabel?: string
  defaultTab: string
  tabs: readonly PageTab[]
  layout?: ComponentType<PageShellProps>
}

export function TabbedPageLayout({
  title,
  description,
  actions,
  ariaLabel,
  defaultTab,
  tabs,
  layout: Shell = DefaultPageShell,
}: TabbedPageLayoutProps) {
  const search = useSearch({ strict: false }) as Record<string, unknown>
  const navigate = useNavigate()
  const rawTab = typeof search.tab === 'string' ? search.tab : undefined
  const activeTab =
    rawTab && tabs.some((item) => item.value === rawTab) ? rawTab : defaultTab

  const current = tabs.find((item) => item.value === activeTab) ?? tabs[0]

  return (
    <Shell title={title} description={description} actions={actions}>
      <Tabs
        value={activeTab}
        onValueChange={(next) => {
          void navigate({
            to: '.',
            search: ((prev: Record<string, unknown>) => {
              const updated = { ...prev }
              if (next === defaultTab) {
                delete updated.tab
              } else {
                updated.tab = next
              }
              return updated
            }) as never,
          })
        }}
        className='gap-5'
      >
        <TabsList
          variant='underline'
          aria-label={ariaLabel ?? title}
          className='no-scrollbar overflow-x-auto'
        >
          {tabs.map((item) => (
            <TabsTrigger key={item.value} value={item.value}>
              <span>{item.label}</span>
              {item.badge}
            </TabsTrigger>
          ))}
        </TabsList>
        {current && (
          <TabsContent key={current.value} value={current.value}>
            <EmbeddedPageProvider>{current.content}</EmbeddedPageProvider>
          </TabsContent>
        )}
      </Tabs>
    </Shell>
  )
}
