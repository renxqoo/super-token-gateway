import { useState } from 'react'
import { type ColumnDef } from '@tanstack/react-table'
import { usersApi } from '@/api'
import { MailPlus } from 'lucide-react'
import { type UserInvitation } from '@/api/users'
import { formatDateTime } from '@/lib/datetime'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/display/status-badge'
import { ConfirmAction } from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { ResourceTable, RowActions } from '@/components/resource-table'
import { UserFormDialog } from './user-form-dialog'

type InvitationAction = {
  invitation: UserInvitation
  kind: 'resend' | 'revoke'
}

export function InvitationsPage() {
  const [inviting, setInviting] = useState(false)
  const [action, setAction] = useState<InvitationAction | null>(null)
  const revoking = action?.kind === 'revoke'

  const columns: ColumnDef<UserInvitation>[] = [
    { accessorKey: 'display_name', header: '名称' },
    { accessorKey: 'email', header: '邮箱' },
    {
      accessorKey: 'kind',
      header: '类型',
      cell: ({ row }) =>
        row.original.kind === 'ENTERPRISE_OWNER' ? '企业所有者' : '普通账号',
    },
    {
      accessorKey: 'status',
      header: '邀请状态',
      cell: ({ row }) => (
        <StatusBadge domain='invitation' value={row.original.status} />
      ),
    },
    {
      accessorKey: 'delivery_status',
      header: '邮件状态',
      cell: ({ row }) => (
        <StatusBadge domain='delivery' value={row.original.delivery_status} />
      ),
    },
    {
      accessorKey: 'expires_at',
      header: '过期时间',
      cell: ({ row }) => formatDateTime(row.original.expires_at),
    },
    {
      accessorKey: 'created_at',
      header: '创建时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      id: 'actions',
      cell: ({ row }) => {
        const invitation = row.original
        const closed = !!invitation.used_at || !!invitation.revoked_at
        return (
          <RowActions
            actions={[
              {
                label: '重新发送',
                disabled: closed,
                onSelect: () => setAction({ invitation, kind: 'resend' }),
              },
              {
                label: '撤销',
                destructive: true,
                disabled: closed,
                onSelect: () => setAction({ invitation, kind: 'revoke' }),
              },
            ]}
          />
        )
      },
    },
  ]

  return (
    <PageLayout
      title='用户邀请'
      description='查看邀请和邮件状态，支持重新发送和撤销。'
      actions={
        <Button onClick={() => setInviting(true)}>
          <MailPlus /> 邀请用户
        </Button>
      }
    >
      <ResourceTable
        resource='invitations'
        fetchPage={usersApi.listInvitations}
        columns={columns}
        getRowId={(invitation) => invitation.id}
      />
      {inviting && (
        <UserFormDialog mode='invite' onClose={() => setInviting(false)} />
      )}
      {action && (
        <ConfirmAction
          title={revoking ? '撤销邀请' : '重新发送邀请'}
          description={
            revoking
              ? `发给 ${action.invitation.email} 的邀请链接将失效。`
              : `将重新向 ${action.invitation.email} 发送邀请，有效期延长 24 小时。`
          }
          confirmText={revoking ? '撤销' : '重新发送'}
          destructive={revoking}
          successText={revoking ? '邀请已撤销' : '邀请已重新发送'}
          refresh={['invitations']}
          onConfirm={() =>
            revoking
              ? usersApi.revokeInvitation(action.invitation.id)
              : usersApi.resendInvitation(action.invitation.id)
          }
          onClose={() => setAction(null)}
        />
      )}
    </PageLayout>
  )
}
