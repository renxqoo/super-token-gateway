import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { opsApi } from '@/api'
import { ConfirmDialog } from '@gateway/console-ui/chrome/confirm-dialog'
import { Amount } from '@gateway/console-ui/display/amount'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { formatCurrencyAtoms } from '@gateway/console-ui/lib/money'
import { EmptyState } from '@gateway/console-ui/page/empty-state'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import {
  ArrowUpRight,
  KeyRound,
  PauseCircle,
  PlayCircle,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import { type AdminOrg, type AdminOrgMember } from '@/api/ops'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'
import { computeAllocationUsage } from './org-balance-helpers'

export function OrgMembersPanel({
  org,
  members,
  orgLevelApiKeyCount = 0,
  onNavigateClose,
}: {
  org: AdminOrg
  members: AdminOrgMember[]
  orgLevelApiKeyCount?: number
  onNavigateClose?: () => void
}) {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const [removing, setRemoving] = useState<AdminOrgMember | null>(null)
  const isTeam = org.kind === 'TEAM'
  const memberKeyTotal = members.reduce(
    (sum, member) => sum + member.api_key_count,
    0
  )
  const totalActiveKeys = memberKeyTotal + orgLevelApiKeyCount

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

  const orgLevelSummary = isTeam ? (
    <div className='token-well flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-[12.5px]'>
      <div className='flex flex-wrap items-center gap-x-3 gap-y-1'>
        <span className='inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)]'>
          <KeyRound
            className='size-3.5 text-[var(--brand-text)]'
            aria-hidden='true'
          />
          <span>组织级密钥（未绑定成员）：{orgLevelApiKeyCount} 个</span>
        </span>
        <span className='font-mono-tabular text-[12px] text-[var(--text-muted)]'>
          活跃密钥合计 {totalActiveKeys} 个（成员名下 {memberKeyTotal} + 组织级{' '}
          {orgLevelApiKeyCount}）
        </span>
      </div>
      <Button asChild size='sm' variant='outline' className='h-7 text-[12px]'>
        <Link
          to='/api-keys'
          search={{ organization_id: org.id }}
          onClick={onNavigateClose}
        >
          <span>查看全部 API Keys</span>
          <ArrowUpRight className='size-3.5' aria-hidden='true' />
        </Link>
      </Button>
    </div>
  ) : null

  if (members.length === 0) {
    return (
      <div className='space-y-4'>
        {orgLevelSummary}
        <EmptyState
          title='该组织暂无成员记录'
          description='组织所有者可通过开发者门户邀请成员加入。'
        />
      </div>
    )
  }

  return (
    <div className='space-y-4'>
      {orgLevelSummary}
      <div className='token-card overflow-hidden'>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>成员</TableHead>
              <TableHead>角色</TableHead>
              <TableHead>状态</TableHead>
              <TableHead className='text-right'>活跃 Key / 子配额</TableHead>
              <TableHead className='w-px text-right'>操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.map((member) => (
              <TableRow key={member.user_id} className='h-16'>
                <TableCell>
                  <div className='font-semibold text-[var(--text-primary)]'>
                    {member.name || member.email || member.user_id}
                  </div>
                  <div className='font-mono-tabular mt-0.5 text-[11.5px] text-[var(--text-muted)]'>
                    {member.email ?? member.user_id}
                  </div>
                  <div className='font-mono-tabular mt-0.5 text-[11px] text-[var(--text-muted)]'>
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
                      <SelectTrigger
                        size='sm'
                        className='font-mono-tabular w-28 text-[12px]'
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value='OWNER'>OWNER</SelectItem>
                        <SelectItem value='ADMIN'>ADMIN</SelectItem>
                        <SelectItem value='MEMBER'>MEMBER</SelectItem>
                      </SelectContent>
                    </Select>
                  ) : (
                    <Badge variant='brand' className='font-mono-tabular'>
                      {member.role}
                    </Badge>
                  )}
                </TableCell>
                <TableCell>
                  {member.suspended ? (
                    <Badge variant='destructive' className='gap-1'>
                      <span
                        aria-hidden='true'
                        className='size-1.5 rounded-full bg-[var(--status-danger)]'
                      />
                      <span>已暂停</span>
                    </Badge>
                  ) : (
                    <Badge variant='success' className='gap-1'>
                      <span
                        aria-hidden='true'
                        className='size-1.5 rounded-full bg-[var(--status-success)]'
                      />
                      <span>正常</span>
                    </Badge>
                  )}
                </TableCell>
                <TableCell className='font-mono-tabular text-right text-[12px] whitespace-nowrap'>
                  <div className='font-medium text-[var(--text-primary)]'>
                    {member.api_key_count} 个 Key
                  </div>
                  {member.allocated_atoms ? (
                    (() => {
                      const usage = computeAllocationUsage({
                        allocatedAtoms: member.allocated_atoms,
                        spentAtoms: member.spent_atoms,
                        overspentAtoms: member.overspent_atoms,
                      })
                      return usage.isOverspent ? (
                        <div className='mt-0.5 flex justify-end'>
                          <Badge
                            variant='destructive'
                            className='font-mono-tabular px-1.5 py-0 text-[10.5px]'
                          >
                            已超支 +
                            {formatCurrencyAtoms(
                              usage.overspentAtoms,
                              org.settlement_currency,
                              { registry }
                            )}{' '}
                            ({usage.percent.toFixed(1)}%)
                          </Badge>
                        </div>
                      ) : (
                        <div className='mt-0.5 text-[11.5px] text-[var(--text-muted)]'>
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
                      )
                    })()
                  ) : (
                    <div className='mt-0.5 text-[11.5px] text-[var(--text-muted)]'>
                      无独立配额
                    </div>
                  )}
                </TableCell>
                <TableCell className='w-px text-right whitespace-nowrap'>
                  {isTeam ? (
                    <div className='inline-flex items-center justify-end gap-1'>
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
                            <PlayCircle
                              className='size-3.5 text-[var(--status-success)]'
                              aria-hidden='true'
                            />
                            <span>恢复</span>
                          </>
                        ) : (
                          <>
                            <PauseCircle
                              className='size-3.5 text-[var(--status-warning)]'
                              aria-hidden='true'
                            />
                            <span>暂停</span>
                          </>
                        )}
                      </Button>
                      <Button
                        type='button'
                        size='icon'
                        variant='ghost'
                        aria-label={`移除成员 ${member.email ?? member.user_id}`}
                        onClick={() => setRemoving(member)}
                        className='hover-danger-bg size-8 text-[var(--status-danger)] hover:text-[var(--status-danger)]'
                      >
                        <Trash2 className='size-3.5' aria-hidden='true' />
                      </Button>
                    </div>
                  ) : (
                    <span className='text-[12px] text-[var(--text-muted)]'>
                      个人账户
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
        title='移除组织成员'
        desc={`确定将 ${removing?.email ?? removing?.user_id ?? ''} 移出「${org.name}」吗？该成员绑定的 API Key 和有效子配额将被立即吊销。`}
        cancelBtnText='取消'
        confirmText='确认移除'
        destructive
        isLoading={removeMutation.isPending}
        handleConfirm={() =>
          removing && removeMutation.mutate(removing.user_id)
        }
      />
    </div>
  )
}
