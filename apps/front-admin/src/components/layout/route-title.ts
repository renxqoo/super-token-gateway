export const APP_TITLE = 'Super Token Gateway 管理后台'

const ROUTE_TITLES: Record<string, string> = {
  '/': '经营概览',
  '/quickstart': '60 秒快速向导',
  '/sign-in': '管理员登录',
  '/playground': '协议调试台',
  '/channels': '渠道与密钥池',
  '/channel-health': '渠道健康看板',
  '/models': '模型与路由',
  '/pricing': '定价中心',
  '/currencies': '币种与汇率',
  '/request-logs': '请求日志与账单',
  '/async-tasks': '异步任务',
  '/api-keys': '全局 API Key',
  '/usage-monitor': '异常用量监控',
  '/mail-jobs': '邮件投递日志',
  '/audit-logs': '审计日志',
  '/orders': '订单与退款',
  '/plans': '订阅套餐',
  '/growth': '兑换码与返佣',
  '/orgs': '客户与账户',
  '/enterprise-applications': '企业申请审批',
  '/users': '账号与管理员',
  '/settings': '系统设置',
  '/settings/general': '基础与赠金设置',
  '/settings/risk': '风控与准入策略',
  '/settings/monitor': '监控阈值设置',
  '/settings/mail': 'SMTP 邮件配置',
  '/account': '账号安全',
}

export function resolveDocumentTitle(pathname: string): string {
  const normalized =
    pathname.length > 1 && pathname.endsWith('/')
      ? pathname.slice(0, -1)
      : pathname
  const pageTitle = ROUTE_TITLES[normalized]
  return pageTitle ? `${pageTitle} · ${APP_TITLE}` : APP_TITLE
}
