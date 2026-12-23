import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { opsApi, quickstartApi } from '@/api'
import {
  AlertTriangle,
  Building2,
  Cable,
  Coins,
  FileSearch,
  HeartPulse,
  Percent,
  ReceiptText,
  Rocket,
  Route,
  ScrollText,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react'
import { currencyDecimalsFor, formatCurrencyAtoms } from '@/lib/money'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Amount } from '@/components/display/amount'
import { StatCard } from '@/components/display/stat-card'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { OverviewActionItems } from './overview-action-items'
import { OverviewAnalyticsPanel } from './overview-analytics-panel'

function isoDateDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)
}

function computeMarginPercent(
  revenueAtoms: string,
  marginAtoms: string
): string | null {
  const rev = BigInt(revenueAtoms)
  const margin = BigInt(marginAtoms)
  if (rev <= 0n) return null
  const bps = Number((margin * 10_000n) / rev)
  return `${(bps / 100).toFixed(1)}%`
}

export function OverviewPage() {
  const { registry } = useCurrencies()
  const [from, setFrom] = useState(() => isoDateDaysAgo(30))
  const [to, setTo] = useState(() => isoDateDaysAgo(0))

  const overviewQuery = useQuery({
    queryKey: ['admin-overview', from, to],
    queryFn: () => opsApi.getOverview({ from, to }),
  })

  const statusQuery = useQuery({
    queryKey: ['quickstart-status'],
    queryFn: () => quickstartApi.getStatus(),
    retry: false,
  })

  function applyWindow(days: number) {
    setFrom(isoDateDaysAgo(days))
    setTo(isoDateDaysAgo(0))
  }

  return (
    <PageLayout
      title='经营概览与渠道健康'
      description='多币种客户营收、统一基准币种折算毛利核算及多密钥池健康总览。'
      actions={
        <div className='flex flex-wrap items-end gap-2'>
          <div className='flex items-center gap-1.5'>
            <Label htmlFor='ov-from' className='text-xs text-muted-foreground'>
              起
            </Label>
            <Input
              id='ov-from'
              type='date'
              value={from}
              onChange={(event) => setFrom(event.target.value)}
              className='h-8 w-36'
            />
          </div>
          <div className='flex items-center gap-1.5'>
            <Label htmlFor='ov-to' className='text-xs text-muted-foreground'>
              止
            </Label>
            <Input
              id='ov-to'
              type='date'
              value={to}
              onChange={(event) => setTo(event.target.value)}
              className='h-8 w-36'
            />
          </div>
          {[7, 30, 90].map((days) => (
            <Button
              key={days}
              type='button'
              size='sm'
              variant='outline'
              onClick={() => applyWindow(days)}
            >
              近 {days} 天
            </Button>
          ))}
        </div>
      }
    >
      {statusQuery.data && !statusQuery.data.initialized && (
        <Alert>
          <Rocket className='size-4' />
          <AlertTitle>尚需完成初始渠道与模型配置</AlertTitle>
          <AlertDescription className='flex flex-wrap items-center justify-between gap-2'>
            <span>
              当前尚未同时配置启用中的渠道和模型，请使用 60 秒向导快速开通。
            </span>
            <Button size='sm' asChild>
              <Link to='/quickstart'>启动 60 秒快速向导</Link>
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <OverviewActionItems />

      <QueryContent query={overviewQuery}>
        {(data) => {
          const currencyEntries = Object.entries(data.revenue_by_currency)
          let totalRequests = 0n
          let totalErrors = 0n
          for (const [, summary] of currencyEntries) {
            totalRequests += BigInt(summary.request_count)
            totalErrors += BigInt(summary.error_count)
          }

          const reportingCurrency =
            data.reporting_summary?.currency ??
            data.reporting_base_currency ??
            'USD'
          const reportingNetRevenue =
            data.reporting_summary?.net_customer_revenue_atoms ??
            data.usd_summary.net_customer_revenue_usd_atoms
          const reportingSupplierCost =
            data.reporting_summary?.supplier_cost_atoms ??
            data.usd_summary.supplier_cost_usd_atoms
          const reportingGrossMargin =
            data.reporting_summary?.gross_margin_atoms ??
            data.usd_summary.gross_margin_usd_atoms
          const reportingSubsidy =
            data.reporting_summary?.subsidy_atoms ??
            data.usd_summary.subsidy_usd_atoms ??
            '0'
          const unconverted =
            data.reporting_summary?.unconverted_currencies ?? []

          const marginPct = computeMarginPercent(
            reportingNetRevenue,
            reportingGrossMargin
          )

          return (
            <div className='space-y-6'>
              {unconverted.length > 0 && (
                <Alert variant='destructive'>
                  <AlertTriangle className='size-4' />
                  <AlertTitle>
                    部分币种缺少至 {reportingCurrency} 的有效汇率
                  </AlertTitle>
                  <AlertDescription className='text-xs'>
                    未折算币种：{unconverted.join('、')}
                    。请前往「币种与汇率」发布对应汇率版本。
                  </AlertDescription>
                </Alert>
              )}

              <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
                <StatCard
                  label={`折算净营收（${reportingCurrency}）`}
                  value={
                    <Amount
                      atoms={reportingNetRevenue}
                      currency={reportingCurrency}
                      registry={registry}
                    />
                  }
                  hint={`积分换算锚定：${data.usd_summary.points_per_usd} pts / $1`}
                />
                <StatCard
                  label={`上游供应商成本（${reportingCurrency}）`}
                  value={
                    <Amount
                      atoms={reportingSupplierCost}
                      currency={reportingCurrency}
                      registry={registry}
                    />
                  }
                  hint={
                    reportingCurrency !== 'USD'
                      ? `原生 USD 成本：${formatCurrencyAtoms(data.usd_summary.supplier_cost_usd_atoms, 'USD', { registry })}`
                      : `统计区间 ${data.from} 至 ${data.to}`
                  }
                />
                <StatCard
                  label={`综合毛利（${reportingCurrency}）`}
                  value={
                    <div className='flex items-center gap-2'>
                      <Amount
                        atoms={reportingGrossMargin}
                        currency={reportingCurrency}
                        registry={registry}
                        showSign
                      />
                      {marginPct && (
                        <Badge
                          variant='secondary'
                          className='font-mono text-xs'
                        >
                          <TrendingUp className='mr-1 size-3' />
                          {marginPct}
                        </Badge>
                      )}
                    </div>
                  }
                  hint={
                    BigInt(reportingSubsidy) > 0n
                      ? `含平台补贴 ${formatCurrencyAtoms(reportingSubsidy, reportingCurrency, { registry })}`
                      : '折算净营收 − 上游成本'
                  }
                />
                <StatCard
                  label='总请求 / 异常请求'
                  value={`${totalRequests.toLocaleString()} / ${totalErrors.toLocaleString()}`}
                  hint={
                    totalRequests > 0n
                      ? `错误率 ${((Number(totalErrors) / Number(totalRequests)) * 100).toFixed(2)}%`
                      : '暂无请求记录'
                  }
                />
              </div>

              <div className='grid gap-4 lg:grid-cols-2'>
                {currencyEntries.map(([code, summary]) => {
                  const meta = registry[code]
                  const decimals = currencyDecimalsFor(code, registry)
                  const isVirtual =
                    meta?.kind === 'VIRTUAL' || code === 'POINTS'
                  return (
                    <SectionCard
                      key={code}
                      title={`${code} ${meta?.name ? `· ${meta.name}` : '结算营收'}（${decimals} 位精度）`}
                      description={`请求 ${Number(summary.request_count).toLocaleString()} 次 · 异常 ${Number(summary.error_count).toLocaleString()} 次`}
                    >
                      <div className='grid gap-3 sm:grid-cols-3'>
                        <div className='rounded-md border p-3'>
                          <p className='text-xs text-muted-foreground'>
                            {isVirtual ? '毛消耗' : '毛营收'}
                          </p>
                          <p className='mt-1 text-base font-semibold'>
                            {formatCurrencyAtoms(
                              summary.customer_revenue_atoms,
                              code,
                              { registry }
                            )}
                          </p>
                        </div>
                        <div className='rounded-md border p-3'>
                          <p className='text-xs text-muted-foreground'>
                            {isVirtual ? '已退积分' : '已退费用'}
                          </p>
                          <p className='mt-1 text-base font-semibold'>
                            {formatCurrencyAtoms(summary.refunded_atoms, code, {
                              registry,
                            })}
                          </p>
                        </div>
                        <div className='rounded-md border p-3'>
                          <p className='text-xs text-muted-foreground'>
                            {isVirtual ? '净消耗' : '净营收'}
                          </p>
                          <p className='mt-1 text-base font-semibold'>
                            {formatCurrencyAtoms(
                              summary.net_revenue_atoms,
                              code,
                              { registry }
                            )}
                          </p>
                        </div>
                      </div>
                    </SectionCard>
                  )
                })}
              </div>

              <div className='grid gap-4 sm:grid-cols-3'>
                <StatCard
                  label='活跃客户 / 外部客户总数'
                  value={`${data.organizations.active} / ${data.organizations.total}`}
                  hint={
                    <span className='flex flex-wrap gap-2'>
                      {data.organizations.team_total !== undefined &&
                        data.organizations.personal_total !== undefined && (
                          <span>
                            组织 {data.organizations.team_total} · 个人{' '}
                            {data.organizations.personal_total}
                          </span>
                        )}
                      <span>停用 {data.organizations.disabled}</span>
                      {data.organizations.frozen_debt > 0 && (
                        <Badge variant='destructive' className='text-[11px]'>
                          欠费冻结 {data.organizations.frozen_debt}
                        </Badge>
                      )}
                    </span>
                  }
                />
                <StatCard
                  label='启用渠道 / 全部渠道'
                  value={`${data.channel_health.channels_enabled} / ${data.channel_health.channels_total}`}
                  hint={
                    data.channel_health.channels_auto_disabled > 0 ? (
                      <Badge variant='destructive' className='text-[11px]'>
                        自动熔断停用{' '}
                        {data.channel_health.channels_auto_disabled}
                      </Badge>
                    ) : (
                      '无自动熔断渠道'
                    )
                  }
                />
                <StatCard
                  label='健康密钥 / 密钥池总数'
                  value={`${data.channel_health.keys_healthy} / ${data.channel_health.keys_total}`}
                  hint={
                    <span className='flex flex-wrap items-center gap-2'>
                      {data.channel_health.keys_cooling_down > 0 ? (
                        <Badge
                          variant='outline'
                          className='border-amber-600/30 bg-amber-500/10 text-[11px] text-amber-800 dark:text-amber-300'
                        >
                          冷却中 {data.channel_health.keys_cooling_down}
                        </Badge>
                      ) : (
                        <span>无冷却密钥</span>
                      )}
                      <span>停用 {data.channel_health.keys_disabled}</span>
                    </span>
                  }
                />
              </div>

              <OverviewAnalyticsPanel from={from} to={to} />

              <SectionCard
                title='高频运维入口'
                description='快速直达核心配置与资金处理模块'
              >
                <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-3'>
                  <Button
                    variant='outline'
                    className='h-auto justify-start gap-3 py-3'
                    asChild
                  >
                    <Link to='/channels'>
                      <Cable className='size-4 text-primary' />
                      <div className='text-left'>
                        <p className='text-sm font-medium'>渠道与多密钥池</p>
                        <p className='text-xs text-muted-foreground'>
                          管理预设、一键测试、上游余额与密钥冷却重置
                        </p>
                      </div>
                    </Link>
                  </Button>
                  <Button
                    variant='outline'
                    className='h-auto justify-start gap-3 py-3'
                    asChild
                  >
                    <Link to='/channel-health'>
                      <HeartPulse className='size-4 text-primary' />
                      <div className='text-left'>
                        <p className='text-sm font-medium'>渠道健康看板</p>
                        <p className='text-xs text-muted-foreground'>
                          查看故障事件流、延迟趋势、解除熔断与摘流覆盖
                        </p>
                      </div>
                    </Link>
                  </Button>
                  <Button
                    variant='outline'
                    className='h-auto justify-start gap-3 py-3'
                    asChild
                  >
                    <Link to='/request-logs'>
                      <FileSearch className='size-4 text-primary' />
                      <div className='text-left'>
                        <p className='text-sm font-medium'>请求日志与账单</p>
                        <p className='text-xs text-muted-foreground'>
                          排查故障转移链、导出账单 CSV 与触发单笔退款
                        </p>
                      </div>
                    </Link>
                  </Button>
                  <Button
                    variant='outline'
                    className='h-auto justify-start gap-3 py-3'
                    asChild
                  >
                    <Link to='/usage-monitor'>
                      <ShieldAlert className='size-4 text-primary' />
                      <div className='text-left'>
                        <p className='text-sm font-medium'>异常用量监控</p>
                        <p className='text-xs text-muted-foreground'>
                          处理费用突增、高频报错与高拒绝率巡检告警
                        </p>
                      </div>
                    </Link>
                  </Button>
                  <Button
                    variant='outline'
                    className='h-auto justify-start gap-3 py-3'
                    asChild
                  >
                    <Link to='/pricing'>
                      <Percent className='size-4 text-primary' />
                      <div className='text-left'>
                        <p className='text-sm font-medium'>定价中心</p>
                        <p className='text-xs text-muted-foreground'>
                          全模态价卡、峰谷规则、试算器与社区同步
                        </p>
                      </div>
                    </Link>
                  </Button>
                  <Button
                    variant='outline'
                    className='h-auto justify-start gap-3 py-3'
                    asChild
                  >
                    <Link to='/currencies'>
                      <Coins className='size-4 text-primary' />
                      <div className='text-left'>
                        <p className='text-sm font-medium'>币种与汇率管理</p>
                        <p className='text-xs text-muted-foreground'>
                          动态配置多币种符号、精度与有理数汇率版本
                        </p>
                      </div>
                    </Link>
                  </Button>
                  <Button
                    variant='outline'
                    className='h-auto justify-start gap-3 py-3'
                    asChild
                  >
                    <Link to='/orders'>
                      <ReceiptText className='size-4 text-primary' />
                      <div className='text-left'>
                        <p className='text-sm font-medium'>
                          订单退款与费用冲正
                        </p>
                        <p className='text-xs text-muted-foreground'>
                          处理退款、拒付争议与单笔调用退款
                        </p>
                      </div>
                    </Link>
                  </Button>
                  <Button
                    variant='outline'
                    className='h-auto justify-start gap-3 py-3'
                    asChild
                  >
                    <Link to='/models'>
                      <Route className='size-4 text-primary' />
                      <div className='text-left'>
                        <p className='text-sm font-medium'>模型目录与路由</p>
                        <p className='text-xs text-muted-foreground'>
                          维护对外模型与上游渠道权重映射
                        </p>
                      </div>
                    </Link>
                  </Button>
                  <Button
                    variant='outline'
                    className='h-auto justify-start gap-3 py-3'
                    asChild
                  >
                    <Link to='/orgs'>
                      <Building2 className='size-4 text-primary' />
                      <div className='text-left'>
                        <p className='text-sm font-medium'>组织与钱包调账</p>
                        <p className='text-xs text-muted-foreground'>
                          管理组织币种、限流、现金调账与赠金发放
                        </p>
                      </div>
                    </Link>
                  </Button>
                  <Button
                    variant='outline'
                    className='h-auto justify-start gap-3 py-3'
                    asChild
                  >
                    <Link to='/audit-logs'>
                      <ScrollText className='size-4 text-primary' />
                      <div className='text-left'>
                        <p className='text-sm font-medium'>管理审计日志</p>
                        <p className='text-xs text-muted-foreground'>
                          按操作类型、目标与操作人检索完整记录
                        </p>
                      </div>
                    </Link>
                  </Button>
                </div>
              </SectionCard>
            </div>
          )
        }}
      </QueryContent>
    </PageLayout>
  )
}
