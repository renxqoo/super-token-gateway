import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { enterpriseApi } from '@/api'
import { type EnterpriseApplication } from '@/api/enterprise'
import { formatDateTime } from '@/lib/datetime'
import { billingUnitLabel } from '@/lib/money'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { StatusBadge } from '@/components/display/status-badge'
import { ReasonDialog } from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import {
  ResourceTable,
  RowActions,
  type FilterField,
} from '@/components/resource-table'
import { useIntentId } from '@/features/shared/use-intent-id'

type Decision = {
  application: EnterpriseApplication
  decision: 'APPROVE' | 'REJECT'
}

const filters: FilterField[] = [
  {
    key: 'status',
    label: '审批状态',
    options: [
      { value: 'PENDING', label: '待审批' },
      { value: 'APPROVED', label: '已批准' },
      { value: 'REJECTED', label: '已拒绝' },
      { value: 'WITHDRAWN', label: '已撤回' },
    ],
  },
]

function ApplicationDetails({ value }: { value: EnterpriseApplication }) {
  return (
    <DetailList
      items={[
        { label: '企业名称', value: value.name },
        {
          label: '状态',
          value: <StatusBadge domain='application' value={value.status} />,
        },
        {
          label: '计费单位',
          value: billingUnitLabel(value.billing_currency),
        },
        {
          label: '来源',
          value: value.origin === 'CLIENT' ? '客户申请' : '平台开通',
        },
        { label: '用途', value: value.purpose },
        { label: '审批意见', value: value.decision_reason },
        {
          label: '申请人',
          value:
            value.applicant_display_name || value.applicant_email ? (
              <div className='space-y-0.5'>
                <div>{value.applicant_display_name ?? '—'}</div>
                {value.applicant_email && (
                  <div className='text-xs text-muted-foreground'>
                    {value.applicant_email}
                  </div>
                )}
              </div>
            ) : (
              <CopyableText value={value.applicant_id} />
            ),
        },
        {
          label: '申请人 ID',
          value: <CopyableText value={value.applicant_id} />,
        },
        {
          label: '组织',
          value: value.organization_id ? (
            <Link
              to='/organizations/$orgId'
              params={{ orgId: value.organization_id }}
              className='font-mono text-xs text-primary underline underline-offset-4'
            >
              {value.organization_id}
            </Link>
          ) : (
            '—'
          ),
        },
        {
          label: '计费账户',
          value: value.billing_account_id ? (
            <Link
              to='/billing-accounts/$accountId'
              params={{ accountId: value.billing_account_id }}
              className='font-mono text-xs text-primary underline underline-offset-4'
            >
              {value.billing_account_id}
            </Link>
          ) : (
            '—'
          ),
        },
        { label: '审批时间', value: formatDateTime(value.decided_at) },
      ]}
    />
  )
}

export function ApplicationsPage() {
  const ids = useIntentId()
  const [detail, setDetail] = useState<EnterpriseApplication | null>(null)
  const [decision, setDecision] = useState<Decision | null>(null)
  const approving = decision?.decision === 'APPROVE'

  const columns: ColumnDef<EnterpriseApplication>[] = [
    { accessorKey: 'name', header: '企业名称' },
    {
      accessorKey: 'status',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='application' value={row.original.status} />
      ),
    },
    {
      accessorKey: 'billing_currency',
      header: '计费单位',
      cell: ({ row }) => billingUnitLabel(row.original.billing_currency),
    },
    {
      id: 'applicant',
      header: '申请人',
      cell: ({ row }) =>
        row.original.applicant_display_name || row.original.applicant_email ? (
          <div className='min-w-0'>
            <div className='truncate font-medium'>
              {row.original.applicant_display_name ?? '—'}
            </div>
            {row.original.applicant_email && (
              <div className='truncate text-xs text-muted-foreground'>
                {row.original.applicant_email}
              </div>
            )}
          </div>
        ) : (
          <CopyableText value={row.original.applicant_id} />
        ),
    },
    {
      accessorKey: 'origin',
      header: '来源',
      cell: ({ row }) =>
        row.original.origin === 'CLIENT' ? '客户申请' : '平台开通',
    },
    {
      accessorKey: 'organization_id',
      header: '组织',
      cell: ({ row }) =>
        row.original.organization_id ? (
          <Link
            to='/organizations/$orgId'
            params={{ orgId: row.original.organization_id }}
            className='font-mono text-xs text-primary underline underline-offset-4'
          >
            {row.original.organization_id.slice(0, 8)}
          </Link>
        ) : (
          '—'
        ),
    },
    {
      accessorKey: 'created_at',
      header: '申请时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      id: 'actions',
      cell: ({ row }) => {
        const application = row.original
        const decidable =
          application.origin === 'CLIENT' && application.status === 'PENDING'
        return (
          <RowActions
            actions={[
              { label: '查看详情', onSelect: () => setDetail(application) },
              {
                label: '批准',
                disabled: !decidable,
                onSelect: () =>
                  setDecision({ application, decision: 'APPROVE' }),
              },
              {
                label: '拒绝',
                destructive: true,
                disabled: !decidable,
                onSelect: () =>
                  setDecision({ application, decision: 'REJECT' }),
              },
            ]}
          />
        )
      },
    },
  ]

  return (
    <PageLayout title='企业开通申请' description='审批客户提交的企业开通申请。'>
      <ResourceTable
        resource='enterprise-applications'
        fetchPage={enterpriseApi.listApplications}
        columns={columns}
        filters={filters}
        getRowId={(application) => application.id}
      />
      <DetailSheet
        open={!!detail}
        title='申请详情'
        onClose={() => setDetail(null)}
      >
        {detail && <ApplicationDetails value={detail} />}
      </DetailSheet>
      {decision && (
        <ReasonDialog
          title={approving ? '批准企业申请' : '拒绝企业申请'}
          description={`企业：${decision.application.name}`}
          submitText={approving ? '批准' : '拒绝'}
          destructive={!approving}
          successText={approving ? '申请已批准' : '申请已拒绝'}
          pendingText='申请已批准，企业正在开通'
          refresh={[
            'enterprise-applications',
            'billing-accounts',
            'overview-action-items',
            'admin-orgs',
          ]}
          onSubmit={(reason) => {
            const intent = { decision: decision.decision, reason }
            return enterpriseApi.decideApplication(decision.application.id, {
              operation_id: ids.idFor({
                id: decision.application.id,
                ...intent,
              }),
              ...intent,
            })
          }}
          onClose={() => setDecision(null)}
        />
      )}
    </PageLayout>
  )
}
