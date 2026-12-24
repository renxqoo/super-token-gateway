import { type ReactNode } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { EmbeddedPageProvider, PageLayout } from './page-layout'

type PageTab = {
  value: string
  label: string
  badge?: ReactNode
  content: ReactNode
}

type TabbedPageLayoutProps = {
  title: string
  description?: string
  actions?: ReactNode
  ariaLabel?: string
  defaultTab: string
  tabs: readonly PageTab[]
}

export function TabbedPageLayout({
  title,
  description,
  actions,
  ariaLabel,
  defaultTab,
  tabs,
}: TabbedPageLayoutProps) {
  const search = useSearch({ strict: false }) as Record<string, unknown>
  const navigate = useNavigate()
  const rawTab = typeof search.tab === 'string' ? search.tab : undefined
  const activeTab =
    rawTab && tabs.some((item) => item.value === rawTab) ? rawTab : defaultTab

  const current = tabs.find((item) => item.value === activeTab) ?? tabs[0]

  return (
    <PageLayout title={title} description={description} actions={actions}>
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
    </PageLayout>
  )
}
