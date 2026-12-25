import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { ConfirmDialog } from '@gateway/console-ui/chrome/confirm-dialog'
import { Amount } from '@gateway/console-ui/display/amount'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import {
  type AdminAlertDelivery,
  type AdminAlertRule,
  type AdminOrg,
  type AdminOrgInvitation,
} from '@/api/ops'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'

const ALERT_RULE_KIND_LABELS: Record<AdminAlertRule['kind'], string> = {
  LOW_BALANCE: '低余额告警',
  DAILY_SPEND: '单日消费告警',
  ERROR_RATE: '错误率告警',
}

const ALERT_DELIVERY_STATUS_LABELS: Record<
  AdminAlertDelivery['status'],
  string
> = {
  PENDING: '排队中',
  DELIVERED: '已投递',
  FAILED: '投递失败',
}

function formatErrorRateThreshold(thresholdAtoms: string): string {
  const bps = Number(thresholdAtoms)
  if (!Number.isFinite(bps)) return thresholdAtoms
  return `${(bps / 100).toFixed(2)}% (${thresholdAtoms} bps)`
}

export function OrgInvitationsAlertsSection({ org }: { org: AdminOrg }) {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const isTeam = org.kind === 'TEAM'
  const [revokingInv, setRevokingInv] = useState<AdminOrgInvitation | null>(
    null
  )

  const invitationsQuery = useQuery({
    queryKey: ['admin-org-invitations', org.id],
    queryFn: () => opsApi.listOrgInvitations(org.id),
    enabled: isTeam,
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
    <div className='space-y-5'>
      {isTeam && (
        <div className='space-y-2.5'>
          <h4 className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
            组织邀请记录
          </h4>
          <QueryContent query={invitationsQuery}>
            {({ items }) =>
              items.length === 0 ? (
                <p className='rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-4 text-[12px] text-[var(--text-muted)]'>
                  该组织暂无邀请记录。
                </p>
              ) : (
                <div className='token-card overflow-hidden'>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>受邀邮箱</TableHead>
                        <TableHead>角色</TableHead>
                        <TableHead>状态</TableHead>
                        <TableHead>过期时间</TableHead>
                        <TableHead className='w-px text-right'>操作</TableHead>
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
                            <TableCell className='font-mono-tabular text-[12px]'>
                              {inv.email}
                            </TableCell>
                            <TableCell>
                              <Badge
                                variant='secondary'
                                className='font-mono-tabular'
                              >
                                {inv.role}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              <Badge
                                variant={
                                  accepted
                                    ? 'success'
                                    : expired
                                      ? 'destructive'
                                      : 'warning'
                                }
                              >
                                {accepted
                                  ? '已接受'
                                  : expired
                                    ? '已过期'
                                    : '待接受'}
                              </Badge>
                            </TableCell>
                            <TableCell className='font-mono-tabular text-[12px] whitespace-nowrap text-[var(--text-muted)]'>
                              {formatDateTime(inv.expires_at)}
                            </TableCell>
                            <TableCell className='w-px text-right whitespace-nowrap'>
                              {!accepted && (
                                <Button
                                  type='button'
                                  size='sm'
                                  variant='ghost'
                                  onClick={() => setRevokingInv(inv)}
                                  className='hover-danger-bg text-[var(--status-danger)] hover:text-[var(--status-danger)]'
                                >
                                  <Trash2
                                    className='size-3.5'
                                    aria-hidden='true'
                                  />
                                  <span>撤销</span>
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
      )}

      <div className='space-y-2.5'>
        <h4 className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
          告警规则与投递（只读排查）
        </h4>
        <QueryContent query={alertsQuery}>
          {({ rules, deliveries }) => (
            <div className='space-y-3'>
              {rules.length === 0 ? (
                <p className='rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-4 text-[12px] text-[var(--text-muted)]'>
                  {isTeam
                    ? '该组织尚未配置告警规则。'
                    : '该个人账户尚未配置告警规则。'}
                </p>
              ) : (
                <div className='token-card overflow-hidden'>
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
                          <TableCell className='text-[12.5px] font-medium text-[var(--text-primary)]'>
                            {ALERT_RULE_KIND_LABELS[rule.kind] ?? rule.kind}
                          </TableCell>
                          <TableCell className='font-mono-tabular text-[12px] whitespace-nowrap'>
                            {rule.kind === 'ERROR_RATE' ? (
                              <span>
                                {formatErrorRateThreshold(rule.threshold_atoms)}
                              </span>
                            ) : (
                              <Amount
                                atoms={rule.threshold_atoms}
                                currency={org.settlement_currency}
                                registry={registry}
                              />
                            )}
                          </TableCell>
                          <TableCell className='max-w-[200px] truncate text-[12px] text-[var(--text-muted)]'>
                            {[rule.webhook_url, rule.notify_email]
                              .filter(Boolean)
                              .join(' · ') || '—'}
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={rule.enabled ? 'success' : 'secondary'}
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
                <div className='token-card overflow-hidden'>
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
                          <TableCell className='font-mono-tabular text-[12px]'>
                            {del.channel}
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={
                                del.status === 'DELIVERED'
                                  ? 'success'
                                  : del.status === 'FAILED'
                                    ? 'destructive'
                                    : 'warning'
                              }
                            >
                              {ALERT_DELIVERY_STATUS_LABELS[del.status] ??
                                del.status}
                            </Badge>
                          </TableCell>
                          <TableCell className='font-mono-tabular text-[12px] whitespace-nowrap'>
                            {del.attempts}次
                            {del.last_http_status
                              ? ` · HTTP ${del.last_http_status}`
                              : ''}
                          </TableCell>
                          <TableCell className='max-w-[180px] truncate text-[12px] text-[var(--text-muted)]'>
                            {del.last_error ?? '—'}
                          </TableCell>
                          <TableCell className='font-mono-tabular text-[12px] whitespace-nowrap text-[var(--text-muted)]'>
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
