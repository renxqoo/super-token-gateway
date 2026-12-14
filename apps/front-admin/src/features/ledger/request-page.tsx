import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, getRouteApi } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { financeApi } from '@/api'
import { type Hold, type SupplierHold } from '@/api/finance'
import { formatDateTime } from '@/lib/datetime'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { JsonView } from '@/components/display/json-view'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid } from '@/components/resource-table'
import {
  BillingAccountName,
  ChannelName,
  UpstreamAccountName,
} from '@/features/shared/entity-name'
import { ChargeAdjustDialog, RefundDialog } from './charge-dialogs'
import { ChargeDetails } from './charges-page'
import { ledgerEntryColumns, ledgerEntryId } from './entry-columns'
import { RequestDiagnosticsSection } from './request-diagnostics'
import {
  canResolveAttempt,
  canResolveRequest,
  decisionSequence,
} from './resolution'
import {
  ConfirmSupplierOverrunDialog,
  OpenDeliveryReviewDialog,
  ResolveAttemptDialog,
  ResolveRequestDialog,
} from './resolve-dialogs'

const route = getRouteApi('/_authenticated/requests/$requestId')

function HoldSection({ hold }: { hold: Hold }) {
  const [resolving, setResolving] = useState(false)
  const [attempt, setAttempt] = useState<SupplierHold | null>(null)

  const columns: ColumnDef<SupplierHold>[] = [
    {
      accessorKey: 'attempt_id',
      header: '调用 ID',
      cell: ({ row }) => <CopyableText value={row.original.attempt_id} />,
    },
    {
      accessorKey: 'account_id',
      header: '上游账户',
      cell: ({ row }) => <UpstreamAccountName id={row.original.account_id} />,
    },
    {
      accessorKey: 'channel_id',
      header: '渠道',
      cell: ({ row }) => <ChannelName id={row.original.channel_id} />,
    },
    {
      accessorKey: 'held_atoms',
      header: '预扣金额',
      cell: ({ row: { original } }) => (
        <Amount atoms={original.held_atoms} currency={original.currency} />
      ),
    },
    {
      accessorKey: 'state',
      header: '状态',
      cell: ({ row }) => (
        <div className='space-y-1'>
          <StatusBadge domain='hold' value={row.original.state} />
          {row.original.overrun && (
            <div>
              <Badge
                variant={
                  row.original.overrun.state === 'PENDING'
                    ? 'destructive'
                    : 'outline'
                }
              >
                {row.original.overrun.state === 'PENDING'
                  ? '超预扣待复核'
                  : '超预扣已复核'}
              </Badge>
            </div>
          )}
        </div>
      ),
    },
    {
      id: 'overrun',
      header: '超预扣',
      cell: ({ row: { original } }) =>
        original.overrun ? (
          <div>
            <div>
              入账{' '}
              <Amount
                atoms={original.overrun.supplier_cost_atoms}
                currency={original.currency}
              />
            </div>
            <div>
              超出{' '}
              <Amount
                atoms={original.overrun.excess_atoms}
                currency={original.currency}
              />
            </div>
            {original.overrun.confirmed_cost_atoms !== undefined && (
              <div>
                复核{' '}
                <Amount
                  atoms={original.overrun.confirmed_cost_atoms}
                  currency={original.currency}
                />
              </div>
            )}
          </div>
        ) : (
          '—'
        ),
    },
    {
      accessorKey: 'provider_request_id',
      header: '上游请求 ID',
      cell: ({ row }) => (
        <CopyableText value={row.original.provider_request_id} />
      ),
    },
    {
      id: 'actions',
      cell: ({ row }) => (
        <Button
          size='sm'
          variant='outline'
          disabled={
            row.original.overrun?.state !== 'PENDING' &&
            !canResolveAttempt(hold, row.original)
          }
          onClick={() => setAttempt(row.original)}
        >
          {row.original.overrun?.state === 'PENDING' ? '复核超额' : '处理'}
        </Button>
      ),
    },
  ]

  return (
    <SectionCard
      title='资金预扣'
      description='待对账的请求可以处理客户预扣。客户预扣已进入待对账或终态且供应商租约已释放时，可以处理需要对账的上游费用。'
      actions={
        <Button
          disabled={!canResolveRequest(hold)}
          onClick={() => setResolving(true)}
        >
          处理请求
        </Button>
      }
    >
      <DetailList
        items={[
          {
            label: '状态',
            value: <StatusBadge domain='hold' value={hold.state} />,
          },
          {
            label: '计费账户',
            value: <BillingAccountName id={hold.billing_account_id} />,
          },
          ...(hold.deliveryWrite
            ? [
                {
                  label: '网关写出',
                  value: {
                    pending: '等待确认',
                    completed: '已完成',
                    failed: '失败',
                    unconfirmed: '确认超时',
                  }[hold.deliveryWrite.write_result],
                },
              ]
            : []),
          ...(hold.deliveryConfirmationDueAt
            ? [
                {
                  label: '写出确认截止',
                  value: formatDateTime(hold.deliveryConfirmationDueAt),
                },
              ]
            : []),
          ...(hold.customerDeadlineAt
            ? [
                {
                  label: '客户核费截止',
                  value: formatDateTime(hold.customerDeadlineAt),
                },
              ]
            : []),
          ...(hold.customerOverrunAtoms
            ? [
                {
                  label: '预付封顶差额',
                  value: (
                    <Amount
                      atoms={hold.customerOverrunAtoms}
                      currency={hold.currency}
                    />
                  ),
                },
              ]
            : []),
          ...(hold.deliveryReview
            ? [
                {
                  label: '业务交付',
                  value:
                    hold.deliveryReview.reason === 'NO_OUTPUT'
                      ? '未观察到业务输出'
                      : '无法确认交付',
                },
                {
                  label: '复核结果',
                  value: hold.deliveryReview.decision
                    ? {
                        CONFIRM_CHARGE: '保留原扣款',
                        REFUND_REMAINDER: '已退还剩余可退金额',
                        SETTLE: '按用量结算',
                        RELEASE: '已释放客户预扣',
                      }[hold.deliveryReview.decision]
                    : hold.state === 'RELEASED'
                      ? '已释放客户预扣'
                      : '交付待复核',
                },
                ...(hold.deliveryReview.report
                  ? [
                      {
                        label: '客户侧证据',
                        value: hold.deliveryReview.report.reason,
                      },
                    ]
                  : []),
                ...(hold.deliveryReview.explanation
                  ? [
                      {
                        label: '复核原因',
                        value: hold.deliveryReview.explanation,
                      },
                    ]
                  : []),
              ]
            : []),
          { label: '模型', value: hold.model },
          { label: '操作类型', value: hold.operation },
          {
            label: '预扣金额',
            value: <Amount atoms={hold.heldAtoms} currency={hold.currency} />,
          },
          {
            label: '其中信用额度',
            value: <Amount atoms={hold.creditAtoms} currency={hold.currency} />,
          },
          { label: '创建时间', value: formatDateTime(hold.createdAt) },
          { label: '过期时间', value: formatDateTime(hold.expiresAt) },
          { label: '关闭时间', value: formatDateTime(hold.closedAt) },
          {
            label: '对账开始时间',
            value: formatDateTime(hold.reconciliationStartedAt),
          },
        ]}
      />
      <DataGrid
        rows={hold.supplierHolds ?? []}
        columns={columns}
        getRowId={(item) => item.attempt_id}
        emptyText='没有上游预扣'
      />
      {resolving && (
        <ResolveRequestDialog hold={hold} onClose={() => setResolving(false)} />
      )}
      {attempt &&
        (attempt.overrun?.state === 'PENDING' ? (
          <ConfirmSupplierOverrunDialog
            requestId={hold.requestId}
            sequence={decisionSequence(hold)}
            attempt={attempt}
            overrun={attempt.overrun}
            onClose={() => setAttempt(null)}
          />
        ) : (
          <ResolveAttemptDialog
            requestId={hold.requestId}
            sequence={decisionSequence(hold)}
            attempt={attempt}
            onClose={() => setAttempt(null)}
          />
        ))}
    </SectionCard>
  )
}

