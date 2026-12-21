import { type ComponentType } from 'react'
import { type LinkProps } from '@tanstack/react-router'
import {
  Activity,
  BookOpen,
  Building2,
  CreditCard,
  KeyRound,
  LayoutDashboard,
  ShieldCheck,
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
    title: '密钥与商业化',
    items: [
      { title: 'API Keys', url: '/keys', icon: KeyRound },
      { title: '账单与充值', url: '/billing', icon: CreditCard },
      { title: '用量与明细', url: '/usage', icon: Activity },
    ],
  },
  {
    title: '组织与账号',
    items: [
      { title: '组织与团队', url: '/organization', icon: Building2 },
      { title: '账号与安全', url: '/account', icon: ShieldCheck },
    ],
  },
]
