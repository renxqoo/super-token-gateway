import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@/styles/index.css'
import { clientServer, testSession } from '@/test-utils/client-server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { type OrgListItem } from '@/api/orgs'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { useWorkspace } from '../use-workspace'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/client-server')
  return { clientApiOrigin: '', http }
})

const orgA: OrgListItem = {
  id: '20000000-0000-4000-8000-000000000801',
  name: 'Personal A',
  slug: 'personal-a',
  kind: 'PERSONAL',
  settlement_currency: 'USD',
  referral_code: null,
  referred_by_org_id: null,
  min_balance_atoms: '0',
  max_concurrency: 10,
  disabled: false,
  created_at: '2026-12-01T00:00:00.000Z',
  member_role: 'OWNER',
}

const orgB: OrgListItem = {
  id: '20000000-0000-4000-8000-000000000802',
  name: 'New Team B',
  slug: 'new-team-b',
  kind: 'TEAM',
  settlement_currency: 'CNY',
  referral_code: 'REF-B',
  referred_by_org_id: null,
  min_balance_atoms: '0',
  max_concurrency: 20,
  disabled: false,
  created_at: '2026-12-20T00:00:00.000Z',
  member_role: 'OWNER',
}

function WorkspaceProbe() {
  const workspace = useWorkspace()
  return (
    <div>
      <span data-testid='active-org-id'>{workspace.orgId ?? 'none'}</span>
      <span data-testid='active-org-name'>{workspace.org?.name ?? 'none'}</span>
    </div>
  )
}

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
})

describe('useWorkspace setOrg refetch race', () => {
  it('symptom: calling setOrg(newOrgId) right after invalidateQueries snaps back to orgs[0] before refetch settles', async () => {
    useAuthStore.getState().setSession(testSession)
    useWorkspaceStore.getState().setOrg(orgA.id)

    let currentItems: OrgListItem[] = [orgA]
    let releaseRefetch: (() => void) | null = null
    let fetchCount = 0

    clientServer.on('GET /orgs', async () => {
      fetchCount += 1
      if (fetchCount === 2) {
        await new Promise<void>((resolve) => {
          releaseRefetch = resolve
        })
      }
      return { body: { items: currentItems } }
    })

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    })

    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <WorkspaceProbe />
      </QueryClientProvider>
    )

    await expect
      .element(screen.getByTestId('active-org-id'))
      .toHaveTextContent(orgA.id)

    currentItems = [orgA, orgB]
    useWorkspaceStore.getState().setOrg(orgB.id)
    void queryClient.invalidateQueries({ queryKey: ['client-orgs'] })

    await vi.waitFor(() => expect(releaseRefetch).not.toBeNull())
    expect(useWorkspaceStore.getState().orgId).toBe(orgB.id)

    releaseRefetch!()

    await expect
      .element(screen.getByTestId('active-org-id'))
      .toHaveTextContent(orgB.id)
    await expect
      .element(screen.getByTestId('active-org-name'))
      .toHaveTextContent('New Team B')
    expect(useWorkspaceStore.getState().orgId).toBe(orgB.id)
  })

  it('falls back to orgs[0] after a fresh refetch confirms the selected org is absent', async () => {
    useAuthStore.getState().setSession(testSession)
    useWorkspaceStore.getState().setOrg(orgA.id)

    clientServer.on('GET /orgs', () => ({ body: { items: [orgA] } }))

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    })

    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <WorkspaceProbe />
      </QueryClientProvider>
    )

    await expect
      .element(screen.getByTestId('active-org-id'))
      .toHaveTextContent(orgA.id)

    const ghostOrgId = '20000000-0000-4000-8000-000000000999'
    useWorkspaceStore.getState().setOrg(ghostOrgId)
    await queryClient.refetchQueries({ queryKey: ['client-orgs'] })

    await vi.waitFor(() =>
      expect(useWorkspaceStore.getState().orgId).toBe(orgA.id)
    )
    await expect
      .element(screen.getByTestId('active-org-id'))
      .toHaveTextContent(orgA.id)
  })
})
