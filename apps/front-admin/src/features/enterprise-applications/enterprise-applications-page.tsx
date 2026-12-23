import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { enterpriseApplicationsApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { Check, X } from 'lucide-react'
import { toast } from 'sonner'
import {
  type AdminEnterpriseApplication,
  type ApproveEnterpriseApplicationInput,
  type EnterpriseApplicationStatus,
} from '@/api/enterprise-applications'
import { type KeysetCursor } from '@/api/shared'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { decimalToAtoms, isValidCurrencyAmount } from '@/lib/money'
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
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'

function ApproveApplicationDialog({
  application,
  onClose,
}: {
  application: AdminEnterpriseApplication
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { settlementCurrencies, registry } = useCurrencies()
  const [currency, setCurrency] = useState<SettlementCurrency>(
    application.settlement_currency
  )
  const [customerGroupId, setCustomerGroupId] = useState('')
  const [maxConcurrency, setMaxConcurrency] = useState('50')
  const [rpmLimit, setRpmLimit] = useState('')
  const [tpmLimit, setTpmLimit] = useState('')
  const [initialGrant, setInitialGrant] = useState('')
  const [reviewNote, setReviewNote] = useState('')
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      const payload: ApproveEnterpriseApplicationInput = {
        settlement_currency: currency,
      }
      if (customerGroupId.trim()) {
        payload.customer_group_id = customerGroupId.trim()
      }
      if (maxConcurrency.trim()) {
        const conc = Number(maxConcurrency)
        if (!Number.isInteger(conc) || conc < 1 || conc > 100_000) {
          throw new Error('最大并发必须为 1–100000 整数')
        }
        payload.max_concurrency = conc
      }
      if (rpmLimit.trim()) {
        const rpm = Number(rpmLimit)
        if (!Number.isInteger(rpm) || rpm < 0) {
          throw new Error('RPM 上限必须为非负整数（0 表示豁免全局默认）')
        }
        payload.rpm_limit = rpm
      }
      if (tpmLimit.trim()) {
        const tpm = Number(tpmLimit)
        if (!Number.isInteger(tpm) || tpm < 0) {
          throw new Error('TPM 上限必须为非负整数（0 表示豁免全局默认）')
        }
        payload.tpm_limit = tpm
      }
      if (initialGrant.trim()) {
        if (!isValidCurrencyAmount(initialGrant, currency, { registry })) {
          throw new Error(`初始赠金金额格式无效（币种 ${currency}）`)
        }
        payload.initial_grant_atoms = decimalToAtoms(initialGrant, currency, {
          registry,
        })
      }
      if (reviewNote.trim()) {
        payload.review_note = reviewNote.trim()
      }
      return enterpriseApplicationsApi.approve(application.id, payload)
    },
    onSuccess: (res) => {
      toast.success(`已批准并开通组织客户「${res.data.organization.name}」`)
      void queryClient.invalidateQueries({
        queryKey: ['admin-enterprise-applications'],
      })
      void queryClient.invalidateQueries({ queryKey: ['admin-orgs'] })
      void queryClient.invalidateQueries({ queryKey: ['admin-action-items'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>批准开通组织客户</DialogTitle>
          <DialogDescription>
            {application.company_name} · 申请人{' '}
            {application.applicant_email ?? application.applicant_user_id}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='space-y-4'
        >
          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className='space-y-1 rounded-md border bg-muted/30 p-3 text-xs'>
            <div>
              开票抬头：{application.legal_name || '未填写'}
              {application.tax_id ? ` · 税号：${application.tax_id}` : ''}
            </div>
            <div>
              财务邮箱：{application.billing_email || '未填写'} · 联系人：
              {application.contact_name || '未填写'}
              {application.contact_phone
                ? `（${application.contact_phone}）`
                : ''}
            </div>
            {application.expected_monthly_spend_note && (
              <div>预估用量说明：{application.expected_monthly_spend_note}</div>
            )}
          </div>
          <div className='grid gap-3 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='approve-cur'>结算币种</Label>
              <Select value={currency} onValueChange={setCurrency}>
                <SelectTrigger id='approve-cur'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {settlementCurrencies.map((c) => (
                    <SelectItem key={c.code} value={c.code}>
                      {c.code} · {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='approve-group'>专属客户组（可选）</Label>
              <Input
                id='approve-group'
                value={customerGroupId}
                onChange={(e) => setCustomerGroupId(e.target.value)}
                placeholder='例如 vip-enterprise'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='approve-conc'>最大并发</Label>
              <Input
                id='approve-conc'
                type='number'
                value={maxConcurrency}
                onChange={(e) => setMaxConcurrency(e.target.value)}
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='approve-grant'>
                初始赠金（{currency}，可选）
              </Label>
              <Input
                id='approve-grant'
                value={initialGrant}
                onChange={(e) => setInitialGrant(e.target.value)}
                placeholder='留空不发放'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='approve-rpm'>组织 RPM 上限（可选）</Label>
              <Input
                id='approve-rpm'
                type='number'
                value={rpmLimit}
                onChange={(e) => setRpmLimit(e.target.value)}
                placeholder='留空跟随全局默认，0=豁免'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='approve-tpm'>组织 TPM 上限（可选）</Label>
              <Input
                id='approve-tpm'
                type='number'
                value={tpmLimit}
                onChange={(e) => setTpmLimit(e.target.value)}
                placeholder='留空跟随全局默认，0=豁免'
              />
            </div>
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='approve-note'>审核备注（可选）</Label>
            <Input
              id='approve-note'
              value={reviewNote}
              onChange={(e) => setReviewNote(e.target.value)}
              placeholder='例如：资质已核验，绑定组织阶梯价'
            />
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '开通中…' : '批准并开通组织'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function RejectApplicationDialog({
  application,
  onClose,
}: {
  application: AdminEnterpriseApplication
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      if (!reason.trim()) throw new Error('请填写驳回原因')
      return enterpriseApplicationsApi.reject(application.id, {
        review_note: reason.trim(),
      })
    },
    onSuccess: () => {
      toast.success('已驳回组织开通申请')
      void queryClient.invalidateQueries({
        queryKey: ['admin-enterprise-applications'],
      })
      void queryClient.invalidateQueries({ queryKey: ['admin-action-items'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>驳回组织开通申请</DialogTitle>
          <DialogDescription>{application.company_name}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='space-y-4'
        >
          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className='grid gap-1.5'>
            <Label htmlFor='reject-reason'>驳回原因（将展示给申请人）</Label>
            <Textarea
              id='reject-reason'
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder='请说明驳回原因，例如：请补充准确的开票抬头与税号'
            />
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button
              type='submit'
              variant='destructive'
              disabled={mutation.isPending}
            >
              {mutation.isPending ? '提交中…' : '确认驳回'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function EnterpriseApplicationsPage() {
  const [statusFilter, setStatusFilter] = useState<
    'ALL' | EnterpriseApplicationStatus
  >('PENDING')
  const [search, setSearch] = useState('')
  const [cursorStack, setCursorStack] = useState<(KeysetCursor | null)[]>([
    null,
  ])
  const [approving, setApproving] = useState<AdminEnterpriseApplication | null>(
    null
  )
  const [rejecting, setRejecting] = useState<AdminEnterpriseApplication | null>(
    null
  )

  const currentCursor = cursorStack[cursorStack.length - 1] ?? null
  const trimmedSearch = search.trim()

  const query = useQuery({
    queryKey: [
      'admin-enterprise-applications',
      statusFilter,
      trimmedSearch,
      currentCursor,
    ],
    queryFn: () =>
      enterpriseApplicationsApi.list({
        limit: 50,
        ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}),
        ...(trimmedSearch ? { q: trimmedSearch } : {}),
        ...(currentCursor
          ? {
              before_created_at: currentCursor.before_created_at,
              before_id: currentCursor.before_id,
            }
          : {}),
      }),
  })

  return (
    <PageLayout
      title='组织开通申请审批'
      description='审核个人开发者提交的组织客户开通申请。批准后将保留其原个人账户，并原子创建独立组织客户、开票资料与可选初始赠金。'
      actions={
        query.data && query.data.pending_count > 0 ? (
          <Badge variant='destructive'>
            待审核 {query.data.pending_count} 条
          </Badge>
        ) : null
      }
    >
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <Tabs
          value={statusFilter}
          onValueChange={(value) => {
            setStatusFilter(value as 'ALL' | EnterpriseApplicationStatus)
            setCursorStack([null])
          }}
        >
          <TabsList className='h-auto flex-wrap'>
            <TabsTrigger value='PENDING'>待审核</TabsTrigger>
            <TabsTrigger value='APPROVED'>已通过</TabsTrigger>
            <TabsTrigger value='REJECTED'>已驳回</TabsTrigger>
            <TabsTrigger value='CANCELLED'>已撤回</TabsTrigger>
            <TabsTrigger value='ALL'>全部</TabsTrigger>
          </TabsList>
        </Tabs>

        <Input
          value={search}
          onChange={(e) => {
            setSearch(e.target.value)
            setCursorStack([null])
          }}
          placeholder='按组织名、抬头或申请人邮箱搜索…'
          className='max-w-xs'
        />
      </div>

      <QueryContent query={query}>
        {({ items, next_cursor, total }) => (
          <div className='space-y-3'>
            {items.length === 0 ? (
              <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
                暂无符合条件的组织开通申请。
              </div>
            ) : (
              <div className='overflow-x-auto rounded-md border'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>组织信息</TableHead>
                      <TableHead>申请人</TableHead>
                      <TableHead>币种</TableHead>
                      <TableHead>状态与备注</TableHead>
                      <TableHead>提交时间</TableHead>
                      <TableHead className='text-right'>审批操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell>
                          <div className='font-medium'>{item.company_name}</div>
                          <div className='text-xs text-muted-foreground'>
                            {item.legal_name || '未填抬头'}
                            {item.tax_id ? ` · ${item.tax_id}` : ''}
                          </div>
                          {item.expected_monthly_spend_note && (
                            <div className='mt-0.5 text-[11px] text-muted-foreground'>
                              {item.expected_monthly_spend_note}
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          <div className='text-sm'>
                            {item.applicant_name || '—'}
                          </div>
                          <div className='text-xs text-muted-foreground'>
                            {item.applicant_email ?? item.applicant_user_id}
                          </div>
                        </TableCell>
                        <TableCell>
                          <StatusBadge
                            domain='currency'
                            value={item.settlement_currency}
                          />
                        </TableCell>
                        <TableCell className='space-y-1'>
                          <StatusBadge
                            domain='enterpriseApplicationStatus'
                            value={item.status}
                          />
                          {item.review_note && (
                            <div className='text-xs text-muted-foreground'>
                              {item.review_note}
                            </div>
                          )}
                          {item.created_organization_id && (
                            <div className='text-[11px] text-muted-foreground'>
                              组织 ID：
                              <CopyableText
                                value={item.created_organization_id}
                              />
                            </div>
                          )}
                        </TableCell>
                        <TableCell className='text-xs text-muted-foreground'>
                          {formatDateTime(item.created_at)}
                        </TableCell>
                        <TableCell className='text-right'>
                          {item.status === 'PENDING' ? (
                            <div className='inline-flex items-center gap-1'>
                              <Button
                                type='button'
                                size='sm'
                                onClick={() => setApproving(item)}
                              >
                                <Check className='size-3.5' /> 批准
                              </Button>
                              <Button
                                type='button'
                                size='sm'
                                variant='outline'
                                onClick={() => setRejecting(item)}
                              >
                                <X className='size-3.5' /> 驳回
                              </Button>
                            </div>
                          ) : (
                            <span className='text-xs text-muted-foreground'>
                              {item.reviewed_at
                                ? formatDateTime(item.reviewed_at)
                                : '—'}
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}

            <div className='flex items-center justify-between'>
              <Button
                type='button'
                size='sm'
                variant='outline'
                disabled={cursorStack.length <= 1}
                onClick={() =>
                  setCursorStack((prev) =>
                    prev.length > 1 ? prev.slice(0, -1) : prev
                  )
                }
              >
                上一页
              </Button>
              <span className='text-xs text-muted-foreground tabular-nums'>
                共 {total} 条
              </span>
              <Button
                type='button'
                size='sm'
                variant='outline'
                disabled={!next_cursor}
                onClick={() => {
                  if (next_cursor) {
                    setCursorStack((prev) => [...prev, next_cursor])
                  }
                }}
              >
                下一页
              </Button>
            </div>
          </div>
        )}
      </QueryContent>

      {approving && (
        <ApproveApplicationDialog
          key={approving.id}
          application={approving}
          onClose={() => setApproving(null)}
        />
      )}

      {rejecting && (
        <RejectApplicationDialog
          key={rejecting.id}
          application={rejecting}
          onClose={() => setRejecting(null)}
        />
      )}
    </PageLayout>
  )
}
