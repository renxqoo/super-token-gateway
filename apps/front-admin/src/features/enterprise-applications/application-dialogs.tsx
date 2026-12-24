import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { enterpriseApplicationsApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { Check, X } from 'lucide-react'
import { toast } from 'sonner'
import {
  type AdminEnterpriseApplication,
  type ApproveEnterpriseApplicationInput,
} from '@/api/enterprise-applications'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { decimalToAtoms, isValidCurrencyAmount } from '@/lib/money'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
import { Textarea } from '@/components/ui/textarea'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailSheet } from '@/components/display/detail-sheet'
import { StatusBadge } from '@/components/display/status-badge'

export function ApproveApplicationDialog({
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
      <DialogContent className='max-h-[90svh] overflow-y-auto sm:max-w-[560px]'>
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
          <div className='token-well space-y-1.5 p-3.5 text-[12px] text-[var(--text-secondary)]'>
            <div>
              <span className='text-[var(--text-muted)]'>开票抬头：</span>
              <span className='font-medium text-[var(--text-primary)]'>
                {application.legal_name || '未填写'}
              </span>
              {application.tax_id && (
                <span className='font-mono-tabular ms-2 text-[var(--text-muted)]'>
                  税号：{application.tax_id}
                </span>
              )}
            </div>
            <div>
              <span className='text-[var(--text-muted)]'>财务邮箱：</span>
              <span className='font-mono-tabular'>
                {application.billing_email || '未填写'}
              </span>
              <span className='mx-1.5 text-[var(--border-strong)]'>·</span>
              <span className='text-[var(--text-muted)]'>联系人：</span>
              <span>{application.contact_name || '未填写'}</span>
              {application.contact_phone && (
                <span className='font-mono-tabular'>
                  （{application.contact_phone}）
                </span>
              )}
            </div>
            {application.expected_monthly_spend_note && (
              <div>
                <span className='text-[var(--text-muted)]'>预估用量说明：</span>
                <span>{application.expected_monthly_spend_note}</span>
              </div>
            )}
          </div>

          <div className='grid gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='approve-cur'>结算币种</Label>
              <Select value={currency} onValueChange={setCurrency}>
                <SelectTrigger id='approve-cur' className='w-full'>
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
                placeholder='例如 vip-org'
                className='font-mono-tabular'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='approve-conc'>最大并发</Label>
              <Input
                id='approve-conc'
                type='number'
                value={maxConcurrency}
                onChange={(e) => setMaxConcurrency(e.target.value)}
                className='font-mono-tabular'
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
                className='font-mono-tabular'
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
                className='font-mono-tabular'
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
                className='font-mono-tabular'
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

export function RejectApplicationDialog({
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
      <DialogContent className='sm:max-w-[480px]'>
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

export function ApplicationDetailSheet({
  application,
  onClose,
  onApprove,
  onReject,
}: {
  application: AdminEnterpriseApplication | null
  onClose: () => void
  onApprove: (item: AdminEnterpriseApplication) => void
  onReject: (item: AdminEnterpriseApplication) => void
}) {
  return (
    <DetailSheet
      open={Boolean(application)}
      onClose={onClose}
      size='sm'
      title={application?.company_name ?? '组织申请详情'}
      description='核验组织申请资质、开票资料与审批记录'
      copyableId={application?.id}
      badge={
        application ? (
          <StatusBadge
            domain='enterpriseApplicationStatus'
            value={application.status}
            dot
          />
        ) : undefined
      }
      footer={
        application?.status === 'PENDING' ? (
          <div className='flex w-full items-center justify-end gap-2'>
            <Button
              type='button'
              variant='outline'
              onClick={() => {
                onClose()
                onReject(application)
              }}
              className='border-[var(--status-danger-border)] text-[var(--status-danger)] hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)]'
            >
              <X className='size-4' aria-hidden='true' />
              <span>驳回申请</span>
            </Button>
            <Button
              type='button'
              onClick={() => {
                onClose()
                onApprove(application)
              }}
            >
              <Check className='size-4' aria-hidden='true' />
              <span>批准开通</span>
            </Button>
          </div>
        ) : undefined
      }
    >
      {application && (
        <div className='space-y-5'>
          <div className='space-y-2.5'>
            <div className='text-[12.5px] font-semibold text-[var(--text-primary)]'>
              组织基本信息
            </div>
            <div className='token-card divide-y divide-[var(--border-subtle)] text-[13px]'>
              <div className='flex items-center justify-between gap-4 px-4 py-3'>
                <span className='shrink-0 text-[var(--text-muted)]'>
                  组织名称
                </span>
                <span className='text-right font-semibold text-[var(--text-primary)]'>
                  {application.company_name}
                </span>
              </div>
              <div className='flex items-center justify-between gap-4 px-4 py-3'>
                <span className='shrink-0 text-[var(--text-muted)]'>
                  期望 Slug
                </span>
                <span className='font-mono-tabular text-[12.5px] text-[var(--text-primary)]'>
                  {application.slug ?? '自动生成'}
                </span>
              </div>
              <div className='flex items-center justify-between gap-4 px-4 py-3'>
                <span className='shrink-0 text-[var(--text-muted)]'>
                  期望结算币种
                </span>
                <StatusBadge
                  domain='currency'
                  value={application.settlement_currency}
                />
              </div>
              <div className='flex items-center justify-between gap-4 px-4 py-3'>
                <span className='shrink-0 text-[var(--text-muted)]'>
                  提交时间
                </span>
                <span className='font-mono-tabular text-[12px] text-[var(--text-secondary)]'>
                  {formatDateTime(application.created_at)}
                </span>
              </div>
            </div>
          </div>

          <div className='space-y-2.5'>
            <div className='text-[12.5px] font-semibold text-[var(--text-primary)]'>
              开票与联系人资料
            </div>
            <div className='token-card divide-y divide-[var(--border-subtle)] text-[13px]'>
              <div className='flex items-center justify-between gap-4 px-4 py-3'>
                <span className='shrink-0 text-[var(--text-muted)]'>
                  开票抬头
                </span>
                <span className='text-right font-medium text-[var(--text-primary)]'>
                  {application.legal_name || '未填写'}
                </span>
              </div>
              <div className='flex items-center justify-between gap-4 px-4 py-3'>
                <span className='shrink-0 text-[var(--text-muted)]'>
                  税号 / Tax ID
                </span>
                <span className='font-mono-tabular text-[12.5px] text-[var(--text-primary)]'>
                  {application.tax_id || '未填写'}
                </span>
              </div>
              <div className='flex items-center justify-between gap-4 px-4 py-3'>
                <span className='shrink-0 text-[var(--text-muted)]'>
                  财务邮箱
                </span>
                <span className='font-mono-tabular text-[12px] text-[var(--text-primary)]'>
                  {application.billing_email || '未填写'}
                </span>
              </div>
              <div className='flex items-center justify-between gap-4 px-4 py-3'>
                <span className='shrink-0 text-[var(--text-muted)]'>
                  联系人
                </span>
                <span className='font-medium text-[var(--text-primary)]'>
                  {application.contact_name || '未填写'}
                </span>
              </div>
              <div className='flex items-center justify-between gap-4 px-4 py-3'>
                <span className='shrink-0 text-[var(--text-muted)]'>
                  联系电话
                </span>
                <span className='font-mono-tabular text-[12.5px] text-[var(--text-primary)]'>
                  {application.contact_phone || '未填写'}
                </span>
              </div>
              <div className='flex items-center justify-between gap-4 px-4 py-3'>
                <span className='shrink-0 text-[var(--text-muted)]'>
                  申请人邮箱
                </span>
                <span className='font-mono-tabular text-[12px] text-[var(--text-primary)]'>
                  {application.applicant_email ?? application.applicant_user_id}
                </span>
              </div>
            </div>
            {application.expected_monthly_spend_note && (
              <div className='token-well px-4 py-3 text-[12px] text-[var(--text-secondary)]'>
                <div className='mb-1 text-[11.5px] font-medium text-[var(--text-muted)]'>
                  预估用量与业务说明
                </div>
                {application.expected_monthly_spend_note}
              </div>
            )}
          </div>

          {(application.reviewed_at ||
            application.review_note ||
            application.created_organization_id) && (
            <div className='space-y-2.5'>
              <div className='text-[12.5px] font-semibold text-[var(--text-primary)]'>
                审批结果
              </div>
              <div className='token-card divide-y divide-[var(--border-subtle)] text-[13px]'>
                <div className='flex items-center justify-between gap-4 px-4 py-3'>
                  <span className='shrink-0 text-[var(--text-muted)]'>
                    审批时间
                  </span>
                  <span className='font-mono-tabular text-[12px] text-[var(--text-secondary)]'>
                    {application.reviewed_at
                      ? formatDateTime(application.reviewed_at)
                      : '—'}
                  </span>
                </div>
                <div className='flex items-center justify-between gap-4 px-4 py-3'>
                  <span className='shrink-0 text-[var(--text-muted)]'>
                    审批备注
                  </span>
                  <span className='text-right font-medium text-[var(--text-primary)]'>
                    {application.review_note || '—'}
                  </span>
                </div>
                {application.created_organization_id && (
                  <div className='flex items-center justify-between gap-4 px-4 py-3'>
                    <span className='shrink-0 text-[var(--text-muted)]'>
                      已创建组织 ID
                    </span>
                    <CopyableText
                      value={application.created_organization_id}
                      className='max-w-none'
                    />
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </DetailSheet>
  )
}
