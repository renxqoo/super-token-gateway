import {
  ArrowLeftRight,
  Building2,
  Cable,
  CircleDollarSign,
  Coins,
  HeartPulse,
  KeyRound,
  Landmark,
  LayoutDashboard,
  Percent,
  Puzzle,
  ReceiptText,
  Route,
  Scale,
  ScrollText,
  Server,
  Tags,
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
      { title: '价格模板', url: '/pricing/templates', icon: Tags },
      { title: '调价与专属价', url: '/pricing/rules', icon: Percent },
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
      { title: '账本与预扣任务', url: '/finance/ledger', icon: Landmark },
      { title: '对账与风控策略', url: '/finance/reconciliation', icon: Scale },
    ],
  },
  {
    title: '运维与审计',
    items: [
      { title: '渠道 SLA 与监控', url: '/ops/health', icon: HeartPulse },
      {
        title: '请求日志与调试台',
        url: '/ops/requests',
        activePrefixes: ['/requests'],
        icon: Terminal,
      },
      { title: '审计日志', url: '/ops/audit-logs', icon: ScrollText },
    ],
  },
]
