import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { usersApi } from '@/api'
import { UserPlus } from 'lucide-react'
import { type PlatformUser } from '@/api/users'
import { useAuthStore } from '@/stores/auth-store'
import { formatDateTime } from '@/lib/datetime'
import { statusOptions } from '@/lib/status'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'
import { ConfirmAction } from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import {
  ResourceTable,
  RowActions,
  type FilterField,
} from '@/components/resource-table'
import { ResetPasswordDialog, UserFormDialog } from './user-form-dialog'

const filters: FilterField[] = [
  { key: 'search', label: '关键词（姓名/邮箱）' },
  {
    key: 'is_platform_admin',
    label: '角色',
    options: [
      { value: 'true', label: '平台管理员' },
      { value: 'false', label: '客户' },
    ],
  },
  { key: 'status', label: '状态', options: statusOptions('user') },
]

type UserChange = {
  user: PlatformUser
  kind: 'status' | 'role'
}

function describeChange({ user, kind }: UserChange) {
  if (kind === 'role')
    return user.is_platform_admin
      ? {
          title: '取消管理员权限',
          description: `${user.email} 将失去平台管理权限，并退出所有登录。`,
          body: { is_platform_admin: false },
          destructive: true,
        }
      : {
          title: '设为平台管理员',
          description: `${user.email} 将获得全部平台管理权限，无法再使用客户端，并会退出所有登录。`,
          body: { is_platform_admin: true },
          destructive: true,
        }
  return user.status === 'ACTIVE'
    ? {
        title: '停用用户',
        description: `${user.email} 将无法登录，并会退出所有登录。`,
        body: { status: 'SUSPENDED' as const },
        destructive: true,
      }
    : {
        title: '恢复用户',
        description: `${user.email} 将可以重新登录。`,
        body: { status: 'ACTIVE' as const },
        destructive: false,
      }
}

export function UsersPage() {
  const currentUserId = useAuthStore((state) => state.session?.user.id)
  const [creating, setCreating] = useState(false)
  const [change, setChange] = useState<UserChange | null>(null)
  const [resetting, setResetting] = useState<PlatformUser | null>(null)
  const details = change && describeChange(change)

  const columns: ColumnDef<PlatformUser>[] = [
    {
      accessorKey: 'display_name',
      header: '名称',
      cell: ({ row }) => (
        <Link
          to='/users/$userId'
          params={{ userId: row.original.id }}
          className='font-medium text-primary underline underline-offset-4'
        >
          {row.original.display_name || row.original.email}
        </Link>
      ),
    },
    { accessorKey: 'email', header: '邮箱' },
    {
      accessorKey: 'is_platform_admin',
      header: '角色',
      cell: ({ row }) => (
        <Badge
          variant={row.original.is_platform_admin ? 'default' : 'secondary'}
        >
          {row.original.is_platform_admin ? '平台管理员' : '客户'}
        </Badge>
      ),
    },
    {
      accessorKey: 'status',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='user' value={row.original.status} />
      ),
    },
    {
      accessorKey: 'org_count',
      header: '组织数',
      cell: ({ row }) => row.original.org_count ?? '—',
    },
    {
      accessorKey: 'billing_account_count',
      header: '计费账户数',
      cell: ({ row }) => row.original.billing_account_count ?? '—',
    },
    {
      accessorKey: 'last_login_at',
      header: '最近登录',
      cell: ({ row }) =>
        row.original.last_login_at
          ? formatDateTime(row.original.last_login_at)
          : '从未登录',
    },
    {
      accessorKey: 'id',
      header: '用户 ID',
      cell: ({ row }) => <CopyableText value={row.original.id} />,
    },
    {
      accessorKey: 'created_at',
      header: '创建时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      id: 'actions',
      cell: ({ row }) => {
        const user = row.original
        const disabled =
          user.status === 'PENDING_ACTIVATION' || user.id === currentUserId
        return (
          <RowActions
            actions={[
              {
                label: user.status === 'SUSPENDED' ? '恢复' : '停用',
                destructive: user.status !== 'SUSPENDED',
                disabled,
                onSelect: () => setChange({ user, kind: 'status' }),
              },
              {
                label: '重置密码',
                disabled,
                onSelect: () => setResetting(user),
              },
              {
                label: user.is_platform_admin ? '取消管理员权限' : '设为管理员',
                disabled,
                onSelect: () => setChange({ user, kind: 'role' }),
              },
            ]}
          />
        )
      },
    },
  ]

  return (
    <PageLayout
      title='用户'
      description='管理账号状态和平台管理员权限。待激活的用户和当前登录账号不能在这里修改。'
      actions={
        <Button onClick={() => setCreating(true)}>
          <UserPlus /> 创建用户
        </Button>
      }
    >
      <ResourceTable
        resource='users'
        fetchPage={usersApi.list}
        columns={columns}
        filters={filters}
        getRowId={(user) => user.id}
      />
      {creating && (
        <UserFormDialog mode='create' onClose={() => setCreating(false)} />
      )}
      {resetting && (
        <ResetPasswordDialog
          user={resetting}
          onClose={() => setResetting(null)}
        />
      )}
      {change && details && (
        <ConfirmAction
          title={details.title}
          description={details.description}
          confirmText={details.title}
          destructive={details.destructive}
          successText='用户已更新'
          pendingText='用户已更新，企业权限正在同步'
          refresh={['users']}
          onConfirm={() => usersApi.update(change.user.id, details.body)}
          onClose={() => setChange(null)}
        />
      )}
    </PageLayout>
  )
}
