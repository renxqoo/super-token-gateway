import {
  Building2,
  Cable,
  Coins,
  CreditCard,
  FileSearch,
  Gift,
  HeartPulse,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  Percent,
  ReceiptText,
  Rocket,
  Route,
  ScrollText,
  Settings,
  ShieldAlert,
  Terminal,
  UserCheck,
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
      { title: '渠道健康看板', url: '/channel-health', icon: HeartPulse },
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
    title: '观测与风控',
    items: [
      { title: '请求日志与账单', url: '/request-logs', icon: FileSearch },
      { title: '异步任务', url: '/async-tasks', icon: ListChecks },
      { title: '全局 API Key', url: '/api-keys', icon: KeyRound },
      { title: '异常用量监控', url: '/usage-monitor', icon: ShieldAlert },
      { title: '审计日志', url: '/audit-logs', icon: ScrollText },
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
    title: '租户与系统',
    items: [
      { title: '组织与钱包', url: '/orgs', icon: Building2 },
      { title: '用户管理', url: '/users', icon: Users },
      { title: '平台设置', url: '/settings', icon: Settings },
      { title: '账号安全', url: '/account', icon: UserCheck },
    ],
  },
]
