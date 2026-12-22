import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminOrg, type AdminOrgInvitation } from '@/api/ops'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { useCurrencies } from '@/hooks/use-currencies'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
import { QueryContent } from '@/components/page/query-content'

export function OrgInvitationsAlertsSection({ org }: { org: AdminOrg }) {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const [revokingInv, setRevokingInv] = useState<AdminOrgInvitation | null>(
    null
  )

  const invitationsQuery = useQuery({
    queryKey: ['admin-org-invitations', org.id],
    queryFn: () => opsApi.listOrgInvitations(org.id),
  })

  const alertsQuery = useQuery({
    queryKey: ['admin-org-alerts', org.id],
    queryFn: () => opsApi.getOrgAlerts(org.id),
  })

  const revokeInvMutation = useMutation({
    mutationFn: (invitationId: string) =>
      opsApi.revokeOrgInvitation(org.id, invitationId),
    onSuccess: () => {
      toast.success('组织邀请已撤销')
      setRevokingInv(null)
      void queryClient.invalidateQueries({
        queryKey: ['admin-org-invitations', org.id],
      })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const nowMs = invitationsQuery.dataUpdatedAt

  return (
    <div className='space-y-4'>
      <div className='space-y-2'>
        <h4 className='text-sm font-medium'>组织邀请记录（org_invitations）</h4>
        <QueryContent query={invitationsQuery}>
          {({ items }) =>
            items.length === 0 ? (
              <p className='rounded-md border border-dashed p-3 text-xs text-muted-foreground'>
                该组织暂无邀请记录。
              </p>
            ) : (
              <div className='overflow-x-auto rounded-md border'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>受邀邮箱</TableHead>
                      <TableHead>角色</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead>过期时间</TableHead>
                      <TableHead className='text-right'>操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((inv) => {
                      const accepted = Boolean(inv.accepted_at)
                      const expired =
                        !accepted &&
                        nowMs > 0 &&
                        Date.parse(inv.expires_at) <= nowMs
                      return (
                        <TableRow key={inv.id}>
                          <TableCell className='font-mono text-xs'>
                            {inv.email}
                          </TableCell>
                          <TableCell>
                            <Badge variant='outline'>{inv.role}</Badge>
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={
                                accepted
                                  ? 'secondary'
                                  : expired
                                    ? 'destructive'
                                    : 'outline'
                              }
                            >
                              {accepted
                                ? '已接受'
                                : expired
                                  ? '已过期'
                                  : '待接受'}
                            </Badge>
                          </TableCell>
                          <TableCell className='text-xs text-muted-foreground'>
                            {formatDateTime(inv.expires_at)}
                          </TableCell>
                          <TableCell className='text-right'>
                            {!accepted && (
                              <Button
                                type='button'
                                size='sm'
                                variant='outline'
                                onClick={() => setRevokingInv(inv)}
                              >
                                <Trash2 className='size-3.5' /> 撤销
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </div>
            )
          }
        </QueryContent>
      </div>

      <div className='space-y-2'>
        <h4 className='text-sm font-medium'>
          告警规则与投递（只读排查：alert_rules / alert_deliveries）
        </h4>
        <QueryContent query={alertsQuery}>
          {({ rules, deliveries }) => (
            <div className='space-y-3'>
              {rules.length === 0 ? (
                <p className='rounded-md border border-dashed p-3 text-xs text-muted-foreground'>
                  该组织尚未配置告警规则。
                </p>
              ) : (
                <div className='overflow-x-auto rounded-md border'>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>类型</TableHead>
                        <TableHead>阈值</TableHead>
                        <TableHead>通知目标</TableHead>
                        <TableHead>状态</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rules.map((rule) => (
                        <TableRow key={rule.id}>
                          <TableCell className='font-mono text-xs'>
                            {rule.kind}
                          </TableCell>
                          <TableCell className='font-mono text-xs'>
                            <Amount
                              atoms={rule.threshold_atoms}
                              currency={org.settlement_currency}
                              registry={registry}
                            />
                          </TableCell>
                          <TableCell className='max-w-[200px] truncate text-xs text-muted-foreground'>
                            {[rule.webhook_url, rule.notify_email]
                              .filter(Boolean)
                              .join(' · ') || '—'}
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={rule.enabled ? 'secondary' : 'outline'}
                            >
                              {rule.enabled ? '启用' : '停用'}
                            </Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
              {deliveries.length > 0 && (
                <div className='overflow-x-auto rounded-md border'>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>通道</TableHead>
                        <TableHead>状态</TableHead>
                        <TableHead>尝试 / HTTP</TableHead>
                        <TableHead>最近错误</TableHead>
                        <TableHead>时间</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {deliveries.slice(0, 10).map((del) => (
                        <TableRow key={del.id}>
                          <TableCell className='font-mono text-xs'>
                            {del.channel}
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={
                                del.status === 'DELIVERED'
                                  ? 'secondary'
                                  : del.status === 'FAILED'
                                    ? 'destructive'
                                    : 'outline'
                              }
                            >
                              {del.status}
                            </Badge>
                          </TableCell>
                          <TableCell className='font-mono text-xs'>
                            {del.attempts}次
                            {del.last_http_status
                              ? ` · HTTP ${del.last_http_status}`
                              : ''}
                          </TableCell>
                          <TableCell className='max-w-[180px] truncate text-xs text-muted-foreground'>
                            {del.last_error ?? '—'}
                          </TableCell>
                          <TableCell className='text-xs text-muted-foreground'>
                            {formatDateTime(del.created_at)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>
          )}
        </QueryContent>
      </div>

      <ConfirmDialog
        open={Boolean(revokingInv)}
        onOpenChange={(open) => !open && setRevokingInv(null)}
        title='撤销组织邀请'
        desc={`确认撤销发送给「${revokingInv?.email ?? ''}」的邀请吗？撤销后原邀请链接将失效。`}
        cancelBtnText='取消'
        confirmText='确认撤销'
        destructive
        isLoading={revokeInvMutation.isPending}
        handleConfirm={() =>
          revokingInv && revokeInvMutation.mutate(revokingInv.id)
        }
      />
    </div>
  )
}
