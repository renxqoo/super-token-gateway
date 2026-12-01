import { useNavigate } from '@tanstack/react-router'
import { PageLayout } from '@/components/page/page-layout'
import { SectionCard } from '@/components/page/section-card'
import { IdLookup } from '@/features/shared/id-lookup'

export function RequestsPage() {
  const navigate = useNavigate()
  return (
    <PageLayout
      title='请求账务'
      description='按请求 ID 查看预扣、费用和账本分录，并处理结果未知的请求。'
    >
      <SectionCard title='查询请求'>
        <IdLookup
          label='请求 ID'
          onLookup={(requestId) =>
            void navigate({
              to: '/requests/$requestId',
              params: { requestId },
            })
          }
        />
      </SectionCard>
    </PageLayout>
  )
}
