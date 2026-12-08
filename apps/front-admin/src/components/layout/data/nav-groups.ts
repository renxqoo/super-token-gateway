import {
  Activity,
  Building2,
  Cable,
  CircleDollarSign,
  Coins,
  CreditCard,
  FileClock,
  HeartPulse,
  KeyRound,
  Landmark,
  LayoutDashboard,
  Puzzle,
  RefreshCw,
  Route,
  Scale,
  ScrollText,
  Server,
  ShieldCheck,
  Tags,
  Terminal,
  Users,
  Wallet,
} from 'lucide-react'
import { type NavGroup } from '../types'

export const navGroups: NavGroup[] = [
  {
    title: '总览',
    items: [{ title: '经营概览', url: '/', icon: LayoutDashboard }],
  },
  {
    title: '客户',
    items: [
      {
        title: '用户',
        icon: Users,
        items: [
          { title: '用户', url: '/users' },
          { title: '用户邀请', url: '/invitations' },
        ],
      },
      {
        title: '企业',
        icon: Building2,
        items: [
          { title: '企业开通申请', url: '/enterprise-applications' },
          { title: '平台开通企业', url: '/enterprise-openings' },
          { title: '企业状态与迁移', url: '/enterprise-operations' },
        ],
      },
      { title: '计费账户', url: '/billing-accounts', icon: Wallet },
      { title: 'API Key 治理', url: '/api-keys', icon: KeyRound },
      { title: '信用策略', url: '/credit-policy', icon: CreditCard },
    ],
  },
  {
    title: '供给与模型',
    items: [
      { title: '上游账户', url: '/upstream-accounts', icon: Server },
      { title: '渠道', url: '/channels', icon: Cable },
      {
        title: '模型',
        icon: Route,
        items: [
          { title: '模型', url: '/models' },
          { title: '模型接入', url: '/model-onboarding' },
          { title: '模型路由', url: '/model-routes' },
          { title: '路由发布', url: '/route-releases' },
        ],
      },
      {
        title: '定价',
        icon: Tags,
        items: [
          { title: '价格模板', url: '/pricing-templates' },
          { title: '客户专属价', url: '/pricing-overrides' },
          { title: '调价规则与试算', url: '/pricing-modifiers' },
          { title: '币种管理', url: '/currencies' },
          { title: '汇率管理', url: '/fx-rates' },
        ],
      },
      {
        title: '插件',
        icon: Puzzle,
        items: [
          { title: '插件中心', url: '/plugin-center' },
          { title: '插件发布', url: '/plugin-releases' },
          { title: '供应商预览', url: '/provider-preview' },
        ],
      },
    ],
  },
  {
    title: '财务',
    items: [
      { title: '费用明细', url: '/charges', icon: CircleDollarSign },
      {
        title: '积分运营',
        icon: Coins,
        items: [
          { title: '积分订单', url: '/points/orders' },
          { title: '商品与定价', url: '/points/products' },
          { title: '销售与预收', url: '/points/sales' },
        ],
      },
      { title: '资金流水', url: '/transactions', icon: Landmark },
      { title: '账本分录', url: '/ledger-entries', icon: ScrollText },
      {
        title: '请求与任务',
        icon: FileClock,
        items: [
          { title: '资金预扣', url: '/holds' },
          { title: '异步任务', url: '/async-tasks' },
          { title: '请求账务', url: '/requests' },
        ],
      },
      {
        title: '对账',
        icon: Scale,
        items: [
          { title: '对账', url: '/reconciliation' },
          { title: '企业超额', url: '/enterprise-overruns' },
        ],
      },
    ],
  },
  {
    title: '运维',
    items: [
      { title: '渠道健康', url: '/channel-health', icon: HeartPulse },
      { title: '协议调试台', url: '/playground', icon: Terminal },
      { title: '用量监控', url: '/usage-monitor', icon: Activity },
      { title: '配置同步', url: '/sync', icon: RefreshCw },
      { title: '请求日志', url: '/request-logs', icon: ScrollText },
      { title: '审计日志', url: '/audit-logs', icon: ScrollText },
      { title: '账号安全', url: '/account', icon: ShieldCheck },
    ],
  },
]
