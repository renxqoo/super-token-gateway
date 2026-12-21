import { useEffect, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { orgsApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { type OrgMemberRole } from '@/api/orgs'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'

export function useWorkspace() {
  const session = useAuthStore((state) => state.session)
  const orgId = useWorkspaceStore((state) => state.orgId)
  const setOrg = useWorkspaceStore((state) => state.setOrg)

  const orgsQuery = useQuery({
    queryKey: ['client-orgs'],
    queryFn: () => orgsApi.listOrgs(),
    enabled: Boolean(session),
  })

  const orgs = useMemo(() => orgsQuery.data?.items ?? [], [orgsQuery.data])

  const activeOrg = useMemo(() => {
    if (orgs.length === 0) return null
    return orgs.find((item) => item.id === orgId) ?? orgs[0] ?? null
  }, [orgs, orgId])

  useEffect(() => {
    if (!orgsQuery.isFetching && activeOrg && activeOrg.id !== orgId) {
      setOrg(activeOrg.id)
    }
  }, [orgsQuery.isFetching, activeOrg, orgId, setOrg])

  const role: OrgMemberRole = activeOrg?.member_role ?? 'MEMBER'
  const currency: SettlementCurrency = activeOrg?.settlement_currency ?? 'USD'

  return {
    orgs,
    org: activeOrg,
    orgId: activeOrg?.id ?? null,
    currency,
    role,
    isOrgOwner: role === 'OWNER',
    isOrgAdmin: role === 'OWNER' || role === 'ADMIN',
    loading: orgsQuery.isPending,
    error: orgsQuery.error,
    setOrg,
    refetch: () => {
      void orgsQuery.refetch()
    },
  }
}
