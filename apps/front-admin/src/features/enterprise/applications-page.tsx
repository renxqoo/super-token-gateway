import { useState } from 'react'
import { type ColumnDef } from '@tanstack/react-table'
import { enterpriseApi } from '@/api'
import { type EnterpriseApplication } from '@/api/enterprise'
import { formatDateTime } from '@/lib/datetime'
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
        { label: '计费币种', value: value.billing_currency },
        {
          label: '来源',
          value: value.origin === 'CLIENT' ? '客户申请' : '平台开通',
        },
        { label: '用途', value: value.purpose },
        { label: '审批意见', value: value.decision_reason },
        {
          label: '申请人 ID',
          value: <CopyableText value={value.applicant_id} />,
        },
        {
          label: '组织 ID',
          value: <CopyableText value={value.organization_id} />,
        },
        {
          label: '计费账户 ID',
          value: <CopyableText value={value.billing_account_id} />,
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
    { accessorKey: 'billing_currency', header: '币种' },
    {
      accessorKey: 'origin',
      header: '来源',
      cell: ({ row }) =>
        row.original.origin === 'CLIENT' ? '客户申请' : '平台开通',
    },
    {
      accessorKey: 'organization_id',
      header: '组织 ID',
      cell: ({ row }) => <CopyableText value={row.original.organization_id} />,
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
          refresh={['enterprise-applications', 'billing-accounts']}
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
