import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminWalletGrant } from '@/api/billing'
import { type AdminOrg } from '@/api/ops'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { createIdempotencyKey } from '@/lib/validation'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Amount } from '@/components/display/amount'
import { QueryContent } from '@/components/page/query-content'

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
    <div className='space-y-2'>
      <h4 className='text-sm font-medium'>赠金批次（wallet_grants）</h4>
      <QueryContent query={grantsQuery}>
        {({ items }) =>
          items.length === 0 ? (
            <p className='rounded-md border border-dashed p-3 text-xs text-muted-foreground'>
              该组织暂无赠金发放批次。
            </p>
          ) : (
            <div className='overflow-x-auto rounded-md border'>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>来源</TableHead>
                    <TableHead>剩余 / 初始</TableHead>
                    <TableHead>过期时间</TableHead>
                    <TableHead className='text-right'>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((grant) => {
                    const revocable =
                      BigInt(grant.remaining_atoms) > 0n &&
                      grant.expired_at === null
                    return (
                      <TableRow key={grant.id}>
                        <TableCell className='text-xs'>
                          <Badge
                            variant='outline'
                            className='font-mono text-[11px]'
                          >
                            {grant.source}
                          </Badge>
                        </TableCell>
                        <TableCell className='font-mono text-xs'>
                          <Amount
                            atoms={grant.remaining_atoms}
                            currency={grant.currency}
                            registry={registry}
                          />{' '}
                          /{' '}
                          <Amount
                            atoms={grant.initial_atoms}
                            currency={grant.currency}
                            registry={registry}
                          />
                        </TableCell>
                        <TableCell className='text-xs text-muted-foreground'>
                          {grant.expired_at
                            ? `已失效 (${formatDateTime(grant.expired_at)})`
                            : grant.expires_at
                              ? formatDateTime(grant.expires_at)
                              : '永不过期'}
                        </TableCell>
                        <TableCell className='text-right'>
                          {revocable ? (
                            <Button
                              type='button'
                              size='sm'
                              variant='destructive'
                              onClick={() => {
                                setRevokeTarget(grant)
                                setReason('')
                                setError(null)
                                setIdempotencyKey(
                                  createIdempotencyKey('grant_revoke')
                                )
                              }}
                            >
                              <Trash2 className='size-3.5' /> 撤销余量
                            </Button>
                          ) : (
                            <span className='text-xs text-muted-foreground'>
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
        <DialogContent className='sm:max-w-md'>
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
                className='font-mono text-xs'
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
