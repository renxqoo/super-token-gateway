import { type QueryClient } from '@tanstack/react-query'
import {
  createRootRouteWithContext,
  Link,
  Outlet,
} from '@tanstack/react-router'
import { NavigationProgress } from '@gateway/console-ui/chrome/navigation-progress'
import { Button } from '@gateway/console-ui/ui/button'
import { Toaster } from '@gateway/console-ui/ui/sonner'

export const Route = createRootRouteWithContext<{
  queryClient: QueryClient
}>()({
  component: () => (
    <>
      <NavigationProgress />
      <Outlet />
      <Toaster duration={5000} />
    </>
  ),
  notFoundComponent: () => (
    <div className='flex min-h-svh flex-col items-center justify-center gap-4 p-6 text-center'>
      <div className='text-5xl font-bold text-muted-foreground'>404</div>
      <div className='space-y-1'>
        <h1 className='text-lg font-semibold'>页面不存在</h1>
        <p className='text-sm text-muted-foreground'>
          你访问的地址不存在或已迁移，请返回控制台首页。
        </p>
      </div>
      <Button asChild>
        <Link to='/'>返回首页</Link>
      </Button>
    </div>
  ),
})
