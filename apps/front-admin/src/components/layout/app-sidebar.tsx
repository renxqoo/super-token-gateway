import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { opsApi, quickstartApi } from '@/api'
import { useLayout } from '@gateway/console-ui/context/layout-provider'
import { cn } from '@gateway/console-ui/lib/utils'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
  useSidebar,
} from '@gateway/console-ui/ui/sidebar'
import { ArrowUpRight, PanelLeftOpen, Zap } from 'lucide-react'
import { AppTitle } from './app-title'
import { navGroups } from './data/nav-groups'
import { NavGroup, type NavBadgeCounts } from './nav-group'

export function AppSidebar() {
  const { collapsible, variant } = useLayout()
  const { state, setOpenMobile, toggleSidebar } = useSidebar()
  const collapsed = state === 'collapsed'

  const statusQuery = useQuery({
    queryKey: ['quickstart-status'],
    queryFn: () => quickstartApi.getStatus(),
    retry: false,
    staleTime: 60_000,
  })

  const actionItemsQuery = useQuery({
    queryKey: ['admin-action-items'],
    queryFn: () => opsApi.getActionItems(),
    retry: false,
    staleTime: 30_000,
  })

  const badgeCounts: NavBadgeCounts = useMemo(() => {
    const counts = actionItemsQuery.data?.counts
    if (!counts) return {}
    return {
      unhealthy_channels: counts.unhealthy_channels,
      manual_review_async_tasks: counts.manual_review_async_tasks,
      open_usage_monitor_findings: counts.open_usage_monitor_findings,
      pending_enterprise_applications:
        counts.pending_enterprise_applications ?? 0,
    }
  }, [actionItemsQuery.data])

  const showQuickstart = statusQuery.data?.initialized === false

  return (
    <Sidebar collapsible={collapsible} variant={variant}>
      <SidebarHeader className='p-0'>
        <AppTitle />
      </SidebarHeader>
      <SidebarContent className='gap-1 py-2'>
        {navGroups.map((group) => (
          <NavGroup key={group.title} {...group} badgeCounts={badgeCounts} />
        ))}
      </SidebarContent>
      <SidebarFooter className='gap-1.5 border-t border-[var(--border-subtle)] px-3 py-2'>
        {showQuickstart && (
          <Link
            to='/quickstart'
            onClick={() => setOpenMobile(false)}
            title='60秒快速向导'
            className={cn(
              'hover-brand-soft flex items-center gap-2 rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft)] px-2.5 py-1.5 text-[13px] font-medium text-[var(--brand-on-soft)] transition-colors',
              collapsed ? 'justify-center px-0' : 'justify-between'
            )}
          >
            <span className='flex min-w-0 items-center gap-2'>
              <Zap className='size-3.5 shrink-0 text-[var(--brand-text)]' />
              {!collapsed && <span className='truncate'>60秒快速向导</span>}
            </span>
            {!collapsed && (
              <ArrowUpRight className='size-3.5 shrink-0 opacity-80' />
            )}
          </Link>
        )}
        {collapsed ? (
          <button
            type='button'
            onClick={toggleSidebar}
            aria-label='展开侧边栏'
            title='展开侧边栏 (⌘B)'
            className='hover-surface-muted mx-auto flex size-8 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]'
          >
            <PanelLeftOpen className='size-4' />
          </button>
        ) : (
          <div
            className='flex items-center gap-2 px-2 py-0.5 text-xs text-[var(--text-muted)]'
            title='网关在线 · 平台控制面 v6'
          >
            <span
              aria-hidden='true'
              className='size-2 shrink-0 rounded-full bg-[var(--status-success)]'
            />
            <span className='font-mono-tabular truncate'>
              网关在线 · 平台控制面 v6
            </span>
          </div>
        )}
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}
