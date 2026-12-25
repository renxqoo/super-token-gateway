import { type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useRouterState } from '@tanstack/react-router'
import { opsApi } from '@/api'
import { cn } from '@gateway/console-ui/lib/utils'
import { SidebarTrigger } from '@gateway/console-ui/ui/sidebar'
import { Bell } from 'lucide-react'
import { useTodoDrawer } from '@/context/todo-drawer-context'
import { resolveBreadcrumb } from './route-title'

type HeaderProps = React.HTMLAttributes<HTMLElement> & {
  fixed?: boolean
  leading?: ReactNode
  ref?: React.Ref<HTMLElement>
}

export function Header({
  className,
  fixed,
  leading,
  children,
  ...props
}: HeaderProps) {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  })
  const breadcrumb = resolveBreadcrumb(pathname)
  const { openTodoDrawer } = useTodoDrawer()

  const actionItemsQuery = useQuery({
    queryKey: ['admin-action-items'],
    queryFn: () => opsApi.getActionItems(),
    retry: false,
    staleTime: 30_000,
  })

  const settingsQuery = useQuery({
    queryKey: ['admin-settings'],
    queryFn: () => opsApi.getSettings(),
    retry: false,
    staleTime: 60_000,
  })

  const reportingCurrency =
    settingsQuery.data?.settings.reporting_base_currency ??
    settingsQuery.data?.settings.default_settlement_currency ??
    'USD'
  const todoCount = actionItemsQuery.data?.total_count ?? 0

  return (
    <header
      className={cn(
        'z-20 h-[56px] shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]',
        fixed && 'sticky top-0 w-full',
        className
      )}
      {...props}
    >
      <div className='flex h-full items-center justify-between gap-4 px-5 lg:px-8'>
        <div className='flex min-w-0 items-center gap-2.5 text-[13px]'>
          <SidebarTrigger
            variant='outline'
            className='size-8 shrink-0 md:hidden'
          />
          <span className='hidden whitespace-nowrap text-[var(--text-muted)] sm:inline'>
            {breadcrumb.group}
          </span>
          <span className='hidden text-[var(--border-strong)] sm:inline'>
            /
          </span>
          <span className='truncate font-semibold text-[var(--text-primary)]'>
            {breadcrumb.title}
          </span>
        </div>

        <div className='flex shrink-0 items-center gap-2.5'>
          {leading}
          <div
            className='hidden h-9 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[12px] font-medium text-[var(--text-secondary)] xl:flex'
            title='平台报表统一折算基准币种'
          >
            <span className='text-[var(--text-muted)]'>基准:</span>
            <span className='font-mono-tabular font-semibold text-[var(--text-primary)]'>
              {reportingCurrency}
            </span>
          </div>
          <button
            type='button'
            onClick={openTodoDrawer}
            aria-label='系统告警'
            className='hover-surface-muted relative flex size-9 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]'
          >
            <Bell className='size-4' />
            {todoCount > 0 && (
              <span className='font-mono-tabular absolute -top-1 -right-1 rounded-full bg-[var(--status-danger)] px-1.5 py-0.5 text-[10px] leading-none font-bold text-white'>
                {todoCount > 99 ? '99+' : todoCount}
              </span>
            )}
          </button>
          {children}
        </div>
      </div>
    </header>
  )
}
