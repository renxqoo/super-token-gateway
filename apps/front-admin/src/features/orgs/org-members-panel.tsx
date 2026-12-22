import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { PauseCircle, PlayCircle, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminOrg, type AdminOrgMember } from '@/api/ops'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { useCurrencies } from '@/hooks/use-currencies'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Amount } from '@/components/display/amount'

export function OrgMembersPanel({
  org,
  members,
}: {
  org: AdminOrg
  members: AdminOrgMember[]
}) {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const [removing, setRemoving] = useState<AdminOrgMember | null>(null)
  const isTeam = org.kind === 'TEAM'

  const invalidate = () => {
    void queryClient.invalidateQueries({
      queryKey: ['admin-org-members', org.id],
    })
    void queryClient.invalidateQueries({
      queryKey: ['admin-org-allocations', org.id],
    })
    void queryClient.invalidateQueries({
      queryKey: ['admin-org-detail', org.id],
    })
    void queryClient.invalidateQueries({ queryKey: ['admin-orgs'] })
  }

  const updateMutation = useMutation({
    mutationFn: ({
      userId,
      role,
      suspended,
    }: {
      userId: string
      role?: 'OWNER' | 'ADMIN' | 'MEMBER'
      suspended?: boolean
    }) =>
      opsApi.updateOrgMember(org.id, userId, {
        ...(role !== undefined ? { role } : {}),
        ...(suspended !== undefined ? { suspended } : {}),
      }),
    onSuccess: (_res, vars) => {
      if (vars.suspended !== undefined && vars.role === undefined) {
        toast.success(
          vars.suspended ? '已暂停该成员访问权限' : '已恢复该成员访问权限'
        )
      } else {
        toast.success('成员角色已更新')
      }
      invalidate()
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const removeMutation = useMutation({
    mutationFn: (userId: string) => opsApi.removeOrgMember(org.id, userId),
    onSuccess: () => {
      toast.success('已移出成员并同步吊销其绑定的密钥与配额')
      setRemoving(null)
      invalidate()
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  if (members.length === 0) {
    return (
      <div className='rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground'>
        该组织暂无成员记录。
      </div>
    )
  }

  return (
    <>
      <div className='overflow-x-auto rounded-md border'>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>成员</TableHead>
              <TableHead>角色</TableHead>
              <TableHead>状态</TableHead>
              <TableHead className='text-right'>活跃 Key / 子配额</TableHead>
              <TableHead className='text-right'>操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.map((member) => (
              <TableRow key={member.user_id}>
                <TableCell className='text-xs'>
                  <div className='font-medium'>
                    {member.name || member.email || member.user_id}
                  </div>
                  <div className='font-mono text-muted-foreground'>
                    {member.email ?? member.user_id}
                  </div>
                  <div className='text-[11px] text-muted-foreground'>
                    加入：{formatDateTime(member.created_at)}
                  </div>
                </TableCell>
                <TableCell>
                  {isTeam ? (
                    <Select
                      value={member.role}
                      disabled={updateMutation.isPending}
                      onValueChange={(next) =>
                        updateMutation.mutate({
                          userId: member.user_id,
                          role: next as 'OWNER' | 'ADMIN' | 'MEMBER',
                        })
                      }
                    >
                      <SelectTrigger className='h-7 w-28 text-xs'>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value='OWNER'>OWNER</SelectItem>
                        <SelectItem value='ADMIN'>ADMIN</SelectItem>
                        <SelectItem value='MEMBER'>MEMBER</SelectItem>
                      </SelectContent>
                    </Select>
                  ) : (
                    <Badge variant='secondary'>{member.role}</Badge>
                  )}
                </TableCell>
                <TableCell>
                  {member.suspended ? (
                    <Badge variant='destructive'>已暂停</Badge>
                  ) : (
                    <Badge variant='secondary'>正常</Badge>
                  )}
                </TableCell>
                <TableCell className='text-right font-mono text-xs'>
                  <div>{member.api_key_count} 个 Key</div>
                  {member.allocated_atoms ? (
                    <div className='text-muted-foreground'>
                      余{' '}
                      <Amount
                        atoms={member.remaining_atoms ?? '0'}
                        currency={org.settlement_currency}
                        registry={registry}
                      />{' '}
                      /{' '}
                      <Amount
                        atoms={member.allocated_atoms}
                        currency={org.settlement_currency}
                        registry={registry}
                      />
                    </div>
                  ) : (
                    <div className='text-muted-foreground'>无独立配额</div>
                  )}
                </TableCell>
                <TableCell className='text-right'>
                  {isTeam ? (
                    <div className='inline-flex items-center gap-1'>
                      <Button
                        type='button'
                        size='sm'
                        variant='outline'
                        disabled={updateMutation.isPending}
                        onClick={() =>
                          updateMutation.mutate({
                            userId: member.user_id,
                            suspended: !member.suspended,
                          })
                        }
                      >
                        {member.suspended ? (
                          <>
                            <PlayCircle className='size-3.5' /> 恢复
                          </>
                        ) : (
                          <>
                            <PauseCircle className='size-3.5' /> 暂停
                          </>
                        )}
                      </Button>
                      <Button
                        type='button'
                        size='icon'
                        variant='ghost'
                        aria-label={`移除成员 ${member.email ?? member.user_id}`}
                        onClick={() => setRemoving(member)}
                      >
                        <Trash2 className='size-3.5 text-destructive' />
                      </Button>
                    </div>
                  ) : (
                    <span className='text-xs text-muted-foreground'>
                      个人空间
                    </span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <ConfirmDialog
        open={Boolean(removing)}
        onOpenChange={(open) => !open && setRemoving(null)}
        title='移除企业成员'
        desc={`确定将 ${removing?.email ?? removing?.user_id ?? ''} 移出「${org.name}」吗？该成员绑定的 API Key 和有效子配额将被立即吊销。`}
        cancelBtnText='取消'
        confirmText='确认移除'
        destructive
        isLoading={removeMutation.isPending}
        handleConfirm={() =>
          removing && removeMutation.mutate(removing.user_id)
        }
      />
    </>
  )
}
