import { StrictMode } from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createRouter } from '@tanstack/react-router'
import { DirectionProvider } from '@gateway/console-ui/context/direction-provider'
import { ThemeProvider } from '@gateway/console-ui/context/theme-provider'
import { resetCurrencyRegistry } from '@gateway/console-ui/lib/currency-registry'
import { safeRedirect } from '@gateway/console-ui/lib/safe-redirect'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { routeTree } from './routeTree.gen'
import './styles/index.css'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
})

const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: 'intent',
  defaultPreloadStaleTime: 0,
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}

useAuthStore.subscribe((state, previous) => {
  if (
    previous.session &&
    previous.session.session.id !== state.session?.session.id
  ) {
    queryClient.clear()
    useWorkspaceStore.getState().reset()
    resetCurrencyRegistry()
  }
  if (previous.session && !state.session) {
    const path = router.state.location.pathname
    if (
      path !== '/sign-in' &&
      path !== '/login' &&
      path !== '/register' &&
      path !== '/join' &&
      path !== '/verify-email' &&
      path !== '/reset-password'
    ) {
      void router.navigate({
        to: '/sign-in',
        search: { redirect: safeRedirect(router.state.location.href) },
        replace: true,
      })
    }
  }
})

const rootElement = document.getElementById('root')!
if (!rootElement.innerHTML) {
  const root = ReactDOM.createRoot(rootElement)
  root.render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider storagePrefix='stg-client'>
          <DirectionProvider>
            <RouterProvider router={router} />
          </DirectionProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </StrictMode>
  )
}
