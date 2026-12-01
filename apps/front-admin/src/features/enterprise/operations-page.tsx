import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import { enterpriseApi } from '@/api'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { JsonView } from '@/components/display/json-view'
import { StatusBadge } from '@/components/display/status-badge'
import { ConfirmAction, ReasonDialog } from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { useBillingAccounts } from '@/features/shared/entity-options'
import { IdLookup } from '@/features/shared/id-lookup'
import { useIntentId } from '@/features/shared/use-intent-id'

const route = getRouteApi('/_authenticated/enterprise-operations')

type OrganizationStatus = 'ACTIVE' | 'SUSPENDED'

function OrganizationCard({ orgId }: { orgId: string }) {
  const [target, setTarget] = useState<OrganizationStatus | null>(null)
  const [result, setResult] = useState<unknown>(null)
  const accounts = useBillingAccounts()
  const owned = accounts.rows.filter((account) => account.orgId === orgId)
  const suspending = target === 'SUSPENDED'

  return (
    <SectionCard
      title='组织状态'
      description='后端没有组织查询接口，这里无法显示当前状态，只能显示本次操作的返回结果。'
    >
      <DetailList
        items={[
          { label: '组织 ID', value: <CopyableText value={orgId} /> },
          {
            label: '计费账户',
            value: accounts.loading
              ? '加载中…'
              : owned.map((account) => account.name).join('、') ||
                '未在前 1000 个计费账户中找到',
          },
        ]}
      />
      <div className='flex gap-2'>
        <Button variant='outline' onClick={() => setTarget('ACTIVE')}>
          恢复组织
        </Button>
        <Button variant='destructive' onClick={() => setTarget('SUSPENDED')}>
          停用组织
        </Button>
      </div>
      {result !== null && <JsonView value={result} />}
      {target && (
        <ConfirmAction
          title={suspending ? '停用组织' : '恢复组织'}
          description={
            suspending
              ? '该组织的成员将无法使用客户端和推理服务。'
              : '该组织将恢复访问权限。'
          }
          confirmText={suspending ? '停用' : '恢复'}
          destructive={suspending}
          successText='组织状态已更新并同步到网关'
          pendingText='组织状态已保存，正在同步到网关'
          refresh={['organization-sync', 'enterprise-migration']}
          onConfirm={async () => {
            const response = await enterpriseApi.updateOrganization(orgId, {
              status: target,
            })
            setResult(response.data)
            return response
          }}
          onClose={() => setTarget(null)}
        />
      )}
    </SectionCard>
  )
}

async function findMigration(orgId: string) {
  try {
    return await enterpriseApi.getMigration(orgId)
  } catch (error) {
    if (describeError(error).status === 404) return null
    throw error
  }
}

function MigrationCard({ orgId }: { orgId: string }) {
  const ids = useIntentId()
  const [starting, setStarting] = useState(false)
  const query = useQuery({
    queryKey: ['enterprise-migration', orgId],
    queryFn: () => findMigration(orgId),
    refetchInterval: ({ state }) =>
      state.data?.status === 'SYNCING' ? 5000 : false,
  })

  return (
    <SectionCard
      title='企业迁移'
      description='迁移前必须先停用企业，且网关已确认停用。该企业只能有一个旧版计费账户。'
    >
      <QueryContent query={query}>
        {(migration) =>
          migration ? (
            <DetailList
              items={[
                {
                  label: '状态',
                  value: (
                    <StatusBadge domain='migration' value={migration.status} />
                  ),
                },
                {
                  label: '计费账户 ID',
                  value: <CopyableText value={migration.billing_account_id} />,
                },
                { label: '待同步成员', value: migration.pending_members },
                { label: '待处理密钥', value: migration.pending_keys },
                { label: '原因', value: migration.reason },
                {
                  label: '开始时间',
                  value: formatDateTime(migration.created_at),
                },
              ]}
            />
          ) : (
            <div className='space-y-3'>
              <p className='text-sm text-muted-foreground'>
                该组织没有迁移记录。
              </p>
              <Button variant='destructive' onClick={() => setStarting(true)}>
                开始迁移
              </Button>
            </div>
          )
        }
      </QueryContent>
      {starting && (
        <ReasonDialog
          title='开始企业迁移'
          description={
            <strong className='text-destructive'>
              迁移会吊销该企业的全部现有 API Key，旧密钥将无法继续使用。
            </strong>
          }
          submitText='吊销密钥并迁移'
          destructive
          successText='企业迁移已完成'
          pendingText='企业迁移已开始'
          refresh={['enterprise-migration', 'billing-accounts']}
          onSubmit={(reason) =>
            enterpriseApi.startMigration(orgId, {
              operation_id: ids.idFor({ orgId, reason }),
              reason,
            })
          }
          onClose={() => setStarting(false)}
        />
      )}
    </SectionCard>
  )
}

export function EnterpriseOperationsPage() {
  const { orgId } = route.useSearch()
  const navigate = route.useNavigate()
  return (
    <PageLayout
      title='企业状态与迁移'
      description='组织 ID 可以在企业开通申请或计费账户中复制。'
    >
      <IdLookup
        label='组织 ID'
        value={orgId}
        onLookup={(next) => void navigate({ search: { orgId: next } })}
      />
      {orgId && (
        <div key={orgId} className='grid items-start gap-6 xl:grid-cols-2'>
          <OrganizationCard orgId={orgId} />
          <MigrationCard orgId={orgId} />
        </div>
      )}
    </PageLayout>
  )
}
