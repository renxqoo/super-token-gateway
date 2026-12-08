import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { catalogApi, enterpriseApi } from '@/api'
import { RefreshCw } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { StatCard } from '@/components/display/stat-card'
import { ConfirmAction } from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'

type ReconcileResult = { synced: number; failed: number }

const refresh = [
  'organization-sync',
  'billing-accounts',
  'upstream-accounts',
  'channels',
  'models',
  'routes',
  'pricing-templates',
  'pricing-overrides',
]

export function SyncPage() {
  const [confirming, setConfirming] = useState(false)
  const [result, setResult] = useState<ReconcileResult | null>(null)
  const query = useQuery({
    queryKey: ['organization-sync', 'catalog'],
    queryFn: async () => {
      const [organization, catalog] = await Promise.all([
        enterpriseApi.getOrganizationSync(),
        enterpriseApi.getCatalogSync(),
      ])
      return { ...organization, catalog }
    },
    refetchInterval: 15_000,
  })
  return (
    <PageLayout
      title='配置同步'
      description='查看待同步的组织，并重新同步 Console 与网关的配置。各项配置的同步状态和错误，请在对应列表中查看。'
      actions={
        <Button onClick={() => setConfirming(true)}>
          <RefreshCw /> 重新同步
        </Button>
      }
    >
      <QueryContent query={query}>
        {({ pending, catalog }) => (
          <div className='grid gap-3 sm:grid-cols-3'>
            {catalog?.stale && (
              <p role='alert' className='sm:col-span-3'>
                网关目录暂不可用，显示最近同步的数据。
              </p>
            )}
            <StatCard
              label='网关渠道'
              value={catalog?.counts?.channels ?? '—'}
              hint={`Console 管理目录 ${catalog?.local?.channels ?? '—'} 条`}
            />
            <StatCard
              label='网关路由'
              value={catalog?.counts?.routes ?? '—'}
              hint={`Console 管理目录 ${catalog?.local?.routes ?? '—'} 条，包含停用路由`}
            />
            <StatCard
              label='待同步到网关的组织'
              value={pending}
              hint='每 15 秒刷新一次'
            />
          </div>
        )}
      </QueryContent>
      {result && (
        <Alert variant={result.failed > 0 ? 'destructive' : 'default'}>
          <AlertTitle>
            {result.failed > 0 ? '部分配置同步失败' : '同步完成'}
          </AlertTitle>
          <AlertDescription>
            成功 {result.synced} 项，失败 {result.failed} 项。
          </AlertDescription>
        </Alert>
      )}
      {confirming && (
        <ConfirmAction
          title='重新同步配置'
          description='将尚未同步或同步失败的配置重新发送到网关，可能会更改线上配置。'
          confirmText='开始同步'
          successText='同步已执行，请查看结果'
          refresh={refresh}
          onConfirm={async () => {
            const response = await catalogApi.reconcileSync()
            setResult(response.data)
            return response
          }}
          onClose={() => setConfirming(false)}
        />
      )}
    </PageLayout>
  )
}
