import { useSearch, useNavigate } from '@tanstack/react-router'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { PageLayout } from '@/components/page/page-layout'
import { PointAnchorsSection, PointPackagesSection } from './point-offers'

export function PointProductsPage() {
  const { tab } = useSearch({ from: '/_authenticated/points/products' })
  const navigate = useNavigate({ from: '/points/products' })
  return (
    <PageLayout title='商品与定价'>
      <Tabs
        value={tab ?? 'products'}
        onValueChange={(v) =>
          void navigate({
            search: { tab: v === 'anchors' ? 'anchors' : undefined },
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
