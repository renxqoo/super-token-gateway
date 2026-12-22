import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { quickstartApi } from '@/api'
import { useLayout } from '@/context/layout-provider'
import {
  Sidebar,
  SidebarContent,
  SidebarHeader,
  SidebarRail,
} from '@/components/ui/sidebar'
import { AppTitle } from './app-title'
import { navGroups } from './data/nav-groups'
import { NavGroup } from './nav-group'

export function AppSidebar() {
  const { collapsible, variant } = useLayout()
  const statusQuery = useQuery({
    queryKey: ['quickstart-status'],
    queryFn: () => quickstartApi.getStatus(),
    retry: false,
  })
  const hideQuickstart = statusQuery.data?.initialized === true
  const visibleGroups = useMemo(
    () =>
      hideQuickstart
        ? navGroups.map((group) => ({
            ...group,
            items: group.items.filter((item) => item.url !== '/quickstart'),
          }))
        : navGroups,
    [hideQuickstart]
  )

  return (
    <Sidebar collapsible={collapsible} variant={variant}>
      <SidebarHeader>
        <AppTitle />
      </SidebarHeader>
      <SidebarContent>
        {visibleGroups.map((group) => (
          <NavGroup key={group.title} {...group} />
        ))}
      </SidebarContent>
      <SidebarRail />
    </Sidebar>
  )
}
