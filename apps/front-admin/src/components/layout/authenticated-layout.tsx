import { useEffect } from 'react'
import { Outlet, useRouterState } from '@tanstack/react-router'
import { getCookie } from '@/lib/cookies'
import { cn } from '@/lib/utils'
import { LayoutProvider } from '@/context/layout-provider'
import { SearchProvider } from '@/context/search-provider'
import { TodoDrawerProvider } from '@/context/todo-drawer-context'
import { useCurrencies } from '@/hooks/use-currencies'
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar'
import { AppSidebar } from '@/components/layout/app-sidebar'
import { GlobalTodoDrawer } from '@/components/layout/global-todo-drawer'
import { resolveDocumentTitle } from '@/components/layout/route-title'
import { SkipToMain } from '@/components/skip-to-main'

type AuthenticatedLayoutProps = {
  children?: React.ReactNode
}

export function AuthenticatedLayout({ children }: AuthenticatedLayoutProps) {
  useCurrencies()
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  })
  useEffect(() => {
    document.title = resolveDocumentTitle(pathname)
  }, [pathname])
  const defaultOpen = getCookie('sidebar_state') !== 'false'
  return (
    <SearchProvider>
      <TodoDrawerProvider>
        <LayoutProvider>
          <SidebarProvider defaultOpen={defaultOpen}>
            <SkipToMain />
            <AppSidebar />
            <SidebarInset
              className={cn(
                '@container/content bg-[var(--bg-canvas)]',
                'has-data-[layout=fixed]:h-svh',
                'peer-data-[variant=inset]:has-data-[layout=fixed]:h-[calc(100svh-(var(--spacing)*4))]'
              )}
            >
              {children ?? <Outlet />}
            </SidebarInset>
            <GlobalTodoDrawer />
          </SidebarProvider>
        </LayoutProvider>
      </TodoDrawerProvider>
    </SearchProvider>
  )
}
