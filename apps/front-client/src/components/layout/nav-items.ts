import { type ComponentType } from 'react'
import { type LinkProps } from '@tanstack/react-router'
import {
  Activity,
  Bell,
  BookOpen,
  Building2,
  CreditCard,
  KeyRound,
  LayoutDashboard,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Terminal,
} from 'lucide-react'

export type NavItem = {
  title: string
  url: LinkProps['to']
  icon: ComponentType<{ className?: string }>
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
    title: '密钥与消费',
    items: [
      { title: 'API Keys', url: '/api-keys', icon: KeyRound },
      { title: '用量分析', url: '/usage', icon: Activity },
      { title: '请求与任务', url: '/logs', icon: ScrollText },
      { title: '账单与额度', url: '/billing', icon: CreditCard },
    ],
  },
  {
    title: '组织与配置',
    items: [
      { title: '组织与企业', url: '/organization', icon: Building2 },
      { title: '告警与 Webhook', url: '/alerts', icon: Bell },
      { title: '路由偏好', url: '/preferences', icon: SlidersHorizontal },
      { title: '账号安全', url: '/account', icon: ShieldCheck },
    ],
  },
]
