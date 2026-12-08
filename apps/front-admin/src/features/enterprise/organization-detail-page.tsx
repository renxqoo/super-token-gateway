import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { parityApi } from '@/api'
import { type AdminOrgDetail } from '@/api/parity'
import { formatDateTime } from '@/lib/datetime'
import { billingUnitLabel } from '@/lib/money'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CopyableText } from '@/components/display/copyable-text'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid } from '@/components/resource-table'
import { MigrationCard, OrganizationCard } from './operations-page'

function orgKindLabel(kind: string) {
  if (kind === 'PERSONAL') return '个人'
  if (kind === 'ENTERPRISE') return '企业'
  return kind
}

type OrgMember = AdminOrgDetail['members'][number]
type OrgAccountRow = {
  id: string
  name: string
  currency: string
  enabled: boolean
  enterpriseManaged: boolean
}

function memberRoleLabel(role: string) {
  if (role === 'OWNER') return '所有者'
  if (role === 'ADMIN') return '管理员'
  if (role === 'MEMBER') return '成员'
  return role
}

const memberColumns: ColumnDef<OrgMember>[] = [
  { accessorKey: 'display_name', header: '名称' },
  { accessorKey: 'email', header: '邮箱' },
  {
    accessorKey: 'role',
    header: '角色',
    cell: ({ row }) => (
      <Badge variant='outline'>{memberRoleLabel(row.original.role)}</Badge>
    ),
  },
  {
    accessorKey: 'user_id',
    header: '用户 ID',
    cell: ({ row }) => <CopyableText value={row.original.user_id} />,
  },
  {
    accessorKey: 'joined_at',
    header: '加入时间',
    cell: ({ row }) => formatDateTime(row.original.joined_at),
  },
]

const accountColumns: ColumnDef<OrgAccountRow>[] = [
  {
    accessorKey: 'name',
    header: '计费账户',
    cell: ({ row }) => (
      <Link
        to='/billing-accounts/$accountId'
        params={{ accountId: row.original.id }}
        className='font-medium text-primary underline underline-offset-4'
      >
        {row.original.name || row.original.id}
      </Link>
    ),
  },
  {
    accessorKey: 'currency',
    header: '计费单位',
    cell: ({ row }) => billingUnitLabel(row.original.currency),
  },
  {
    accessorKey: 'enabled',
    header: '状态',
    cell: ({ row }) => (
      <Badge variant={row.original.enabled ? 'secondary' : 'destructive'}>
        {row.original.enabled ? '启用' : '停用'}
      </Badge>
    ),
  },
  {
    accessorKey: 'enterpriseManaged',
    header: '企业托管',
    cell: ({ row }) => (row.original.enterpriseManaged ? '是' : '否'),
  },
  {
    accessorKey: 'id',
    header: '账户 ID',
    cell: ({ row }) => <CopyableText value={row.original.id} />,
  },
]

function normalizeAccounts(
  rows: AdminOrgDetail['billing_accounts']
): OrgAccountRow[] {
  return rows.map((row) => ({
    id: String(row.id ?? ''),
    name: String(row.name ?? row.id ?? ''),
    currency: String(row.currency ?? '—'),
    enabled: row.enabled !== false,
    enterpriseManaged:
      row.enterpriseManaged === true || row.enterprise_managed === true,
  }))
}

export function OrganizationDetailPage() {
  const { orgId } = useParams({ strict: false }) as { orgId: string }
  const search = useSearch({ strict: false }) as { tab?: string }
  const navigate = useNavigate()
  const query = useQuery({
    queryKey: ['admin-org', orgId],
    queryFn: () => parityApi.getOrg(orgId),
  })
  const org = query.data
  const showMigration = org?.kind === 'ENTERPRISE'
  const validTabs = showMigration
    ? ['overview', 'members', 'accounts', 'migration']
    : ['overview', 'members', 'accounts']
  const activeTab =
    typeof search.tab === 'string' && validTabs.includes(search.tab)
      ? search.tab
      : 'overview'

  return (
    <PageLayout
      title={org ? `${org.name}（${orgKindLabel(org.kind)}）` : '组织详情'}
      description={`组织 ID：${orgId}`}
      actions={
        <Button variant='outline' asChild>
          <Link to='/organizations'>返回组织目录</Link>
        </Button>
      }
    >
      <QueryContent query={query}>
        {(detail) => (
          <Tabs
            value={activeTab}
            onValueChange={(next) =>
              void navigate({
                to: '.',
                search: (next === 'overview' ? {} : { tab: next }) as never,
              })
            }
            className='gap-5'
          >
            <TabsList aria-label='组织详情视图'>
              <TabsTrigger value='overview'>概览与状态</TabsTrigger>
              <TabsTrigger value='members'>
                成员（{detail.members.length}）
              </TabsTrigger>
              <TabsTrigger value='accounts'>
                计费账户（{detail.billing_accounts.length}）
              </TabsTrigger>
              {showMigration && (
                <TabsTrigger value='migration'>企业迁移</TabsTrigger>
              )}
            </TabsList>
            <TabsContent value='overview'>
              <OrganizationCard orgId={orgId} />
            </TabsContent>
            <TabsContent value='members'>
              <SectionCard title='组织成员'>
                <DataGrid
                  rows={detail.members}
                  columns={memberColumns}
                  getRowId={(row) => row.member_id || row.user_id}
                  emptyText='暂无成员'
                />
              </SectionCard>
            </TabsContent>
            <TabsContent value='accounts'>
              <SectionCard
                title='关联计费账户'
                description='点击计费账户名称可直接查看钱包、流水、API Key 与专属定价。'
              >
                <DataGrid
                  rows={normalizeAccounts(detail.billing_accounts)}
                  columns={accountColumns}
                  getRowId={(row) => row.id}
                  emptyText='暂无计费账户'
                />
              </SectionCard>
            </TabsContent>
            {showMigration && (
              <TabsContent value='migration'>
                <MigrationCard orgId={orgId} />
              </TabsContent>
            )}
          </Tabs>
        )}
      </QueryContent>
    </PageLayout>
  )
}
