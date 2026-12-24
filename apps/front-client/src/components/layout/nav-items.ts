import { type ComponentType } from 'react'
import { type LinkProps } from '@tanstack/react-router'
import {
  Activity,
  Bell,
  BookOpen,
  Building2,
  CreditCard,
  FileSearch,
  KeyRound,
  LayoutDashboard,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Terminal,
} from 'lucide-react'

export type NavItem = {
  title: string
  url: LinkProps['to']
  icon: ComponentType<{ className?: string }>
  adminOnly?: boolean
}

export type NavGroup = {
  title: string
  items: NavItem[]
}

export const clientNavGroups: NavGroup[] = [
  {
    title: '开发与模型',
    items: [
      { title: '概览', url: '/', icon: LayoutDashboard },
      { title: '模型市场', url: '/models', icon: Sparkles },
      { title: 'Playground', url: '/playground', icon: Terminal },
      { title: 'API 文档', url: '/docs', icon: BookOpen },
    ],
  },
  {
    title: '密钥与观测',
    items: [
      { title: 'API Keys', url: '/keys', icon: KeyRound },
      { title: '用量与明细', url: '/usage', icon: Activity },
      { title: '请求日志与任务', url: '/logs', icon: FileSearch },
      {
        title: '账单与充值',
        url: '/billing',
        icon: CreditCard,
        adminOnly: true,
      },
    ],
  },
  {
    title: '路由与风控',
    items: [
      { title: '路由偏好', url: '/preferences', icon: SlidersHorizontal },
      { title: '告警中心', url: '/alerts', icon: Bell, adminOnly: true },
    ],
  },
  {
    title: '账户与设置',
    items: [
      { title: '组织与团队', url: '/organization', icon: Building2 },
      { title: '账号与安全', url: '/account', icon: ShieldCheck },
    ],
  },
]
