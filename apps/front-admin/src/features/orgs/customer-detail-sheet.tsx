import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { opsApi } from '@/api'
import { ConfirmDialog } from '@gateway/console-ui/chrome/confirm-dialog'
import { DetailSheet } from '@gateway/console-ui/display/detail-sheet'
import { cn } from '@gateway/console-ui/lib/utils'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@gateway/console-ui/ui/tabs'
import { ArrowUpRight } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminMemberAllocation, type AdminOrg } from '@/api/ops'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'
import { StatusBadge } from '@/components/display/status-badge'
import { EditAllocationDialog } from './org-allocation-forms'
import { OrgAllocationsTab } from './org-allocations-tab'
import { OrgMembersPanel } from './org-members-panel'
import { OrgOverviewPanel } from './org-overview-panel'
import { OrgRiskControlPanel } from './org-risk-control-panel'
import { OrgUsageAndInvoicesPanel } from './org-usage-invoices-panel'

export type CustomerDrawerTab =
  'allocations' | 'members' | 'overview' | 'usage' | 'risk'

function resolveInitialTab(
  org: AdminOrg | null,
  initialTab?: CustomerDrawerTab
): CustomerDrawerTab {
  if (org?.kind !== 'TEAM') {
    if (initialTab === 'usage' || initialTab === 'risk') return initialTab
    return 'overview'
  }
  return initialTab ?? 'allocations'
}

