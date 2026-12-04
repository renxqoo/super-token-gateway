import { useState } from 'react'
import { z } from 'zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { billingApi } from '@/api'
import { Plus } from 'lucide-react'
import { toast } from 'sonner'
import { type AlertDelivery, type AlertRule } from '@/api/billing'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { atomsToDecimal, decimalToAtoms } from '@/lib/money'
import { amount } from '@/lib/validation'
import { useWorkspace } from '@/hooks/use-workspace'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Amount } from '@/components/display/amount'
import { StatusBadge } from '@/components/display/status-badge'
import {
  ConfirmAction,
  FormDialog,
  SelectField,
  SwitchField,
  TextField,
} from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid, RowActions } from '@/components/resource-table'

const ruleSchema = z.object({
  kind: z.enum(['LOW_BALANCE', 'DAILY_SPEND']),
  threshold_decimal: amount('阈值金额', { allowZero: true }),
  webhook_url: z.string().trim().max(1000),
  clear_webhook: z.boolean(),
  enabled: z.boolean(),
})

function AlertRuleDialog({
  accountId,
  existing,
  onClose,
}: {
  accountId: string
  existing?: AlertRule
  onClose: () => void
}) {
  return (
    <FormDialog
      title={existing ? '编辑告警规则' : '新建告警规则'}
      description='支持余额不足（LOW_BALANCE）与每日消费超额（DAILY_SPEND）Webhook 通知。'
      schema={ruleSchema}
      defaultValues={{
        kind: existing?.kind ?? 'LOW_BALANCE',
        threshold_decimal: existing
          ? atomsToDecimal(existing.thresholdAtoms)
          : '10',
        webhook_url: '',
        clear_webhook: false,
        enabled: existing?.enabled ?? true,
      }}
      submitText='保存规则'
      successText='告警规则已保存'
      refresh={['client-alerts']}
      onSubmit={(values) => {
        const threshold_atoms = decimalToAtoms(values.threshold_decimal, {
          allowZero: true,
        })
        if (existing) {
          return billingApi.updateAlert(accountId, existing.id, {
            threshold_atoms,
            enabled: values.enabled,
            ...(values.clear_webhook
              ? { webhook_url: null }
              : values.webhook_url
                ? { webhook_url: values.webhook_url }
                : {}),
          })
        }
        return billingApi.createAlert(accountId, {
          kind: values.kind,
          threshold_atoms,
          webhook_url: values.webhook_url || null,
          enabled: values.enabled,
        })
      }}
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <SelectField
            control={control}
            name='kind'
            label='告警类型'
            disabled={Boolean(existing)}
            options={[
              { value: 'LOW_BALANCE', label: '低余额告警（LOW_BALANCE）' },
              { value: 'DAILY_SPEND', label: '日消费超额（DAILY_SPEND）' },
            ]}
          />
          <TextField
            control={control}
            name='threshold_decimal'
            label='阈值金额'
          />
          <div className='full'>
            <TextField
              control={control}
              name='webhook_url'
              label='Webhook HTTPS URL（选填）'
              placeholder='https://hooks.example.com/alerts'
            />
          </div>
          {existing && existing.webhookConfigured && (
            <div className='full'>
              <SwitchField
                control={control}
                name='clear_webhook'
                label='清除已配置的 Webhook（改为仅记录告警事件）'
              />
            </div>
          )}
          <div className='full'>
            <SwitchField control={control} name='enabled' label='启用规则' />
          </div>
        </>
      )}
    </FormDialog>
  )
}