const backTargets = {
  reconciliation: {
    to: '/finance/reconciliation' as const,
    label: '返回财务对账工作台',
  },
  flows: { to: '/finance/flows' as const, label: '返回费用与资金流水' },
  ledger: { to: '/finance/ledger' as const, label: '返回资金预扣与账本' },
  ops: { to: '/ops/requests' as const, label: '返回请求日志' },
}

export function RequestPage() {
  const { requestId } = route.useParams()
  const { from } = route.useSearch()
  const backTarget = backTargets[from ?? 'ops']
  const [chargeAction, setChargeAction] = useState<
    'refund' | 'adjust' | 'report' | null
  >(null)
  const query = useQuery({
    queryKey: ['request', requestId],
    queryFn: () => financeApi.getRequest(requestId),
  })
  return (
    <PageLayout
      title='请求账务详情'
      description={`请求 ID：${requestId}`}
      actions={
        <Button variant='outline' asChild>
          <Link to={backTarget.to}>{backTarget.label}</Link>
        </Button>
      }
    >
      <QueryContent query={query}>
        {({ hold, charge, entries, diagnostics, metering_decisions }) => (
          <>
            <RequestDiagnosticsSection diagnostics={diagnostics} hold={hold} />
            {metering_decisions?.length ? (
              <SectionCard title='计量与交付记录'>
                {metering_decisions.map((entry) => (
                  <details className='py-2' key={entry.sequence}>
                    <summary className='cursor-pointer text-sm'>
                      第 {entry.sequence} 次 ·{' '}
                      {formatDateTime(entry.recorded_at)} ·{' '}
                      {String(entry.decision.state ?? '')}
                    </summary>
                    <JsonView value={entry.decision} />
                  </details>
                ))}
              </SectionCard>
            ) : null}
            {hold ? (
              <HoldSection key={requestId} hold={hold} />
            ) : (
              <SectionCard title='资金预扣'>
                <p className='text-sm text-muted-foreground'>没有预扣记录。</p>
              </SectionCard>
            )}
            <SectionCard
              title='费用'
              actions={
                charge ? (
                  <div className='flex flex-wrap gap-2'>
                    {hold?.state === 'SETTLED' &&
                      !hold.deliveryReview &&
                      !hold.deliveryConfirmationDueAt &&
                      hold.operation !== 'videos' &&
                      charge.outcome !== 'MODERATION_BLOCKED' && (
                        <Button
                          size='sm'
                          variant='outline'
                          onClick={() => setChargeAction('report')}
                        >
                          发起交付复核
                        </Button>
                      )}
                    <Button
                      size='sm'
                      variant='outline'
                      onClick={() => setChargeAction('adjust')}
                    >
                      调账
                    </Button>
                    <Button
                      size='sm'
                      variant='destructive'
                      onClick={() => setChargeAction('refund')}
                    >
                      退款
                    </Button>
                  </div>
                ) : undefined
              }
            >
              {charge ? (
                <ChargeDetails charge={charge} />
              ) : (
                <p className='text-sm text-muted-foreground'>没有费用记录。</p>
              )}
            </SectionCard>
            <SectionCard title='账本分录'>
              <DataGrid
                rows={entries}
                columns={ledgerEntryColumns}
                getRowId={ledgerEntryId}
                emptyText='没有账本分录'
              />
            </SectionCard>
            {hold && chargeAction === 'report' && (
              <OpenDeliveryReviewDialog
                hold={hold}
                onClose={() => setChargeAction(null)}
              />
            )}
            {charge && chargeAction === 'refund' && (
              <RefundDialog
                charge={charge}
                onClose={() => setChargeAction(null)}
              />
            )}
            {charge && chargeAction === 'adjust' && (
              <ChargeAdjustDialog
                charge={charge}
                onClose={() => setChargeAction(null)}
              />
            )}
          </>
        )}
      </QueryContent>
    </PageLayout>
  )
}
