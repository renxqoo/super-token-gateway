import { StrictMode } from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createRouter } from '@tanstack/react-router'
import { useAuthStore } from '@/stores/auth-store'
import { describeError } from '@/lib/api-error'
import { handleServerError } from '@/lib/handle-server-error'
import { parseAdminSearch } from '@/lib/parse-search'
import { safeRedirect } from '@/lib/safe-redirect'
import { DirectionProvider } from './context/direction-provider'
import { ThemeProvider } from './context/theme-provider'
import { routeTree } from './routeTree.gen'
import './styles/index.css'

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
  parseSearch: parseAdminSearch,
  context: { queryClient },
  defaultPreload: false,
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}

useAuthStore.subscribe((state, previous) => {
  if (state.session?.user.id === previous.session?.user.id) return
  queryClient.clear()
  if (state.session) return
  const { href, pathname } = router.state.location
  if (pathname === '/sign-in' || pathname === '/bootstrap') return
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
