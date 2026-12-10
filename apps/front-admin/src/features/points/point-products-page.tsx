import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { PageLayout } from '@/components/page/page-layout'
import { PointAnchorsSection, PointPackagesSection } from './point-offers'

export function PointProductsPage() {
  const search = useSearch({ strict: false }) as { tab?: string }
  const navigate = useNavigate()
  const tab = search.tab === 'anchors' ? 'anchors' : 'products'
  return (
    <PageLayout
      title='积分商品与锚定价'
      description='管理积分固定套餐与自定义金额充值规则，以及法币兑换积分的锚定价版本。'
      actions={
        <>
          <Button variant='outline' asChild>
            <Link to='/finance/points'>查看积分订单</Link>
          </Button>
          <Button variant='outline' asChild>
            <Link to='/pricing/fx'>核对法币汇率</Link>
          </Button>
        </>
      }
    >
      <Tabs
        value={tab}
        onValueChange={(v) =>
          void navigate({
            to: '.',
            search: (v === 'anchors' ? { tab: 'anchors' } : {}) as never,
          })
        }
      >
        <TabsList aria-label='积分商品配置'>
          <TabsTrigger value='products'>积分商品</TabsTrigger>
          <TabsTrigger value='anchors'>兑换锚定价</TabsTrigger>
        </TabsList>
        <TabsContent value='products'>
          <PointPackagesSection />
        </TabsContent>
        <TabsContent value='anchors'>
          <PointAnchorsSection />
        </TabsContent>
      </Tabs>
    </PageLayout>
  )
}
