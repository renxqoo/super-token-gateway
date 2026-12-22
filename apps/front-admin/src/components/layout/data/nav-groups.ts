import {
  Building2,
  Cable,
  Coins,
  CreditCard,
  Gift,
  LayoutDashboard,
  Percent,
  ReceiptText,
  Rocket,
  Route,
  ScrollText,
  Settings,
  Terminal,
  Users,
} from 'lucide-react'
import { type NavGroup } from '../types'

export const navGroups: NavGroup[] = [
  {
    title: '工作台',
    items: [
      { title: '经营概览', url: '/', icon: LayoutDashboard },
      { title: '60秒快速向导', url: '/quickstart', icon: Rocket },
      { title: '协议调试台', url: '/playground', icon: Terminal },
    ],
  },
  {
    title: '供给与模型',
    items: [
      { title: '渠道与密钥池', url: '/channels', icon: Cable },
      { title: '模型与路由', url: '/models', icon: Route },
    ],
  },
  {
    title: '定价与币种',
    items: [
      { title: '定价中心', url: '/pricing', icon: Percent },
      { title: '币种与汇率', url: '/currencies', icon: Coins },
    ],
  },
  {
    title: '商业化与账务',
    items: [
      { title: '订单与退款', url: '/orders', icon: ReceiptText },
      { title: '订阅套餐', url: '/plans', icon: CreditCard },
      { title: '兑换码与返佣', url: '/growth', icon: Gift },
    ],
  },
  {
    title: '租户与运维',
    items: [
      { title: '组织与钱包', url: '/orgs', icon: Building2 },
      { title: '用户管理', url: '/users', icon: Users },
      { title: '平台设置', url: '/settings', icon: Settings },
      { title: '审计日志', url: '/audit-logs', icon: ScrollText },
    ],
  },
]