export function AlertsPage() {
  const workspace = useWorkspace()
  const accountId = workspace.billingAccountId
  const orgRole = workspace.org?.role ?? 'VIEWER'
  const isEnterprise = Boolean(workspace.billingAccount?.enterpriseManaged)
  const canReadAlerts = !isEnterprise || ['OWNER', 'FINANCE'].includes(orgRole)
  const canManageAlerts = isEnterprise
    ? ['OWNER', 'FINANCE'].includes(orgRole)
    : ['OWNER', 'ADMIN', 'FINANCE'].includes(orgRole)
  const queryClient = useQueryClient()
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<AlertRule | null>(null)
  const [deleting, setDeleting] = useState<AlertRule | null>(null)

  const query = useQuery({
    queryKey: ['client-alerts', accountId],
    queryFn: () => billingApi.listAlerts(accountId!),
    enabled: Boolean(accountId && canReadAlerts),
  })

  const testMutation = useMutation({
    mutationFn: (ruleId: string) => billingApi.testAlert(accountId!, ruleId),
    onSuccess: () => {
      toast.success('测试告警已入队')
      void queryClient.invalidateQueries({ queryKey: ['client-alerts'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const ruleCols: ColumnDef<AlertRule>[] = [
    {
      accessorKey: 'kind',
      header: '告警类型',
      cell: ({ row }) =>
        row.original.kind === 'LOW_BALANCE' ? '低余额告警' : '日消费超额',
    },
    {
      accessorKey: 'thresholdAtoms',
      header: '阈值',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.thresholdAtoms}
          currency={workspace.billingAccount?.currency}
        />
      ),
    },
    {
      accessorKey: 'webhookConfigured',
      header: 'Webhook',
      cell: ({ row }) =>
        row.original.webhookConfigured ? '已配置' : '仅记录事件',
    },
    {
      accessorKey: 'enabled',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='enabled' value={row.original.enabled} />
      ),
    },
    {
      accessorKey: 'lastTriggeredAt',
      header: '最近触发',
      cell: ({ row }) => formatDateTime(row.original.lastTriggeredAt),
    },
    {
      id: 'actions',
      cell: ({ row: { original } }) =>
        canManageAlerts ? (
          <RowActions
            actions={[
              {
                label: '发送测试告警',
                onSelect: () => testMutation.mutate(original.id),
              },
              { label: '编辑', onSelect: () => setEditing(original) },
              {
                label: '删除',
                destructive: true,
                onSelect: () => setDeleting(original),
              },
            ]}
          />
        ) : null,
    },
  ]

  const deliveryCols: ColumnDef<AlertDelivery>[] = [
    {
      accessorKey: 'createdAt',
      header: '时间',
      cell: ({ row }) => formatDateTime(row.original.createdAt),
    },
    {
      accessorKey: 'status',
      header: '投递状态',
      cell: ({ row }) => <Badge variant='outline'>{row.original.status}</Badge>,
    },
    { accessorKey: 'attempts', header: '尝试次数' },
    {
      accessorKey: 'lastHttpStatus',
      header: 'HTTP 响应',
      cell: ({ row }) => row.original.lastHttpStatus ?? '—',
    },
    {
      accessorKey: 'deliveredAt',
      header: '送达时间',
      cell: ({ row }) => formatDateTime(row.original.deliveredAt),
    },
  ]

  return (
    <PageLayout
      title='告警与 Webhook'
      description='为当前计费账户配置余额阈值和日消费超额告警，实时推送到你的监控 Webhook。'
      actions={
        canManageAlerts ? (
          <Button disabled={!accountId} onClick={() => setCreating(true)}>
            <Plus /> 新建告警规则
          </Button>
        ) : undefined
      }
    >
      {!canReadAlerts ? (
        <SectionCard title='权限说明'>
          <p className='text-sm text-muted-foreground'>
            企业工作空间仅允许 OWNER 或 FINANCE 角色查看和配置财务告警规则。
          </p>
        </SectionCard>
      ) : (
        <QueryContent query={query}>
          {({ rules, recent_deliveries }) => (
            <div className='space-y-6'>
              <SectionCard title='告警规则'>
                <DataGrid
                  rows={rules}
                  columns={ruleCols}
                  getRowId={(r) => r.id}
                  emptyText='暂无告警规则'
                />
              </SectionCard>
              <SectionCard title='近期投递记录'>
                <DataGrid
                  rows={recent_deliveries}
                  columns={deliveryCols}
                  getRowId={(d) => d.id}
                  emptyText='暂无投递记录'
                />
              </SectionCard>
            </div>
          )}
        </QueryContent>
      )}

      {creating && accountId && (
        <AlertRuleDialog
          accountId={accountId}
          onClose={() => setCreating(false)}
        />
      )}
      {editing && accountId && (
        <AlertRuleDialog
          accountId={accountId}
          existing={editing}
          onClose={() => setEditing(null)}
        />
      )}
      {deleting && accountId && (
        <ConfirmAction
          title='删除告警规则'
          description='删除后将停止该规则的评估与通知。'
          confirmText='确认删除'
          destructive
          successText='告警规则已删除'
          refresh={['client-alerts']}
          onConfirm={() => billingApi.deleteAlert(accountId, deleting.id)}
          onClose={() => setDeleting(null)}
        />
      )}
    </PageLayout>
  )
}
