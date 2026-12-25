import { StrictMode } from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createRouter } from '@tanstack/react-router'
import { DirectionProvider } from '@gateway/console-ui/context/direction-provider'
import { ThemeProvider } from '@gateway/console-ui/context/theme-provider'
import { resetCurrencyRegistry } from '@gateway/console-ui/lib/currency-registry'
import { createServerErrorHandler } from '@gateway/console-ui/lib/handle-server-error'
import { safeRedirect } from '@gateway/console-ui/lib/safe-redirect'
import { useAuthStore } from '@/stores/auth-store'
import { describeError } from '@/lib/api-error'
import { routeTree } from './routeTree.gen'
import './styles/index.css'

const handleServerError = createServerErrorHandler(describeError)

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (failureCount, error) =>
        failureCount < 2 && describeError(error).outcomeUnknown,
      staleTime: 10_000,
    },
    mutations: { retry: false, onError: handleServerError },
  },
})

const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: false,
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}

let prevUserId: string | null = useAuthStore.getState().session?.user.id ?? null

useAuthStore.subscribe((state) => {
  const nextUserId = state.session?.user.id ?? null
  const previousUserId = prevUserId
  prevUserId = nextUserId
  if (previousUserId === nextUserId) return
  if (previousUserId !== null) {
    queryClient.clear()
    resetCurrencyRegistry()
  }
  if (nextUserId !== null) return
  const { href, pathname } = router.state.location
  if (pathname === '/sign-in' || pathname === '/quickstart') return
  void router.navigate({
    to: '/sign-in',
    search: { redirect: safeRedirect(href) },
    replace: true,
  })
})

const rootElement = document.getElementById('root')!
if (!rootElement.innerHTML) {
  ReactDOM.createRoot(rootElement).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <DirectionProvider>
            <RouterProvider router={router} />
          </DirectionProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </StrictMode>
  )
}
