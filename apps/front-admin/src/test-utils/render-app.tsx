import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { routeTree } from '@/routeTree.gen'
import { DirectionProvider } from '@gateway/console-ui/context/direction-provider'
import { ThemeProvider } from '@gateway/console-ui/context/theme-provider'
import { render } from 'vitest-browser-react'

export async function renderApp(path: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [path] }),
    defaultPendingMinMs: 0,
  })
  const screen = await render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <DirectionProvider>
          <RouterProvider router={router} />
        </DirectionProvider>
      </ThemeProvider>
    </QueryClientProvider>
  )
  return { screen, router }
}
