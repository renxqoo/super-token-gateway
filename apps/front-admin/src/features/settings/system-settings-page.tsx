import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import {
  systemSettingsApi,
  type AdminSystemSetting,
} from '@/api/system-settings'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { AuthOAuthTab } from './auth-oauth-tab'
import { InfraTab } from './infra-tab'
import { PaymentChannelsTab } from './payment-channels-tab'

export function SystemSettingsPage() {
  const query = useQuery({
    queryKey: ['system-settings'],
    queryFn: systemSettingsApi.list,
  })

  const settingsByKey = useMemo(() => {
    const map = new Map<string, AdminSystemSetting>()
    for (const item of query.data?.items ?? []) {
      map.set(`${item.namespace}/${item.key}`, item)
    }
    return map
  }, [query.data])

  return (
    <PageLayout
      title='系统配置中心'
      description='统一管理登录认证策略、GitHub/Google OAuth、Stripe/NOWPayments 支付渠道、邮件、工单与对象存储。所有敏感密钥使用 AES-256-GCM 加密落库，保存后自动生效。'
      actions={
        <Button
          type='button'
          variant='outline'
          size='sm'
          onClick={() => void query.refetch()}
        >
          <RefreshCw className='mr-1.5 size-3.5' />
          刷新配置
        </Button>
      }
    >
      <QueryContent query={query}>
        {() => (
          <Tabs defaultValue='auth' className='space-y-4'>
            <TabsList>
              <TabsTrigger value='auth'>认证与 OAuth</TabsTrigger>
              <TabsTrigger value='payment'>支付渠道</TabsTrigger>
              <TabsTrigger value='infra'>邮件、工单与存储</TabsTrigger>
            </TabsList>
            <TabsContent value='auth'>
              <AuthOAuthTab settingsByKey={settingsByKey} />
            </TabsContent>
            <TabsContent value='payment'>
              <PaymentChannelsTab settingsByKey={settingsByKey} />
            </TabsContent>
            <TabsContent value='infra'>
              <InfraTab settingsByKey={settingsByKey} />
            </TabsContent>
          </Tabs>
        )}
      </QueryContent>
    </PageLayout>
  )
}
