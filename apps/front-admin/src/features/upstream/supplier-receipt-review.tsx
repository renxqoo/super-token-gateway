import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  supplierReceiptReviewPageSize,
  type SupplierReceiptDecision,
  type SupplierReceiptReview,
} from '@gateway/contracts/supplier-receipt-review'
import { upstreamApi, type AccountingConnection } from '@/api/upstream'
import { formatDateTime } from '@/lib/datetime'
import { useApiMutation } from '@/hooks/use-api-mutation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { ErrorAlert } from '@/components/display/error-alert'
import { QueryContent } from '@/components/page/query-content'

const reviewReasons: Record<string, string> = {
  conflicting_delivery: '同一凭证包含不同回执',
  receipt_timeout: '超过待匹配期限',
  receipt_needs_review: '账本凭证需要人工复核',
  identity_conflict: '请求标识对应多个尝试或关联已变化',
  receipt_conflict: '凭证与现有账本证据冲突',
  settled_amount_mismatch: '回执金额与账本结算有差异',
  match_evidence_required: '缺少匹配依据',
}

const decisionLabels = {
  RETRY: '重试匹配',
  ASSOCIATE: '关联尝试',
  ARCHIVE: '归档',
  VERIFY_TERMINAL: '核对已结算尝试',
} as const

export function SupplierReceiptReviewPanel({
  connection,
}: {
  connection: AccountingConnection
}) {
  const [status, setStatus] = useState<SupplierReceiptReview['status'] | null>(
    null
  )
  const [offset, setOffset] = useState(0)
  const review = useQuery({
    queryKey: [
      'supplier-receipt-review',
      connection.account_id,
      connection.id,
      status,
      offset,
    ],
    queryFn: () =>
      upstreamApi.listSupplierReceiptReview(
        connection.account_id,
        connection.id,
        offset,
        status ?? 'REVIEW'
      ),
    enabled: status !== null,
  })

  function show(next: SupplierReceiptReview['status']) {
    setStatus(status === next ? null : next)
    setOffset(0)
  }

  return (
    <div className='space-y-2'>
      <div className='flex flex-wrap gap-3'>
        {!!connection.receipts_review && (
          <Button
            size='sm'
            variant='link'
            className='h-auto p-0'
            aria-expanded={status === 'REVIEW'}
            onClick={() => show('REVIEW')}
          >
            {status === 'REVIEW' ? '收起待复核回执' : '查看待复核回执'}
          </Button>
        )}
        {!!connection.receipts_archived && (
          <Button
            size='sm'
            variant='link'
            className='h-auto p-0'
            aria-expanded={status === 'ARCHIVED'}
            onClick={() => show('ARCHIVED')}
          >
            已归档 {connection.receipts_archived}
          </Button>
        )}
      </div>
      {status && (
        <QueryContent query={review}>
          {({ items, next_offset }) => (
            <>
              {items.map((receipt) => (
                <ReceiptReviewCard
                  key={receipt.evidence_ref}
                  connection={connection}
                  receipt={receipt}
                />
              ))}
              {!items.length && (
                <p className='text-muted-foreground'>暂无符合条件的回执。</p>
              )}
              <div className='flex gap-2'>
                {offset > 0 && (
                  <Button
                    size='sm'
                    variant='outline'
                    onClick={() =>
                      setOffset(
                        Math.max(offset - supplierReceiptReviewPageSize, 0)
                      )
                    }
                  >
                    上一页
                  </Button>
                )}
                {next_offset !== null && (
                  <Button
                    size='sm'
                    variant='outline'
                    onClick={() => setOffset(next_offset)}
                  >
                    下一页
                  </Button>
                )}
              </div>
            </>
          )}
        </QueryContent>
      )}
    </div>
  )
}

function ReceiptEvidence({
  evidence,
}: {
  evidence: Pick<
    SupplierReceiptReview,
    'provider_request_id' | 'supplier_cost_atoms' | 'currency' | 'received_at'
  >
}) {
  return (
    <DetailList
      items={[
        {
          label: '上游请求',
          value: <CopyableText value={evidence.provider_request_id} />,
        },
        {
          label: '申报费用',
          value:
            evidence.supplier_cost_atoms === null ? (
              '仅通知'
            ) : (
              <Amount
                atoms={evidence.supplier_cost_atoms}
                currency={evidence.currency}
              />
            ),
        },
        { label: '接收时间', value: formatDateTime(evidence.received_at) },
      ]}
    />
  )
}

