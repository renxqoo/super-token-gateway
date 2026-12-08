import { Link } from '@tanstack/react-router'
import { Rocket } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { RouteReleasesPage } from '@/features/releases/route-releases-page'
import { ModelsPage } from './models-page'
import { ModelRoutesPage } from './routes-page'

export function ModelsHubPage() {
  return (
    <TabbedPageLayout
      title='模型与路由'
      description='集中管理平台模型目录、上游路由映射以及多节点灰度流量切换与回滚。'
      ariaLabel='模型与路由视图'
      defaultTab='catalog'
      actions={
        <Button variant='outline' asChild>
          <Link to='/models/onboarding'>
            <Rocket /> 一站式接入向导
          </Link>
        </Button>
      }
      tabs={[
        {
          value: 'catalog',
          label: '模型目录',
          content: <ModelsPage />,
        },
        {
          value: 'routes',
          label: '模型路由',
          content: <ModelRoutesPage />,
        },
        {
          value: 'releases',
          label: '灰度发布与回滚',
          content: <RouteReleasesPage />,
        },
      ]}
    />
  )
}
