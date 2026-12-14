import {
  ArrowLeftRight,
  ArrowRightLeft,
  Building2,
  Cable,
  CircleDollarSign,
  Coins,
  FileText,
  HeartPulse,
  KeyRound,
  Landmark,
  LayoutDashboard,
  LifeBuoy,
  Percent,
  Puzzle,
  ReceiptText,
  Route,
  Scale,
  ScrollText,
  Server,
  Settings2,
  Terminal,
  Users,
  Wallet,
} from 'lucide-react'
import { type NavGroup } from '../types'

export const navGroups: NavGroup[] = [
  {
    title: '工作台',
    items: [{ title: '经营概览', url: '/', icon: LayoutDashboard }],
  },
  {
    title: '客户与组织',
    items: [
      { title: '用户与邀请', url: '/users', icon: Users },
      { title: '组织与企业', url: '/organizations', icon: Building2 },
      { title: '计费账户', url: '/billing-accounts', icon: Wallet },
      { title: 'API Key 治理', url: '/api-keys', icon: KeyRound },
      { title: '工单支持', url: '/support', icon: LifeBuoy },
    ],
  },
  {
    title: '供给与模型',
    items: [
      { title: '上游账户', url: '/upstream-accounts', icon: Server },
      { title: '渠道管理', url: '/channels', icon: Cable },
      { title: '模型与路由', url: '/models', icon: Route },
      { title: '插件中心', url: '/plugins', icon: Puzzle },
    ],
  },
  {
    title: '定价与商业化',
    items: [
      { title: '价格与调价', url: '/pricing/rules', icon: Percent },
      { title: '积分商品与锚定价', url: '/pricing/points', icon: Coins },
      { title: '币种与汇率', url: '/pricing/fx', icon: ArrowLeftRight },
    ],
  },
  {
    title: '财务与对账',
    items: [
      {
        title: '积分订单与预收',
        url: '/finance/points',
        activePrefixes: ['/points/orders'],
        icon: ReceiptText,
      },
      {
        title: '费用与资金流水',
        url: '/finance/flows',
        icon: CircleDollarSign,
      },
      { title: '资金划转', url: '/finance/transfers', icon: ArrowRightLeft },
      { title: '资金预扣与账本', url: '/finance/ledger', icon: Landmark },
      { title: '异常与对账', url: '/finance/reconciliation', icon: Scale },
      { title: '发票管理', url: '/finance/invoices', icon: FileText },
    ],
  },
  {
    title: '运维与审计',
    items: [
      { title: '渠道 SLA 与监控', url: '/ops/health', icon: HeartPulse },
      {
        title: '请求、任务与调试',
        url: '/ops/requests',
        activePrefixes: ['/requests'],
        icon: Terminal,
      },
      { title: '审计日志', url: '/ops/audit-logs', icon: ScrollText },
      { title: '系统配置', url: '/ops/settings', icon: Settings2 },
    ],
  },
]