function ReceiptReviewCard({
  connection,
  receipt,
}: {
  connection: AccountingConnection
  receipt: SupplierReceiptReview
}) {
  const [action, setAction] = useState<
    SupplierReceiptDecision['action'] | null
  >(null)
  const canRetry = ['receipt_timeout', 'identity_conflict'].includes(
    receipt.review_reason ?? ''
  )
  const canAssociate =
    receipt.supplier_cost_atoms !== null ||
    receipt.conflicting_receipt?.supplier_cost_atoms != null

  return (
    <article className='space-y-2 rounded-md border p-3'>
      <DetailList
        items={[
          {
            label: '回执凭证',
            value: <CopyableText value={receipt.evidence_ref} />,
          },
          {
            label: '复核状态',
            value:
              receipt.status === 'ARCHIVED'
                ? '已归档'
                : (reviewReasons[receipt.review_reason ?? ''] ?? '待人工复核'),
          },
        ]}
      />
      <div
        className={
          receipt.conflicting_receipt ? 'grid gap-2 sm:grid-cols-2' : undefined
        }
      >
        <div className='space-y-1'>
          {receipt.conflicting_receipt && (
            <p className='font-medium'>首次回执</p>
          )}
          <ReceiptEvidence evidence={receipt} />
        </div>
        {receipt.conflicting_receipt && (
          <div className='space-y-1'>
            <p className='font-medium'>最新冲突回执</p>
            <ReceiptEvidence evidence={receipt.conflicting_receipt} />
          </div>
        )}
      </div>
      {receipt.review_history?.length > 0 && (
        <details>
          <summary className='cursor-pointer'>处置记录</summary>
          <ul className='space-y-1 py-2'>
            {receipt.review_history.map((entry, index) => (
              <li key={index}>
                {decisionLabels[entry.action]} ·{' '}
                {(entry.action === 'VERIFY_TERMINAL' &&
                  reviewReasons[entry.reason]) ||
                  entry.reason}{' '}
                · {formatDateTime(entry.reviewed_at)}
                {entry.supplier_cost_atoms !== undefined && (
                  <p>
                    回执实结{' '}
                    <Amount
                      atoms={entry.supplier_cost_atoms}
                      currency={receipt.currency}
                    />
                  </p>
                )}
                {entry.evidence && (
                  <p>
                    采用{entry.evidence === 'original' ? '首次' : '冲突'}回执
                  </p>
                )}
                {entry.conflicting_receipt && (
                  <ReceiptEvidence evidence={entry.conflicting_receipt} />
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {receipt.status === 'REVIEW' && (
        <div className='flex flex-wrap gap-2'>
          {canRetry && (
            <Button
              size='sm'
              variant='outline'
              onClick={() => setAction('RETRY')}
            >
              重试匹配
            </Button>
          )}
          {canAssociate && (
            <Button
              size='sm'
              variant='outline'
              onClick={() => setAction('ASSOCIATE')}
            >
              关联尝试
            </Button>
          )}
          <Button
            size='sm'
            variant='outline'
            onClick={() => setAction('ARCHIVE')}
          >
            归档
          </Button>
        </div>
      )}
      {action && (
        <ReceiptDecisionForm
          key={action}
          connection={connection}
          receipt={receipt}
          action={action}
          onClose={() => setAction(null)}
        />
      )}
    </article>
  )
}

function ReceiptDecisionForm({
  connection,
  receipt,
  action,
  onClose,
}: {
  connection: AccountingConnection
  receipt: SupplierReceiptReview
  action: SupplierReceiptDecision['action']
  onClose: () => void
}) {
  const [reason, setReason] = useState('')
  const [requestId, setRequestId] = useState('')
  const [attemptId, setAttemptId] = useState('')
  const [evidence, setEvidence] = useState<'original' | 'conflict'>(
    receipt.supplier_cost_atoms === null ? 'conflict' : 'original'
  )
  const decide = useApiMutation({
    mutationFn: () => {
      const fields = {
        evidence_ref: receipt.evidence_ref,
        expected_revision: receipt.review_revision,
        reason: reason.trim(),
      }
      const body =
        action === 'ASSOCIATE'
          ? {
              ...fields,
              action,
              request_id: requestId.trim(),
              attempt_id: attemptId.trim(),
              evidence,
            }
          : { ...fields, action }
      return upstreamApi.decideSupplierReceipt(
        connection.account_id,
        connection.id,
        body
      )
    },
    successText: '回执处置已记录',
    inlineError: true,
    refresh: [
      'supplier-receipt-review',
      'upstream-account-accounting',
      'upstream-accounts',
      'reconciliation-cases',
    ],
    onDone: onClose,
  })

  return (
    <form
      className='space-y-2 border-t pt-2'
      onSubmit={(event) => {
        event.preventDefault()
        decide.mutate()
      }}
    >
      {action === 'ASSOCIATE' && (
        <div className='grid gap-2'>
          <Label>
            本地请求 ID
            <Input
              value={requestId}
              onChange={(e) => setRequestId(e.target.value)}
              required
            />
          </Label>
          <Label>
            本地尝试 ID
            <Input
              value={attemptId}
              onChange={(e) => setAttemptId(e.target.value)}
              required
            />
          </Label>
          {receipt.conflicting_receipt?.supplier_cost_atoms != null &&
            receipt.supplier_cost_atoms !== null && (
              <fieldset className='flex flex-wrap gap-3'>
                <legend>采用的证据</legend>
                <label className='flex gap-1'>
                  <input
                    type='radio'
                    checked={evidence === 'original'}
                    onChange={() => setEvidence('original')}
                  />
                  首次回执
                </label>
                <label className='flex gap-1'>
                  <input
                    type='radio'
                    checked={evidence === 'conflict'}
                    onChange={() => setEvidence('conflict')}
                  />
                  最新冲突回执
                </label>
              </fieldset>
            )}
        </div>
      )}
      <Label>
        处置理由
        <Textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          required
          maxLength={500}
        />
      </Label>
      {decide.isError && <ErrorAlert error={decide.error} write />}
      <div className='flex gap-2'>
        <Button
          type='submit'
          size='sm'
          disabled={decide.isPending || !reason.trim()}
        >
          确认{decisionLabels[action]}
        </Button>
        <Button
          type='button'
          size='sm'
          variant='ghost'
          disabled={decide.isPending}
          onClick={onClose}
        >
          取消
        </Button>
      </div>
    </form>
  )
}
