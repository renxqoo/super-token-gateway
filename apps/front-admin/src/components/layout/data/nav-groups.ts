import {
  Building2,
  Cable,
  ClipboardCheck,
  Coins,
  CreditCard,
  FileSearch,
  Gauge,
  Gift,
  HeartPulse,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  Mail,
  Percent,
  ReceiptText,
  Route,
  ScrollText,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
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
      { title: '协议调试台', url: '/playground', icon: Terminal },
    ],
  },
  {
    title: '客户与租户',
    items: [
      { title: '客户与账户', url: '/orgs', icon: Building2 },
      {
        title: '组织申请',
        url: '/enterprise-applications',
        icon: ClipboardCheck,
        badgeKey: 'pending_enterprise_applications',
        badgeTone: 'brand',
      },
      { title: '账号与管理员', url: '/users', icon: Users },
      { title: '全局 API Key', url: '/api-keys', icon: KeyRound },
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
    title: '模型与定价',
    items: [
      { title: '渠道与密钥池', url: '/channels', icon: Cable },
      {
        title: '渠道健康看板',
        url: '/channel-health',
        icon: HeartPulse,
        badgeKey: 'unhealthy_channels',
        badgeTone: 'danger',
      },
      { title: '模型与路由', url: '/models', icon: Route },
      { title: '定价中心', url: '/pricing', icon: Percent },
      { title: '币种与汇率', url: '/currencies', icon: Coins },
    ],
  },
  {
    title: '观测与风控',
    items: [
      { title: '请求日志与账单', url: '/request-logs', icon: FileSearch },
      {
        title: '异步任务',
        url: '/async-tasks',
        icon: ListChecks,
        badgeKey: 'manual_review_async_tasks',
        badgeTone: 'warning',
      },
      {
        title: '异常用量监控',
        url: '/usage-monitor',
        icon: ShieldAlert,
        badgeKey: 'open_usage_monitor_findings',
        badgeTone: 'danger',
      },
      { title: '邮件投递日志', url: '/mail-jobs', icon: Send },
      { title: '审计日志', url: '/audit-logs', icon: ScrollText },
    ],
  },
  {
    title: '系统设置',
    items: [
      { title: '基础与赠金', url: '/settings/general', icon: Settings },
      { title: '风控与准入', url: '/settings/risk', icon: ShieldCheck },
      { title: '监控阈值', url: '/settings/monitor', icon: Gauge },
      { title: 'SMTP 邮件配置', url: '/settings/mail', icon: Mail },
      { title: '账号安全', url: '/account', icon: UserCheck },
    ],
  },
]
