import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { DetailSheet } from '@gateway/console-ui/display/detail-sheet'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { Button } from '@gateway/console-ui/ui/button'
import { Check, X } from 'lucide-react'
import { type AdminEnterpriseApplication } from '@/api/enterprise-applications'
import { StatusBadge } from '@/components/display/status-badge'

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
