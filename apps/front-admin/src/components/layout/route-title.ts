export const APP_TITLE = 'Super Token Gateway 管理后台'

type RouteMeta = {
  group: string
  title: string
}

const ROUTE_META: Record<string, RouteMeta> = {
  '/': { group: '工作台', title: '经营概览' },
  '/quickstart': { group: '工作台', title: '60 秒快速向导' },
  '/sign-in': { group: '平台认证', title: '管理员登录' },
  '/playground': { group: '工作台', title: '协议调试台' },
  '/channels': { group: '模型与定价', title: '渠道与密钥池' },
  '/channel-health': { group: '模型与定价', title: '渠道健康看板' },
  '/models': { group: '模型与定价', title: '模型与路由' },
  '/pricing': { group: '模型与定价', title: '定价中心' },
  '/currencies': { group: '模型与定价', title: '币种与汇率' },
  '/request-logs': { group: '观测与风控', title: '请求日志与账单' },
  '/async-tasks': { group: '观测与风控', title: '异步任务' },
  '/api-keys': { group: '客户与租户', title: '全局 API Key' },
  '/usage-monitor': { group: '观测与风控', title: '异常用量监控' },
  '/mail-jobs': { group: '观测与风控', title: '邮件投递日志' },
  '/audit-logs': { group: '观测与风控', title: '审计日志' },
  '/orders': { group: '商业化与账务', title: '订单与退款' },
  '/plans': { group: '商业化与账务', title: '订阅套餐' },
  '/growth': { group: '商业化与账务', title: '兑换码与返佣' },
  '/orgs': { group: '客户与租户', title: '客户与账户' },
  '/enterprise-applications': { group: '客户与租户', title: '组织申请审批' },
  '/users': { group: '客户与租户', title: '账号与管理员' },
  '/settings': { group: '系统设置', title: '系统设置' },
  '/settings/general': { group: '系统设置', title: '基础与赠金设置' },
  '/settings/risk': { group: '系统设置', title: '风控与准入策略' },
  '/settings/monitor': { group: '系统设置', title: '监控阈值设置' },
  '/settings/mail': { group: '系统设置', title: 'SMTP 邮件配置' },
  '/account': { group: '系统设置', title: '账号安全' },
}

function normalizePath(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith('/')
    ? pathname.slice(0, -1)
    : pathname
}

export function resolveBreadcrumb(pathname: string): RouteMeta {
  const normalized = normalizePath(pathname)
  return ROUTE_META[normalized] ?? { group: '工作台', title: '平台控制面' }
}

export function resolveDocumentTitle(pathname: string): string {
  const normalized = normalizePath(pathname)
  const meta = ROUTE_META[normalized]
  return meta ? `${meta.title} · ${APP_TITLE}` : APP_TITLE
}
