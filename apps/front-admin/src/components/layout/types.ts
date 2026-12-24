import { type LinkProps } from '@tanstack/react-router'

export type NavBadgeKey =
  | 'unhealthy_channels'
  | 'manual_review_async_tasks'
  | 'open_usage_monitor_findings'
  | 'pending_enterprise_applications'

export type NavBadgeTone = 'danger' | 'warning' | 'brand'

type BaseNavItem = {
  title: string
  icon?: React.ElementType
  badgeKey?: NavBadgeKey
  badgeTone?: NavBadgeTone
}

type NavLink = BaseNavItem & {
  url: LinkProps['to']
  activePrefixes?: readonly string[]
  items?: never
}

type NavCollapsible = BaseNavItem & {
  items: (BaseNavItem & { url: LinkProps['to'] })[]
  url?: never
}

type NavItem = NavCollapsible | NavLink

type NavGroup = {
  title: string
  items: NavItem[]
}

export type { NavGroup, NavItem, NavCollapsible, NavLink }
