import { useEffect, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { orgsApi } from '@/api'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'

export function useWorkspace() {
  const session = useAuthStore((state) => state.session)
  const orgId = useWorkspaceStore((state) => state.orgId)
  const billingAccountId = useWorkspaceStore((state) => state.billingAccountId)
  const setOrg = useWorkspaceStore((state) => state.setOrg)
  const setBillingAccount = useWorkspaceStore(
    (state) => state.setBillingAccount
  )

  const orgsQuery = useQuery({
    queryKey: ['client-orgs'],
    queryFn: () => orgsApi.listOrgs({ limit: 100, offset: 0 }),
    enabled: Boolean(session),
  })

  const orgs = useMemo(() => orgsQuery.data?.items ?? [], [orgsQuery.data])

  const activeOrg = useMemo(() => {
    if (orgs.length === 0) return null
    return orgs.find((item) => item.id === orgId) ?? orgs[0] ?? null
  }, [orgs, orgId])

  useEffect(() => {
    if (!orgsQuery.isFetching && activeOrg && activeOrg.id !== orgId) {
      setOrg(activeOrg.id, activeOrg.default_billing_account_id)
    }
  }, [orgsQuery.isFetching, activeOrg, orgId, setOrg])

  const accountsQuery = useQuery({
    queryKey: ['client-billing-accounts', activeOrg?.id],
    queryFn: () => orgsApi.listBillingAccounts(activeOrg!.id),
    enabled: Boolean(session && activeOrg?.id),
  })

  const billingAccounts = useMemo(
    () => accountsQuery.data?.items ?? [],
    [accountsQuery.data]
  )

  const activeAccount = useMemo(() => {
    if (billingAccounts.length === 0) return null
    return (
      billingAccounts.find((item) => item.id === billingAccountId) ??
      billingAccounts.find(
        (item) => item.id === activeOrg?.default_billing_account_id
      ) ??
      billingAccounts[0] ??
      null
    )
  }, [billingAccounts, billingAccountId, activeOrg?.default_billing_account_id])

  useEffect(() => {
    if (activeAccount && activeAccount.id !== billingAccountId) {
      setBillingAccount(activeAccount.id)
    }
  }, [activeAccount, billingAccountId, setBillingAccount])

  return {
    orgs,
    org: activeOrg,
    orgId: activeOrg?.id ?? null,
    billingAccounts,
    billingAccount: activeAccount,
    billingAccountId: activeAccount?.id ?? null,
    loading: orgsQuery.isPending || accountsQuery.isPending,
    error: orgsQuery.error ?? accountsQuery.error,
    setOrg,
    setBillingAccount,
    refetch: () => {
      void orgsQuery.refetch()
      void accountsQuery.refetch()
    },
  }
}
