import { useState } from 'react'
import { type ColumnDef } from '@tanstack/react-table'
import { monitoringApi } from '@/api'
import { type AuditLog } from '@/api/monitoring'
import { formatDateTime } from '@/lib/datetime'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { JsonView } from '@/components/display/json-view'
import { PageLayout } from '@/components/page/page-layout'
import {
  ResourceTable,
  RowActions,
  type FilterField,
} from '@/components/resource-table'

const targetTypeLabels: Record<string, string> = {
  user: '用户',
  organization: '组织',
  billing_account: '计费账户',
  wallet_transfer: '划转单',
  api_key: 'API Key',
  upstream_account: '上游账户',
  channel: '渠道',
  model: '模型',
  route: '模型路由',
  pricing_template: '价格模板',
  pricing_modifier: '调价规则',
  pricing_override: '客户专属价',
  fx_rate: '汇率/锚定价',
  currency: '币种',
  plugin: '插件',
  plugin_release: '插件发布',
  charge: '费用明细',
  request: '请求',
  supplier_attempt: '上游尝试',
  reconciliation_budget: '对账预算',
  reconciliation_policy: '对账策略',
  reconciliation_receipt: '对账凭证',
  point_order: '积分订单',
  point_package: '积分商品',
  point_refund: '积分退款',
}

const actionLabels: Record<string, string> = {
  'admin.user.update': '更新用户状态/角色',
  'admin.org.update': '变更组织状态',
  'admin.billing_account.update': '修改计费账户配置',
  'admin.api_key.update': '更新 API Key 限额/状态',
  'admin.api_key.revoke': '吊销 API Key',
  'admin.upstream_account.create': '新建上游账户',
  'admin.upstream_account.update': '更新上游账户',
  'admin.upstream_account.recharge': '上游账户充值',
  'admin.upstream_account.adjustment': '上游账户调账',
  'admin.channel.create': '新建渠道',
  'admin.channel.update': '更新渠道配置',
  'admin.channel.runtime_override': '设置渠道人工排空/降权',
  'admin.channel.circuit_reset': '重置渠道熔断器',
  'admin.model.upsert': '保存模型配置',
  'admin.pricing_template.create': '新建价格模板',
  'admin.pricing_template.update': '更新价格模板',
  'admin.pricing_modifier.upsert': '保存调价规则',
  'admin.fx_rate.upsert': '新增/更新法币汇率',
  'admin.fx_rate.cancel': '撤销法币汇率',
  'admin.finance.transfer': '资金划转',
  'admin.finance.topup': '客户账户充值',
  'admin.finance.grant': '发放赠金/赠送积分',
  'admin.finance.wallet_adjustment': '钱包人工调账',
  'admin.finance.wallet_freeze': '冻结客户钱包',
  'admin.finance.wallet_unfreeze': '解冻客户钱包',
  'admin.finance.refund': '单笔费用退款',
  'admin.finance.adjustment': '单笔费用调账',
  'admin.finance.resolve_request': '人工处理未决请求',
  'admin.finance.resolve_supplier_attempt': '人工处理上游尝试',
  'admin.finance.put_reconciliation_budget': '保存对账预算',
  'admin.finance.put_reconciliation_policy': '保存对账策略',
  'admin.finance.reconciliation_receipt.submit': '登记对账凭证',
  'admin.finance.reconciliation_receipt.review': '复核对账凭证',
  'admin.plugin.install_builtin': '安装内置插件',
  'admin.plugin.upsert': '登记/更新插件',
  'admin.plugin.revoke': '吊销插件',
  'admin.plugin_release.publish': '发布插件变更',
  'admin.plugin_release.rollback': '回滚插件发布',
  'points.payment.confirm': '确认积分订单付款',
  'points.settlement.record': '登记积分通道结算',
  'points.refund.begin': '发起积分订单退款',
  'points.refund.resolve': '确认/取消积分退款',
  'points.package.save': '保存积分商品',
  'points.anchor.create': '创建积分兑换锚定价',
  'points.anchor.cancel': '撤销积分兑换锚定价',
}

const filters: FilterField[] = [
  { key: 'actor', label: '操作人（邮箱/ID）' },
  { key: 'action', label: '操作关键词' },
  {
    key: 'target_type',
    label: '对象类型',
    options: Object.entries(targetTypeLabels).map(([value, label]) => ({
      value,
      label,
    })),
  },
  { key: 'target_id', label: '对象 ID' },
  { key: 'from', label: '开始时间', type: 'datetime' },
  { key: 'to', label: '结束时间', type: 'datetime' },
]

export function AuditLogsPage() {
  const [detail, setDetail] = useState<AuditLog | null>(null)
  const columns: ColumnDef<AuditLog>[] = [
    {
      accessorKey: 'createdAt',
      header: '时间',
      cell: ({ row }) => formatDateTime(row.original.createdAt),
    },
    {
      accessorKey: 'actorEmail',
      header: '操作人',
      cell: ({ row: { original } }) =>
        original.actorEmail ?? original.actorUserId ?? '系统',
    },
    {
      accessorKey: 'action',
      header: '操作',
      cell: ({ row }) => {
        const label = actionLabels[row.original.action]
        return (
          <div className='space-y-0.5'>
            {label && <div className='text-sm font-medium'>{label}</div>}
            <code className='text-xs text-muted-foreground'>
              {row.original.action}
            </code>
          </div>
        )
      },
    },
    {
      accessorKey: 'targetType',
      header: '对象类型',
      cell: ({ row }) =>
        targetTypeLabels[row.original.targetType] ?? row.original.targetType,
    },
    {
      accessorKey: 'targetId',
      header: '对象 ID',
      cell: ({ row }) => <CopyableText value={row.original.targetId} />,
    },
    {
      id: 'actions',
      cell: ({ row }) => (
        <RowActions
          actions={[
            { label: '查看详情', onSelect: () => setDetail(row.original) },
          ]}
        />
      ),
    },
  ]
  return (
    <PageLayout
      title='审计日志'
      description='按操作人、动作、对象与时间范围检索平台管理操作记录，支持查看完整变更元数据。'
    >
      <ResourceTable
        resource='audit-logs'
        fetchPage={monitoringApi.listAuditLogs}
        columns={columns}
        filters={filters}
        getRowId={(log) => log.id}
      />
      <DetailSheet
        open={!!detail}
        title='操作详情'
        description={
          detail ? (actionLabels[detail.action] ?? detail.action) : undefined
        }
        onClose={() => setDetail(null)}
      >
        {detail && (
          <>
            <DetailList
              items={[
                { label: '日志 ID', value: <CopyableText value={detail.id} /> },
                { label: '原始操作码', value: detail.action },
                {
                  label: '操作人 ID',
                  value: <CopyableText value={detail.actorUserId} />,
                },
                {
                  label: '组织 ID',
                  value: <CopyableText value={detail.orgId} />,
                },
                {
                  label: '对象 ID',
                  value: <CopyableText value={detail.targetId} />,
                },
              ]}
            />
            <JsonView value={detail.metadata} />
          </>
        )}
      </DetailSheet>
    </PageLayout>
  )
}
