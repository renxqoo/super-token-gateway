import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRouter,
} from '@tanstack/react-router'
import { routeTree } from '@/routeTree.gen'
import { DirectionProvider } from '@gateway/console-ui/context/direction-provider'
import { ThemeProvider } from '@gateway/console-ui/context/theme-provider'
import { toast } from 'sonner'
import { render } from 'vitest-browser-react'

export async function renderApp(initialPath = '/') {
  toast.dismiss()
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  })
  const history = createMemoryHistory({ initialEntries: [initialPath] })
  const router = createRouter({
    routeTree,
    history,
    context: { queryClient },
  })
  await router.load()
  const screen = await render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider storagePrefix='stg-client'>
        <DirectionProvider>
          <RouterProvider router={router} />
        </DirectionProvider>
      </ThemeProvider>
    </QueryClientProvider>
  )
  return { screen, router, queryClient }
}
