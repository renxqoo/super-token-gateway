import { useEffect, useMemo, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { orgsApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { type EnterpriseOnboardingMode, type OrgMemberRole } from '@/api/orgs'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'

export function useWorkspace() {
  const session = useAuthStore((state) => state.session)
  const orgId = useWorkspaceStore((state) => state.orgId)
  const pendingOrgId = useWorkspaceStore((state) => state.pendingOrgId)
  const setOrg = useWorkspaceStore((state) => state.setOrg)
  const syncFallbackOrg = useWorkspaceStore((state) => state.syncFallbackOrg)
  const clearPendingOrg = useWorkspaceStore((state) => state.clearPendingOrg)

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

  const pendingRef = useRef<{
    orgId: string | null
    seenData: typeof orgsQuery.data
    sawFetching: boolean
  }>({ orgId: null, seenData: undefined, sawFetching: false })

  useEffect(() => {
    if (!pendingOrgId) {
      pendingRef.current = {
        orgId: null,
        seenData: undefined,
        sawFetching: false,
      }
      if (!orgsQuery.isFetching && activeOrg && activeOrg.id !== orgId) {
        syncFallbackOrg(activeOrg.id)
      }
      return
    }
    if (orgs.some((item) => item.id === pendingOrgId)) {
      pendingRef.current = {
        orgId: null,
        seenData: undefined,
        sawFetching: false,
      }
      clearPendingOrg()
      return
    }
    if (pendingRef.current.orgId !== pendingOrgId) {
      pendingRef.current = {
        orgId: pendingOrgId,
        seenData: orgsQuery.data,
        sawFetching: orgsQuery.isFetching,
      }
      return
    }
    if (orgsQuery.isFetching) {
      pendingRef.current.sawFetching = true
      return
    }
    const freshDataArrived =
      orgsQuery.data !== pendingRef.current.seenData ||
      pendingRef.current.sawFetching
    if (freshDataArrived && orgsQuery.isSuccess && activeOrg) {
      pendingRef.current = {
        orgId: null,
        seenData: undefined,
        sawFetching: false,
      }
      syncFallbackOrg(activeOrg.id)
    }
  }, [
    pendingOrgId,
    orgs,
    orgsQuery.data,
    orgsQuery.isFetching,
    orgsQuery.isSuccess,
    activeOrg,
    orgId,
    syncFallbackOrg,
    clearPendingOrg,
  ])

  const role: OrgMemberRole = activeOrg?.member_role ?? 'MEMBER'
  const currency: SettlementCurrency = activeOrg?.settlement_currency ?? 'USD'
  const isPersonal = activeOrg?.kind === 'PERSONAL'
  const isTeamMember = activeOrg?.kind === 'TEAM' && role === 'MEMBER'
  const hasOwnedTeamOrg = useMemo(
    () =>
      orgs.some((item) => item.kind === 'TEAM' && item.member_role === 'OWNER'),
    [orgs]
  )
  const onboardingMode: EnterpriseOnboardingMode =
    orgsQuery.data?.enterprise_onboarding_mode ?? 'APPROVAL'
  const enterpriseQuotaOrgs = useMemo(
    () =>
      orgs.filter(
        (item) =>
          item.kind === 'TEAM' &&
          item.my_allocation !== null &&
          item.my_allocation !== undefined
      ),
    [orgs]
  )

  return {
    orgs,
    org: activeOrg,
    orgId: activeOrg?.id ?? null,
    currency,
    role,
    isPersonal,
    isTeamMember,
    hasOwnedTeamOrg,
    isOrgOwner: role === 'OWNER',
    isOrgAdmin: role === 'OWNER' || role === 'ADMIN',
    onboardingMode,
    enterpriseQuotaOrgs,
    loading: orgsQuery.isPending,
    error: orgsQuery.error,
    setOrg,
    refetch: () => {
      void orgsQuery.refetch()
    },
  }
}
