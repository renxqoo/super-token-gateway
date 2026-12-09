import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { parityApi } from '@/api'
import { type AdminOrgDetail, type AdminOrgMember } from '@/api/parity'
import { formatDateTime } from '@/lib/datetime'
import { billingUnitLabel } from '@/lib/money'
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CopyableText } from '@/components/display/copyable-text'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid, Pager } from '@/components/resource-table'
import { MigrationCard, OrganizationCard } from './operations-page'

function orgKindLabel(kind: string) {
  if (kind === 'PERSONAL') return '个人'
  if (kind === 'ENTERPRISE') return '企业'
  return kind
}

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
  if (role === 'FINANCE') return '财务'
  if (role === 'DEVELOPER') return '开发者'
  if (role === 'VIEWER') return '只读成员'
  if (role === 'MEMBER') return '成员'
  return role
}

const memberColumns: ColumnDef<AdminOrgMember>[] = [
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

function OrgMembersTab({ orgId }: { orgId: string }) {
  const [search, setSearch] = useState('')
  const [role, setRole] = useState('ALL')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const query = useQuery({
    queryKey: ['admin-org-members', orgId, search, role, page, pageSize],
    queryFn: () =>
      parityApi.listOrgMembers(orgId, {
        limit: pageSize,
        offset: (page - 1) * pageSize,
        ...(search.trim() ? { search: search.trim() } : {}),
        ...(role !== 'ALL' ? { role } : {}),
      }),
  })
  return (
    <SectionCard
      title='组织成员'
      description='支持按成员姓名、邮箱与角色检索，按角色优先级分页展示。'
      actions={
        <div className='flex flex-wrap items-center gap-2'>
          <Select
            value={role}
            onValueChange={(next) => {
              setRole(next)
              setPage(1)
            }}
          >
            <SelectTrigger size='sm' className='h-8 w-32' aria-label='成员角色'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='ALL'>全部角色</SelectItem>
              <SelectItem value='OWNER'>所有者</SelectItem>
              <SelectItem value='ADMIN'>管理员</SelectItem>
              <SelectItem value='FINANCE'>财务</SelectItem>
              <SelectItem value='DEVELOPER'>开发者</SelectItem>
              <SelectItem value='VIEWER'>只读成员</SelectItem>
            </SelectContent>
          </Select>
          <Input
            placeholder='搜索成员名称或邮箱…'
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
          return (
            <div className='space-y-4'>
              <DataGrid
                rows={items}
                columns={memberColumns}
                getRowId={(row) => row.member_id || row.user_id}
                emptyText='暂无符合条件的成员'
              />
              <Pager
                page={page}
                pageSize={pageSize}
                hasNext={page * pageSize < totalCount}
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
                成员（{detail.member_count ?? detail.members.length}）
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
              <OrgMembersTab orgId={orgId} />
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
