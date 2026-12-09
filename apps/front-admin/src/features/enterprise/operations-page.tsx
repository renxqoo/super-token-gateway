import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { enterpriseApi, parityApi } from '@/api'
import { type AdminOrgSummary } from '@/api/parity'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { JsonView } from '@/components/display/json-view'
import { StatusBadge } from '@/components/display/status-badge'
import { ConfirmAction, ReasonDialog } from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid, Pager } from '@/components/resource-table'
import { IdLookup } from '@/features/shared/id-lookup'
import { useIntentId } from '@/features/shared/use-intent-id'

type OrganizationStatus = 'ACTIVE' | 'SUSPENDED'

function orgKindLabel(kind: string) {
  if (kind === 'PERSONAL') return '个人'
  if (kind === 'ENTERPRISE') return '企业'
  return kind
}

export function OrganizationCard({
  orgId,
  showDetailLink = false,
}: {
  orgId: string
  showDetailLink?: boolean
}) {
  const [target, setTarget] = useState<OrganizationStatus | null>(null)
  const [result, setResult] = useState<unknown>(null)
  const detailQuery = useQuery({
    queryKey: ['admin-org', orgId],
    queryFn: () => parityApi.getOrg(orgId),
  })
  const suspending = target === 'SUSPENDED'

  return (
    <SectionCard
      title='组织详情与状态'
      description='查看组织实时状态、成员与计费账户，并执行停用或恢复操作。'
      actions={
        showDetailLink ? (
          <Button size='sm' variant='outline' asChild>
            <Link to='/organizations/$orgId' params={{ orgId }}>
              进入完整详情
            </Link>
          </Button>
        ) : undefined
      }
    >
      <QueryContent query={detailQuery}>
        {(org) => (
          <>
            <DetailList
              items={[
                { label: '组织名称', value: org.name },
                { label: '组织标识', value: org.slug },
                { label: '组织 ID', value: <CopyableText value={org.id} /> },
                { label: '类型', value: orgKindLabel(org.kind) },
                {
                  label: '当前状态',
                  value: (
                    <Badge
                      variant={
                        org.status === 'ACTIVE' ? 'secondary' : 'destructive'
                      }
                    >
                      {org.status === 'ACTIVE' ? '正常' : '已停用'}
                    </Badge>
                  ),
                },
                {
                  label: '网关同步',
                  value: org.inference_sync_pending ? '待同步' : '已同步',
                },
                {
                  label: '成员数',
                  value: org.member_count ?? org.members.length,
                },
                { label: '计费账户数', value: org.billing_accounts.length },
              ]}
            />
            <div className='flex gap-2'>
              <Button
                variant='outline'
                disabled={org.status === 'ACTIVE'}
                onClick={() => setTarget('ACTIVE')}
              >
                恢复组织
              </Button>
              <Button
                variant='destructive'
                disabled={org.status === 'SUSPENDED'}
                onClick={() => setTarget('SUSPENDED')}
              >
                停用组织
              </Button>
            </div>
          </>
        )}
      </QueryContent>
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
          refresh={[
            'admin-org',
            'admin-orgs',
            'organization-sync',
            'enterprise-migration',
          ]}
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

export function MigrationCard({ orgId }: { orgId: string }) {
  const ids = useIntentId()
  const [starting, setStarting] = useState(false)
  const orgQuery = useQuery({
    queryKey: ['admin-org', orgId],
    queryFn: () => parityApi.getOrg(orgId),
  })
  const query = useQuery({
    queryKey: ['enterprise-migration', orgId],
    queryFn: () => findMigration(orgId),
    refetchInterval: ({ state }) =>
      state.data?.status === 'SYNCING' ? 5000 : false,
  })
  const org = orgQuery.data
  const isEnterprise = !org || org.kind === 'ENTERPRISE'
  const hasSingleLegacyAccount =
    Boolean(org) &&
    org!.billing_accounts.length === 1 &&
    org!.billing_accounts[0]?.enterpriseManaged !== true &&
    org!.billing_accounts[0]?.enterprise_managed !== true
  const canStartMigration =
    Boolean(org) &&
    org?.kind === 'ENTERPRISE' &&
    org.status === 'SUSPENDED' &&
    !org.inference_sync_pending &&
    hasSingleLegacyAccount

  const migrationHint = (() => {
    if (!org || canStartMigration) return null
    if (org.status !== 'SUSPENDED')
      return '请先停用该企业，待网关同步确认后再发起迁移。'
    if (org.inference_sync_pending)
      return '组织停用状态尚在同步到网关，请等待同步完成后再发起迁移。'
    return '该企业已是企业托管模式或旧版计费账户数不为 1，无法发起迁移。'
  })()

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
          ) : !isEnterprise ? (
            <p className='text-sm text-muted-foreground'>
              仅企业组织支持企业迁移（当前为个人工作空间）。
            </p>
          ) : (
            <div className='space-y-3'>
              <p className='text-sm text-muted-foreground'>
                该组织没有迁移记录。
              </p>
              {migrationHint && (
                <p className='text-xs text-muted-foreground'>{migrationHint}</p>
              )}
              <Button
                variant='destructive'
                disabled={!canStartMigration}
                onClick={() => setStarting(true)}
              >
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

function OrganizationDirectory({
  selectedId,
  onSelect,
}: {
  selectedId?: string
  onSelect: (orgId: string) => void
}) {
  const [search, setSearch] = useState('')
  const [kind, setKind] = useState<'ENTERPRISE' | 'ALL' | 'PERSONAL'>(
    'ENTERPRISE'
  )
  const [status, setStatus] = useState<'ALL' | 'ACTIVE' | 'SUSPENDED'>('ALL')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const query = useQuery({
    queryKey: ['admin-orgs', search, kind, status, page, pageSize],
    queryFn: () =>
      parityApi.listOrgs({
        limit: pageSize,
        offset: (page - 1) * pageSize,
        ...(search.trim() ? { search: search.trim() } : {}),
        ...(kind !== 'ALL' ? { kind } : {}),
        ...(status !== 'ALL' ? { status } : {}),
      }),
  })
  const columns: ColumnDef<AdminOrgSummary>[] = [
    {
      accessorKey: 'name',
      header: '组织名称',
      cell: ({ row }) => (
        <Button
          variant='link'
          className='h-auto p-0 font-medium'
          onClick={() => onSelect(row.original.id)}
        >
          {row.original.name}
          {selectedId === row.original.id ? '（当前）' : ''}
        </Button>
      ),
    },
    {
      accessorKey: 'kind',
      header: '类型',
      cell: ({ row }) => orgKindLabel(row.original.kind),
    },
    {
      accessorKey: 'status',
      header: '状态',
      cell: ({ row }) => (
        <Badge
          variant={
            row.original.status === 'ACTIVE' ? 'secondary' : 'destructive'
          }
        >
          {row.original.status === 'ACTIVE' ? '正常' : '已停用'}
        </Badge>
      ),
    },
    { accessorKey: 'member_count', header: '成员数' },
    { accessorKey: 'billing_account_count', header: '计费账户数' },
    {
      accessorKey: 'enterprise_managed',
      header: '企业托管',
      cell: ({ row }) => (row.original.enterprise_managed ? '是' : '否'),
    },
    {
      accessorKey: 'created_at',
      header: '创建时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      id: 'detail',
      header: '详情',
      cell: ({ row }) => (
        <Link
          to='/organizations/$orgId'
          params={{ orgId: row.original.id }}
          className='text-xs text-primary underline underline-offset-4'
        >
          完整详情
        </Link>
      ),
    },
  ]

  return (
    <SectionCard
      title='组织目录'
      description='默认优先展示企业组织，可切换查看全部或个人工作区，支持分页与关键词检索。'
      actions={
        <div className='flex flex-wrap items-center gap-2'>
          <div
            className='inline-flex rounded-md border p-0.5'
            role='group'
            aria-label='组织类型筛选'
          >
            {(
              [
                ['ENTERPRISE', '企业组织'],
                ['ALL', '全部组织'],
                ['PERSONAL', '个人工作区'],
              ] as const
            ).map(([value, label]) => (
              <Button
                key={value}
                type='button'
                size='sm'
                variant={kind === value ? 'secondary' : 'ghost'}
                className='h-7 px-2.5 text-xs'
                onClick={() => {
                  setKind(value)
                  setPage(1)
                }}
              >
                {label}
              </Button>
            ))}
          </div>
          <Select
            value={status}
            onValueChange={(next) => {
              setStatus(next as 'ALL' | 'ACTIVE' | 'SUSPENDED')
              setPage(1)
            }}
          >
            <SelectTrigger size='sm' className='h-8 w-28' aria-label='组织状态'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='ALL'>全部状态</SelectItem>
              <SelectItem value='ACTIVE'>正常</SelectItem>
              <SelectItem value='SUSPENDED'>已停用</SelectItem>
            </SelectContent>
          </Select>
          <Input
            placeholder='按名称、标识或 ID 检索…'
            value={search}
            onChange={(event) => {
              setSearch(event.target.value)
              setPage(1)
            }}
            className='h-8 w-56'
          />
        </div>
      }
    >
      <QueryContent query={query}>
        {({ items, total }) => {
          const totalCount = total ?? items.length
          const hasNext = page * pageSize < totalCount
          return (
            <div className='space-y-4'>
              <DataGrid
                rows={items}
                columns={columns}
                getRowId={(item) => item.id}
                emptyText='暂无符合条件的组织'
              />
              <Pager
                page={page}
                pageSize={pageSize}
                hasNext={hasNext}
                total={totalCount}
                onChange={(patch) => {
                  if (patch.pageSize !== undefined) {
                    setPageSize(patch.pageSize)
                    setPage(1)
                    return
                  }
                  setPage(patch.page ?? 1)
                }}
              />
            </div>
          )
        }}
      </QueryContent>
    </SectionCard>
  )
}

export function EnterpriseOperationsPage() {
  const search = useSearch({ strict: false }) as { orgId?: string }
  const navigate = useNavigate()
  const orgId = typeof search.orgId === 'string' ? search.orgId : undefined
  const selectOrg = (next: string) =>
    void navigate({
      to: '.',
      search: ((prev: Record<string, unknown>) => ({
        ...prev,
        orgId: next || undefined,
      })) as never,
    })

  return (
    <PageLayout
      title='企业状态与迁移'
      description='浏览全部组织，点击名称快速预览或进入独立详情页管理成员、计费账户与企业迁移。'
    >
      <IdLookup label='组织 ID' value={orgId} onLookup={selectOrg} />
      {orgId && (
        <div key={orgId} className='grid items-start gap-6 xl:grid-cols-2'>
          <OrganizationCard orgId={orgId} showDetailLink />
          <MigrationCard orgId={orgId} />
        </div>
      )}
      <OrganizationDirectory selectedId={orgId} onSelect={selectOrg} />
    </PageLayout>
  )
}
