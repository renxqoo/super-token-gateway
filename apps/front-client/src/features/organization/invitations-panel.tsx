import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { orgsApi } from '@/api'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { ErrorAlert } from '@gateway/console-ui/display/error-alert'
import { ConfirmAction } from '@gateway/console-ui/form'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { DataGrid, RowActions } from '@gateway/console-ui/table'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@gateway/console-ui/ui/dialog'
import { Label } from '@gateway/console-ui/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { Textarea } from '@gateway/console-ui/ui/textarea'
import { Loader2, RefreshCw, UserPlus, Users } from 'lucide-react'
import { toast } from 'sonner'
import {
  type BatchOrgInvitationsResponse,
  type CreateInvitationResponse,
  type OrgInvitation,
  type OrgMemberRole,
} from '@/api/orgs'
import { describeError } from '@/lib/api-error'
import { StatusBadge } from '@/components/display/status-badge'
import { invitationDeliveryText, resolveInviteUrl } from './invitation-format'

function invitationStatusOf(
  inv: OrgInvitation
): 'ACCEPTED' | 'EXPIRED' | 'PENDING' {
  if (inv.accepted_at) return 'ACCEPTED'
  if (Date.parse(inv.expires_at) <= Date.now()) return 'EXPIRED'
  return 'PENDING'
}

const SKIP_REASON_LABELS: Record<string, string> = {
  already_member: '已是组织成员',
  invitation_already_pending: '存在待处理邀请',
  duplicate_in_batch: '批次内重复',
}

