import { Link, useLocation } from '@tanstack/react-router'
import { cn } from '@gateway/console-ui/lib/utils'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@gateway/console-ui/ui/collapsible'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@gateway/console-ui/ui/dropdown-menu'
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from '@gateway/console-ui/ui/sidebar'
import { ChevronRight } from 'lucide-react'
import {
  type NavBadgeKey,
  type NavBadgeTone,
  type NavCollapsible,
  type NavGroup as NavGroupProps,
  type NavItem,
  type NavLink,
} from './types'

export type NavBadgeCounts = Partial<Record<NavBadgeKey, number>>

const BADGE_TONE_CLASSES: Record<NavBadgeTone, string> = {
  danger: 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
  warning: 'bg-[var(--status-warning-bg)] text-[var(--status-warning)]',
  brand: 'bg-[var(--brand-soft)] text-[var(--brand-on-soft)]',
}

export function NavGroup({
  title,
  items,
  badgeCounts,
}: NavGroupProps & { badgeCounts?: NavBadgeCounts }) {
  const { state, isMobile } = useSidebar()
  const href = useLocation({ select: (location) => location.href })
  return (
    <SidebarGroup className='px-2.5 py-1.5 group-data-[collapsible=icon]:items-center group-data-[collapsible=icon]:px-0'>
      <SidebarGroupLabel className='mb-1 h-6 px-2.5 text-xs font-semibold tracking-wider text-[var(--text-muted)] uppercase group-data-[collapsible=icon]:hidden'>
        {title}
      </SidebarGroupLabel>
      <SidebarMenu className='gap-0.5 group-data-[collapsible=icon]:items-center'>
        {items.map((item) => {
          const key = `${item.title}-${item.url}`

          if (!item.items) {
            return (
              <SidebarMenuLink
                key={key}
                item={item}
                href={href}
                badgeCounts={badgeCounts}
              />
            )
          }

          if (state === 'collapsed' && !isMobile) {
            return (
              <SidebarMenuCollapsedDropdown key={key} item={item} href={href} />
            )
          }

          return <SidebarMenuCollapsible key={key} item={item} href={href} />
        })}
      </SidebarMenu>
    </SidebarGroup>
  )
}

function SidebarMenuLink({
  item,
  href,
  badgeCounts,
}: {
  item: NavLink
  href: string
  badgeCounts?: NavBadgeCounts
}) {
  const { setOpenMobile } = useSidebar()
  const active = checkIsActive(href, item)
  const badgeCount = item.badgeKey ? (badgeCounts?.[item.badgeKey] ?? 0) : 0
  const badgeTone = item.badgeTone ?? 'danger'

  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        asChild
        isActive={active}
        tooltip={item.title}
        className={cn(
          'nav-item-rail h-9 gap-2.5 rounded-lg py-0 ps-3 pe-2.5 text-sm font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)]',
          active &&
            'bg-[var(--bg-sidebar-active)] font-semibold text-[var(--text-sidebar-active)] hover:bg-[var(--bg-sidebar-active)] hover:text-[var(--text-sidebar-active)]'
        )}
      >
        <Link
          to={item.url}
          onClick={() => setOpenMobile(false)}
          aria-current={active ? 'page' : undefined}
        >
          {item.icon && (
            <item.icon
              className={cn(
                'size-[17px] shrink-0',
                active ? 'text-[var(--brand-text)]' : 'text-[var(--text-muted)]'
              )}
            />
          )}
          <span className='flex-1 truncate'>{item.title}</span>
          {badgeCount > 0 && (
            <span
              className={cn(
                'font-mono-tabular ms-auto rounded-full px-1.5 py-0.5 text-xs leading-none font-semibold group-data-[collapsible=icon]:hidden',
                BADGE_TONE_CLASSES[badgeTone]
              )}
            >
              {badgeCount}
            </span>
          )}
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
}

function SidebarMenuCollapsible({
  item,
  href,
}: {
  item: NavCollapsible
  href: string
}) {
  const { setOpenMobile } = useSidebar()
  return (
    <Collapsible
      asChild
      defaultOpen={checkIsActive(href, item, true)}
      className='group/collapsible'
    >
      <SidebarMenuItem>
        <CollapsibleTrigger asChild>
          <SidebarMenuButton tooltip={item.title}>
            {item.icon && <item.icon />}
            <span>{item.title}</span>
            <ChevronRight className='ms-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90 rtl:rotate-180' />
          </SidebarMenuButton>
        </CollapsibleTrigger>
        <CollapsibleContent className='CollapsibleContent'>
          <SidebarMenuSub>
            {item.items.map((subItem) => (
              <SidebarMenuSubItem key={subItem.title}>
                <SidebarMenuSubButton
                  asChild
                  isActive={checkIsActive(href, subItem)}
                >
                  <Link to={subItem.url} onClick={() => setOpenMobile(false)}>
                    {subItem.icon && <subItem.icon />}
                    <span>{subItem.title}</span>
                  </Link>
                </SidebarMenuSubButton>
              </SidebarMenuSubItem>
            ))}
          </SidebarMenuSub>
        </CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  )
}

function SidebarMenuCollapsedDropdown({
  item,
  href,
}: {
  item: NavCollapsible
  href: string
}) {
  return (
    <SidebarMenuItem>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <SidebarMenuButton
            tooltip={item.title}
            isActive={checkIsActive(href, item, true)}
          >
            {item.icon && <item.icon />}
            <span>{item.title}</span>
            <ChevronRight className='ms-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90' />
          </SidebarMenuButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent side='right' align='start' sideOffset={4}>
          <DropdownMenuLabel>{item.title}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {item.items.map((sub) => (
            <DropdownMenuItem key={`${sub.title}-${sub.url}`} asChild>
              <Link
                to={sub.url}
                className={
                  checkIsActive(href, sub) ? 'bg-[var(--brand-soft)]' : ''
                }
              >
                {sub.icon && <sub.icon />}
                <span className='max-w-52 text-wrap'>{sub.title}</span>
              </Link>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarMenuItem>
  )
}

function checkIsActive(href: string, item: NavItem, mainNav = false) {
  const path = href.split('?')[0]
  const matches = (url: string | undefined) =>
    url !== undefined &&
    (path === url || (url !== '/' && path.startsWith(`${url}/`)))
  const matchesPrefix =
    'activePrefixes' in item &&
    !!item.activePrefixes?.some((prefix) => matches(prefix))
  return (
    matches(item.url) ||
    matchesPrefix ||
    (mainNav && !!item.items?.some(({ url }) => matches(url)))
  )
}
