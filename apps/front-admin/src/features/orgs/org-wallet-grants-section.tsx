import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { createIdempotencyKey } from '@gateway/console-ui/lib/validation'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@gateway/console-ui/ui/dialog'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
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
import { type AdminWalletGrant } from '@/api/billing'
import { type AdminOrg } from '@/api/ops'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'

export function OrgWalletGrantsSection({ org }: { org: AdminOrg }) {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const [revokeTarget, setRevokeTarget] = useState<AdminWalletGrant | null>(
    null
  )
  const [reason, setReason] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    createIdempotencyKey('grant_revoke')
  )
  const [error, setError] = useState<string | null>(null)

  const grantsQuery = useQuery({
    queryKey: ['admin-org-wallet-grants', org.id],
    queryFn: () => billingApi.listOrgWalletGrants(org.id),
  })

  const revokeMutation = useMutation({
    mutationFn: () => {
      if (!revokeTarget) throw new Error('未选择赠金批次')
      if (!reason.trim()) throw new Error('请填写撤销原因')
      if (idempotencyKey.trim().length < 8) {
        throw new Error('幂等键长度须至少 8 个字符')
      }
      return billingApi.revokeOrgWalletGrant(org.id, revokeTarget.id, {
        reason: reason.trim(),
        idempotency_key: idempotencyKey.trim(),
      })
    },
    onSuccess: ({ data }) => {
      toast.success(`赠金余量已撤销（扣除 ${data.revoked_atoms} atoms）`)
      setRevokeTarget(null)
      setReason('')
      setError(null)
      void queryClient.invalidateQueries({
        queryKey: ['admin-org-wallet-grants', org.id],
      })
      void queryClient.invalidateQueries({
        queryKey: ['admin-org-detail', org.id],
      })
      void queryClient.invalidateQueries({ queryKey: ['admin-orgs'] })
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <div className='space-y-2.5'>
      <h4 className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
        赠金批次
      </h4>
      <QueryContent query={grantsQuery}>
        {({ items }) =>
          items.length === 0 ? (
            <p className='rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-4 text-[12px] text-[var(--text-muted)]'>
              {org.kind === 'TEAM'
                ? '该组织暂无赠金发放批次。'
                : '该个人账户暂无赠金发放批次。'}
            </p>
          ) : (
            <div className='token-card overflow-hidden'>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>来源</TableHead>
                    <TableHead>剩余 / 初始</TableHead>
                    <TableHead>过期时间</TableHead>
                    <TableHead className='w-px text-right'>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((grant) => {
                    const revocable =
                      BigInt(grant.remaining_atoms) > 0n &&
                      grant.expired_at === null
                    return (
                      <TableRow key={grant.id}>
                        <TableCell>
                          <Badge
                            variant='secondary'
                            className='font-mono-tabular text-[11px]'
                          >
                            {grant.source}
                          </Badge>
                        </TableCell>
                        <TableCell className='font-mono-tabular text-[12px] whitespace-nowrap'>
                          <Amount
                            atoms={grant.remaining_atoms}
                            currency={grant.currency}
                            registry={registry}
                            className='font-semibold text-[var(--text-primary)]'
                          />{' '}
                          <span className='text-[var(--text-muted)]'>/</span>{' '}
                          <Amount
                            atoms={grant.initial_atoms}
                            currency={grant.currency}
                            registry={registry}
                            className='text-[var(--text-secondary)]'
                          />
                        </TableCell>
                        <TableCell className='font-mono-tabular text-[12px] whitespace-nowrap text-[var(--text-muted)]'>
                          {grant.expired_at
                            ? `已失效 (${formatDateTime(grant.expired_at)})`
                            : grant.expires_at
                              ? formatDateTime(grant.expires_at)
                              : '永不过期'}
                        </TableCell>
                        <TableCell className='w-px text-right whitespace-nowrap'>
                          {revocable ? (
                            <Button
                              type='button'
                              size='sm'
                              variant='ghost'
                              onClick={() => {
                                setRevokeTarget(grant)
                                setReason('')
                                setError(null)
                                setIdempotencyKey(
                                  createIdempotencyKey('grant_revoke')
                                )
                              }}
                              className='hover-danger-bg text-[var(--status-danger)] hover:text-[var(--status-danger)]'
                            >
                              <Trash2 className='size-3.5' aria-hidden='true' />
                              <span>撤销余量</span>
                            </Button>
                          ) : (
                            <span className='text-[12px] text-[var(--text-muted)]'>
                              已耗尽/过期
                            </span>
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

      <Dialog
        open={Boolean(revokeTarget)}
        onOpenChange={(next) => !next && setRevokeTarget(null)}
      >
        <DialogContent className='sm:max-w-[480px]'>
          <DialogHeader>
            <DialogTitle>撤销误发赠金余量</DialogTitle>
            <DialogDescription>
              将此赠金批次剩余额度原子清零，写入 GRANT_EXPIRE 流水并同步刷新
              Redis 配额，保持 I1–I6 零偏差。
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              setError(null)
              revokeMutation.mutate()
            }}
            className='space-y-4'
          >
            {error && (
              <Alert variant='destructive'>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className='grid gap-1.5'>
              <Label htmlFor='gr-reason'>撤销原因</Label>
              <Input
                id='gr-reason'
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder='例如：运营误发额度回退'
                required
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='gr-idem'>幂等键</Label>
              <Input
                id='gr-idem'
                value={idempotencyKey}
                onChange={(event) => setIdempotencyKey(event.target.value)}
                className='font-mono-tabular text-[12px]'
                required
              />
            </div>
            <DialogFooter>
              <Button
                type='button'
                variant='outline'
                onClick={() => setRevokeTarget(null)}
              >
                取消
              </Button>
              <Button
                type='submit'
                variant='destructive'
                disabled={revokeMutation.isPending}
              >
                {revokeMutation.isPending ? '撤销中…' : '确认撤销'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