function BatchInviteDialog({
  orgId,
  isOrgOwner,
  onDone,
  onClose,
}: {
  orgId: string
  isOrgOwner: boolean
  onDone: (res: BatchOrgInvitationsResponse) => void
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [emailsText, setEmailsText] = useState('')
  const [role, setRole] = useState<OrgMemberRole>('MEMBER')
  const [validationError, setValidationError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: (items: { email: string; role: OrgMemberRole }[]) =>
      orgsApi.batchCreateInvitations(orgId, { items }),
    onSuccess: ({ data }) => {
      toast.success(
        `批量邀请已创建 ${data.created.length} 条${data.skipped.length > 0 ? `，跳过 ${data.skipped.length} 条` : ''}`
      )
      void queryClient.invalidateQueries({ queryKey: ['client-org-invites'] })
      void queryClient.invalidateQueries({
        queryKey: ['client-pending-invitations'],
      })
      onDone(data)
      onClose()
    },
  })

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const rawEmails = emailsText
      .split(/[\n,;]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
    if (rawEmails.length === 0) {
      setValidationError('请输入至少一个受邀邮箱')
      return
    }
    if (rawEmails.length > 50) {
      setValidationError('单次批量邀请最多支持 50 个邮箱')
      return
    }
    const invalid = rawEmails.find((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))
    if (invalid) {
      setValidationError(`邮箱格式无效：${invalid}`)
      return
    }
    setValidationError(null)
    mutation.mutate(rawEmails.map((email) => ({ email, role })))
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !mutation.isPending && onClose()}
    >
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>批量邀请成员</DialogTitle>
          <DialogDescription>
            每行或逗号分隔输入一个邮箱（最多 50
            个）。系统将自动过滤已是成员或存在待处理邀请的邮箱，并写入邮件投递队列。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className='space-y-4'>
          <div className='space-y-1.5'>
            <Label htmlFor='batch-invite-emails'>受邀邮箱列表</Label>
            <Textarea
              id='batch-invite-emails'
              rows={5}
              placeholder={'alice@company.com\nbob@company.com'}
              value={emailsText}
              onChange={(e) => setEmailsText(e.target.value)}
            />
          </div>
          <div className='space-y-1.5'>
            <Label htmlFor='batch-invite-role'>分配角色</Label>
            <Select
              value={role}
              onValueChange={(v) => setRole(v as OrgMemberRole)}
            >
              <SelectTrigger id='batch-invite-role'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='MEMBER'>成员（MEMBER）</SelectItem>
                <SelectItem value='ADMIN'>管理员（ADMIN）</SelectItem>
                {isOrgOwner && (
                  <SelectItem value='OWNER'>所有者（OWNER）</SelectItem>
                )}
              </SelectContent>
            </Select>
          </div>
          {validationError && (
            <p className='text-sm text-destructive'>{validationError}</p>
          )}
          {mutation.isError && <ErrorAlert error={mutation.error} write />}
          <DialogFooter>
            <Button
              type='button'
              variant='outline'
              disabled={mutation.isPending}
              onClick={onClose}
            >
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending && <Loader2 className='animate-spin' />}
              提交批量邀请
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function InvitationsPanel({
  orgId,
  isOrgOwner,
  onOpenSingleInvite,
  onNewInviteResult,
}: {
  orgId: string
  isOrgOwner: boolean
  onOpenSingleInvite: () => void
  onNewInviteResult: (result: CreateInvitationResponse) => void
}) {
  const queryClient = useQueryClient()
  const [batchOpen, setBatchOpen] = useState(false)
  const [batchResult, setBatchResult] =
    useState<BatchOrgInvitationsResponse | null>(null)
  const [revoking, setRevoking] = useState<OrgInvitation | null>(null)

  const invitesQuery = useQuery({
    queryKey: ['client-org-invites', orgId],
    queryFn: () => orgsApi.listInvitations(orgId),
  })

  const resendMutation = useMutation({
    mutationFn: (inv: OrgInvitation) => orgsApi.resendInvitation(orgId, inv.id),
    onSuccess: ({ data }) => {
      toast.success(
        data.mail_delivery === 'smtp_not_configured'
          ? `已刷新 ${data.invitation.email} 的邀请链接（未配置 SMTP，请手动复制发送）`
          : `已刷新 ${data.invitation.email} 的邀请链接，邮件已入队等待投递`
      )
      onNewInviteResult(data)
      void queryClient.invalidateQueries({ queryKey: ['client-org-invites'] })
      void queryClient.invalidateQueries({
        queryKey: ['client-pending-invitations'],
      })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const columns: ColumnDef<OrgInvitation>[] = [
    { accessorKey: 'email', header: '受邀邮箱' },
    {
      accessorKey: 'role',
      header: '角色',
      cell: ({ row }) => (
        <StatusBadge domain='orgRole' value={row.original.role} />
      ),
    },
    {
      id: 'status',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge
          domain='invitationStatus'
          value={invitationStatusOf(row.original)}
        />
      ),
    },
    {
      accessorKey: 'expires_at',
      header: '过期时间',
      cell: ({ row }) => formatDateTime(row.original.expires_at),
    },
    {
      accessorKey: 'accepted_at',
      header: '接受时间',
      cell: ({ row }) => formatDateTime(row.original.accepted_at),
    },
    {
      id: 'actions',
      cell: ({ row: { original } }) => {
        if (original.accepted_at) return null
        return (
          <RowActions
            actions={[
              {
                label: '重发并刷新链接',
                onSelect: () => resendMutation.mutate(original),
              },
              {
                label: '撤销邀请',
                destructive: true,
                onSelect: () => setRevoking(original),
              },
            ]}
          />
        )
      },
    },
  ]

  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-center justify-end gap-2'>
        <Button size='sm' variant='outline' onClick={() => setBatchOpen(true)}>
          <Users className='size-3.5' /> 批量邀请
        </Button>
        <Button size='sm' onClick={onOpenSingleInvite}>
          <UserPlus className='size-3.5' /> 邀请成员
        </Button>
      </div>

      {batchResult && (
        <Alert data-testid='batch-invite-result-alert'>
          <AlertTitle>
            批量邀请结果：成功 {batchResult.created.length} 条
            {batchResult.skipped.length > 0
              ? `，跳过 ${batchResult.skipped.length} 条`
              : ''}
          </AlertTitle>
          <AlertDescription className='mt-2 space-y-2 text-xs'>
            <div className='font-medium text-foreground'>
              {invitationDeliveryText(batchResult.mail_delivery)}
            </div>
            {batchResult.created.map((entry) => (
              <div
                key={entry.invitation.id}
                className='flex flex-wrap items-center justify-between gap-2'
              >
                <span className='font-medium'>{entry.invitation.email}</span>
                <CopyableText
                  value={resolveInviteUrl(entry.invite_url, entry.token)}
                  className='max-w-full font-mono text-[11px] break-all'
                />
              </div>
            ))}
            {batchResult.skipped.length > 0 && (
              <div className='border-t pt-2 text-muted-foreground'>
                已跳过：
                {batchResult.skipped
                  .map(
                    (s) =>
                      `${s.email}（${SKIP_REASON_LABELS[s.reason] ?? s.reason}）`
                  )
                  .join('；')}
              </div>
            )}
            <div className='flex justify-end'>
              <Button
                size='sm'
                variant='ghost'
                onClick={() => setBatchResult(null)}
              >
                关闭
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      )}

      <QueryContent query={invitesQuery}>
        {({ items }) => (
          <DataGrid
            rows={items}
            columns={columns}
            getRowId={(item) => item.id}
            emptyText='暂无邀请记录。'
          />
        )}
      </QueryContent>

      {batchOpen && (
        <BatchInviteDialog
          orgId={orgId}
          isOrgOwner={isOrgOwner}
          onDone={setBatchResult}
          onClose={() => setBatchOpen(false)}
        />
      )}

      {revoking && (
        <ConfirmAction
          title='撤销组织邀请'
          description={`确认撤销发往 ${revoking.email} 的邀请吗？原邀请链接将立即失效。`}
          confirmText='确认撤销'
          destructive
          successText='邀请已撤销'
          refresh={['client-org-invites', 'client-pending-invitations']}
          onConfirm={() => orgsApi.revokeInvitation(orgId, revoking.id)}
          onClose={() => setRevoking(null)}
        />
      )}

      {resendMutation.isPending && (
        <p className='inline-flex items-center gap-1 text-xs text-muted-foreground'>
          <RefreshCw className='size-3 animate-spin' /> 正在重新生成邀请链接…
        </p>
      )}
    </div>
  )
}
