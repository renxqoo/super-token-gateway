import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { PluginReleasesPage } from './plugin-releases-page'
import { PluginsPage } from './plugins-page'

export function PluginsHubPage() {
  return (
    <TabbedPageLayout
      title='插件中心'
      description='管理平台 WASM / Webhook 插件版本、作用域绑定以及插件发布与回滚历史。'
      ariaLabel='插件中心视图'
      defaultTab='versions'
      tabs={[
        {
          value: 'versions',
          label: '插件版本',
          content: <PluginsPage />,
        },
        {
          value: 'releases',
          label: '发布与回滚历史',
          content: <PluginReleasesPage />,
        },
      ]}
    />
  )
}
