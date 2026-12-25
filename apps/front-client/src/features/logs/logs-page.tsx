import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@gateway/console-ui/ui/tabs'
import { useWorkspace } from '@/hooks/use-workspace'
import { PageLayout } from '@/components/page/page-layout'
import { AsyncTasksPanel } from './async-tasks-panel'
import { RequestLogsPanel } from './request-logs-panel'

export function LogsPage() {
  const workspace = useWorkspace()
  const orgId = workspace.orgId

  return (
    <PageLayout
      title='请求日志与异步任务'
      description='按模型、操作、状态码、错误码与请求 ID 检索推理调用日志，查看故障转移尝试链与异步视频/批处理任务进度。'
    >
      {orgId ? (
        <Tabs key={orgId} defaultValue='requests' className='gap-4'>
          <TabsList>
            <TabsTrigger value='requests'>请求日志</TabsTrigger>
            <TabsTrigger value='tasks'>异步任务</TabsTrigger>
          </TabsList>
          <TabsContent value='requests'>
            <RequestLogsPanel orgId={orgId} />
          </TabsContent>
          <TabsContent value='tasks'>
            <AsyncTasksPanel orgId={orgId} />
          </TabsContent>
        </Tabs>
      ) : (
        <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
          正在加载当前组织工作空间…
        </div>
      )}
    </PageLayout>
  )
}
