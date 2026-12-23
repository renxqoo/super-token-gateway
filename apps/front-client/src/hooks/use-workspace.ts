import { useEffect, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { orgsApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { type EnterpriseOnboardingMode, type OrgMemberRole } from '@/api/orgs'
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