export function CustomerDetailSheet({
  org,
  initialTab,
  onClose,
}: {
  org: AdminOrg | null
  initialTab?: CustomerDrawerTab
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const isTeam = org?.kind === 'TEAM'
  const [activeTab, setActiveTab] = useState<CustomerDrawerTab>(() =>
    resolveInitialTab(org, initialTab)
  )
  const [includeRevoked, setIncludeRevoked] = useState(false)
  const [editing, setEditing] = useState<AdminMemberAllocation | null>(null)
  const [revoking, setRevoking] = useState<AdminMemberAllocation | null>(null)

  const membersQuery = useQuery({
    queryKey: ['admin-org-members', org?.id],
    queryFn: () => opsApi.listOrgMembers(org!.id),
    enabled: Boolean(org) && isTeam,
  })

  const allocationsQuery = useQuery({
    queryKey: ['admin-org-allocations', org?.id, includeRevoked],
    queryFn: () =>
      opsApi.listOrgAllocations(org!.id, {
        include_revoked: includeRevoked ? 'true' : 'false',
      }),
    enabled: Boolean(org) && isTeam && activeTab === 'allocations',
  })

  const members = useMemo(
    () => membersQuery.data?.items ?? [],
    [membersQuery.data?.items]
  )
  const allocationCount =
    allocationsQuery.data?.items.length ?? org?.active_allocation_count

  const invalidate = () => {
    if (!org) return
    void queryClient.invalidateQueries({
      queryKey: ['admin-org-allocations', org.id],
    })
    void queryClient.invalidateQueries({
      queryKey: ['admin-org-members', org.id],
    })
    void queryClient.invalidateQueries({
      queryKey: ['admin-org-detail', org.id],
    })
    void queryClient.invalidateQueries({ queryKey: ['admin-orgs'] })
  }

  const revokeMutation = useMutation({
    mutationFn: (allocationId: string) =>
      opsApi.revokeOrgAllocation(org!.id, allocationId),
    onSuccess: () => {
      toast.success('成员子配额已吊销')
      setRevoking(null)
      invalidate()
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  return (
    <>
      <Tabs
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as CustomerDrawerTab)}
        className='gap-0'
      >
        <DetailSheet
          open={Boolean(org)}
          onClose={onClose}
          size='xl'
          title={
            isTeam
              ? `组织管理：${org?.name ?? ''}`
              : `个人账户：${org?.name ?? ''}`
          }
          description={
            isTeam
              ? '统一管理成员子配额、成员权限、组织开票资料、用量发票与风控白名单。'
              : '查看个人账户余额、赠金、开票资料、用量发票、告警与风控白名单。'
          }
          copyableId={org?.id}
          badge={
            org ? (
              <div className='flex flex-wrap items-center gap-1.5'>
                <StatusBadge domain='orgKind' value={org.kind} />
                <StatusBadge
                  domain='currency'
                  value={org.settlement_currency}
                />
                {org.is_internal && <Badge variant='secondary'>内部调试</Badge>}
                {org.customer_group_id && (
                  <Badge variant='secondary' className='font-mono-tabular'>
                    组: {org.customer_group_id}
                  </Badge>
                )}
              </div>
            ) : undefined
          }
          headerActions={
            org ? (
              <div className='flex flex-wrap items-center gap-2'>
                <Button
                  asChild
                  size='sm'
                  variant='outline'
                  className='h-7 text-[12px]'
                >
                  <Link
                    to='/request-logs'
                    search={{ organization_id: org.id }}
                    onClick={onClose}
                  >
                    <span>查看请求日志</span>
                    <ArrowUpRight className='size-3.5' aria-hidden='true' />
                  </Link>
                </Button>
                <Button
                  asChild
                  size='sm'
                  variant='outline'
                  className='h-7 text-[12px]'
                >
                  <Link
                    to='/api-keys'
                    search={{ organization_id: org.id }}
                    onClick={onClose}
                  >
                    <span>查看 API Keys</span>
                    <ArrowUpRight className='size-3.5' aria-hidden='true' />
                  </Link>
                </Button>
              </div>
            ) : undefined
          }
          tabs={
            org ? (
              <TabsList
                variant='underline'
                className='overflow-x-auto border-b-0'
              >
                {isTeam && (
                  <TabsTrigger value='allocations'>
                    <span>成员配额</span>
                    {allocationCount !== undefined && (
                      <span
                        className={cn(
                          'font-mono-tabular rounded-full px-1.5 py-0.5 text-[11px] leading-none',
                          activeTab === 'allocations'
                            ? 'bg-[var(--brand-soft)] text-[var(--brand-on-soft)]'
                            : 'bg-[var(--bg-surface-muted)] text-[var(--text-secondary)]'
                        )}
                      >
                        {allocationCount}
                      </span>
                    )}
                  </TabsTrigger>
                )}
                {isTeam && (
                  <TabsTrigger value='members'>
                    <span>成员与权限</span>
                    <span
                      className={cn(
                        'font-mono-tabular rounded-full px-1.5 py-0.5 text-[11px] leading-none',
                        activeTab === 'members'
                          ? 'bg-[var(--brand-soft)] text-[var(--brand-on-soft)]'
                          : 'bg-[var(--bg-surface-muted)] text-[var(--text-secondary)]'
                      )}
                    >
                      {members.length}
                    </span>
                  </TabsTrigger>
                )}
                <TabsTrigger value='overview'>
                  {isTeam ? '组织概览与资料' : '账户概览与资料'}
                </TabsTrigger>
                <TabsTrigger value='usage'>
                  {isTeam ? '成员用量与发票' : '用量与发票'}
                </TabsTrigger>
                <TabsTrigger value='risk'>风控与白名单</TabsTrigger>
              </TabsList>
            ) : undefined
          }
        >
          {org && (
            <>
              {isTeam && (
                <TabsContent value='allocations' className='mt-0 space-y-5'>
                  <OrgAllocationsTab
                    org={org}
                    members={members}
                    allocationsQuery={allocationsQuery}
                    includeRevoked={includeRevoked}
                    registry={registry}
                    onIncludeRevokedChange={setIncludeRevoked}
                    onEdit={setEditing}
                    onRevoke={setRevoking}
                    onMutated={invalidate}
                  />
                </TabsContent>
              )}

              {isTeam && (
                <TabsContent value='members' className='mt-0'>
                  <QueryContent query={membersQuery}>
                    {({ items, org_level_api_key_count }) => (
                      <OrgMembersPanel
                        org={org}
                        members={items}
                        orgLevelApiKeyCount={org_level_api_key_count ?? 0}
                        onNavigateClose={onClose}
                      />
                    )}
                  </QueryContent>
                </TabsContent>
              )}

              <TabsContent value='overview' className='mt-0'>
                <OrgOverviewPanel org={org} onNavigateClose={onClose} />
              </TabsContent>

              <TabsContent value='usage' className='mt-0'>
                <OrgUsageAndInvoicesPanel org={org} />
              </TabsContent>

              <TabsContent value='risk' className='mt-0'>
                <OrgRiskControlPanel key={org.id} org={org} />
              </TabsContent>
            </>
          )}
        </DetailSheet>
      </Tabs>

      {org && isTeam && editing && (
        <EditAllocationDialog
          key={editing.id}
          org={org}
          allocation={editing}
          onClose={() => setEditing(null)}
        />
      )}

      <ConfirmDialog
        open={Boolean(revoking)}
        onOpenChange={(open) => !open && setRevoking(null)}
        title='吊销成员子配额'
        desc={`确定吊销成员 ${revoking?.user_email ?? revoking?.user_id ?? ''} 的子预算配额？`}
        cancelBtnText='取消'
        confirmText='确认吊销'
        destructive
        isLoading={revokeMutation.isPending}
        handleConfirm={() => revoking && revokeMutation.mutate(revoking.id)}
      />
    </>
  )
}
