import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { alertsApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { ConfirmAction } from '@gateway/console-ui/form'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { currencyBadgeLabel } from '@gateway/console-ui/lib/money'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { DataGrid, RowActions } from '@gateway/console-ui/table'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@gateway/console-ui/ui/tabs'
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Lock,
  Plus,
  Send,
} from 'lucide-react'
import { toast } from 'sonner'
import { type AlertRule } from '@/api/alerts'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'
import { useWorkspace } from '@/hooks/use-workspace'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { AlertDeliveriesPanel } from './alert-deliveries-panel'
import { AlertRuleDialog } from './alert-rule-dialog'

type TestBanner = {
  ok: boolean
  title: string
  detail: string
}

function formatErrorRateThreshold(bpsRaw: string): string {
  const bps = Number(bpsRaw)
  if (!Number.isFinite(bps)) return `${bpsRaw} bps`
  return `${(bps / 100).toFixed(2)}% (${bps} bps)`
}

export function AlertsPage() {
  const workspace = useWorkspace()
  return <AlertsContent key={workspace.orgId ?? 'none'} />
}

function AlertsContent() {
  const workspace = useWorkspace()
  const { byCode } = useCurrencies()
  const orgId = workspace.orgId
  const queryClient = useQueryClient()

  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<AlertRule | null>(null)
  const [deleting, setDeleting] = useState<AlertRule | null>(null)
  const [testingRuleId, setTestingRuleId] = useState<string | null>(null)
  const [testBanner, setTestBanner] = useState<TestBanner | null>(null)

  const rulesQuery = useQuery({
    queryKey: ['client-alert-rules', orgId],
    queryFn: () => alertsApi.listRules(orgId!),
    enabled: Boolean(orgId) && !workspace.isTeamMember,
  })

  const toggleMutation = useMutation({
    mutationFn: ({ ruleId, enabled }: { ruleId: string; enabled: boolean }) =>
      alertsApi.updateRule(orgId!, ruleId, { enabled }),
    onSuccess: (_, variables) => {
      toast.success(variables.enabled ? '告警规则已启用' : '告警规则已停用')
      void queryClient.invalidateQueries({ queryKey: ['client-alert-rules'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const testMutation = useMutation({
    mutationFn: async (ruleId: string) => {
      setTestingRuleId(ruleId)
      try {
        return await alertsApi.testRule(orgId!, ruleId)
      } finally {
        setTestingRuleId(null)
      }
    },
    onSuccess: ({ data }) => {
      void queryClient.invalidateQueries({
        queryKey: ['client-alert-deliveries'],
      })
      if (data.ok) {
        const detail = `HTTP ${data.http_status ?? 200} · 耗时 ${data.latency_ms} ms · 投递 ID ${data.delivery_id}`
        setTestBanner({ ok: true, title: '测试 Webhook 投递成功', detail })
        toast.success('测试通知已送达')
      } else {
        const detail = `HTTP ${data.http_status ?? '无响应'} · ${data.error ?? '目标接口返回非 2xx 状态'} · 耗时 ${data.latency_ms} ms`
        setTestBanner({ ok: false, title: '测试 Webhook 投递失败', detail })
        toast.error(detail)
      }
    },
    onError: (err) => {
      const info = describeError(err)
      const codeLabel = info.code ? `（${info.code}）` : ''
      const statusLabel = info.status ? `HTTP ${info.status} ` : ''
      const detail = `${statusLabel}${info.code ? `[${info.code}] ` : ''}${info.message}`
      setTestBanner({
        ok: false,
        title: `测试请求被拒绝${codeLabel}`,
        detail,
      })
      toast.error(info.message)
    },
  })

  const columns: ColumnDef<AlertRule>[] = [
    {
      accessorKey: 'kind',
      header: '规则类型',
      cell: ({ row }) => (
        <StatusBadge domain='alertRuleKind' value={row.original.kind} />
      ),
    },
    {
      accessorKey: 'threshold_atoms',
      header: '触发阈值',
      cell: ({ row }) =>
        row.original.kind === 'ERROR_RATE' ? (
          <span className='font-mono text-xs'>
            {formatErrorRateThreshold(row.original.threshold_atoms)}
          </span>
        ) : (
          <Amount
            atoms={row.original.threshold_atoms}
            currency={workspace.currency}
            className='font-mono'
          />
        ),
    },
    {
      id: 'targets',
      header: '通知通道',
      cell: ({ row }) => (
        <div className='space-y-1 text-xs'>
          {row.original.webhook_url && (
            <div
              className='max-w-xs truncate font-mono'
              title={row.original.webhook_url}
            >
              Webhook: {row.original.webhook_url}
            </div>
          )}
          {row.original.notify_email && (
            <div className='text-muted-foreground'>
              邮箱: {row.original.notify_email}
            </div>
          )}
        </div>
      ),
    },
    {
      accessorKey: 'cooldown_seconds',
      header: '冷却时间',
      cell: ({ row }) => (
        <span className='font-mono text-xs'>
          {row.original.cooldown_seconds}s
        </span>
      ),
    },
    {
      accessorKey: 'enabled',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='alertRuleEnabled' value={row.original.enabled} />
      ),
    },
    {
      accessorKey: 'last_triggered_at',
      header: '最近触发',
      cell: ({ row }) => formatDateTime(row.original.last_triggered_at),
    },
    {
      id: 'actions',
      cell: ({ row: { original } }) => {
        if (!workspace.isOrgAdmin) return null
        const testing = testingRuleId === original.id
        return (
          <div className='flex items-center justify-end gap-1'>
            <Button
              size='sm'
              variant='outline'
              disabled={!original.webhook_url || testing}
              onClick={() => testMutation.mutate(original.id)}
            >
              {testing ? (
                <Loader2 className='size-3.5 animate-spin' />
              ) : (
                <Send className='size-3.5' />
              )}
              一键发送测试
            </Button>
            <RowActions
              actions={[
                { label: '编辑', onSelect: () => setEditing(original) },
                {
                  label: original.enabled ? '停用' : '启用',
                  onSelect: () =>
                    toggleMutation.mutate({
                      ruleId: original.id,
                      enabled: !original.enabled,
                    }),
                },
                {
                  label: '删除',
                  destructive: true,
                  onSelect: () => setDeleting(original),
                },
              ]}
            />
          </div>
        )
      },
    },
  ]

  if (workspace.isTeamMember) {
    return (
      <PageLayout
        title='告警中心'
        description='组织告警规则与 Webhook 投递记录仅限组织所有者或管理员查看与配置。'
      >
        <Alert>
          <Lock className='size-4' />
          <AlertTitle>无权查看组织告警配置</AlertTitle>
          <AlertDescription className='text-xs'>
            请联系当前组织管理员管理告警规则，或切换至你的个人账户配置个人消费告警。
          </AlertDescription>
        </Alert>
      </PageLayout>
    )
  }

  return (
    <PageLayout
      title='告警中心'
      description={
        <span className='inline-flex flex-wrap items-center gap-2'>
          <span>
            {workspace.isPersonal
              ? '当账户余额过低、单日消费超限或请求错误率异常时自动告警，支持 Webhook 签名推送、邮件通知与投递记录追踪。'
              : '当组织余额过低、单日消费超限或请求错误率异常时自动告警，支持 Webhook 签名推送、邮件通知与投递记录追踪。'}
          </span>
          <Badge variant='outline' className='font-mono text-xs'>
            {currencyBadgeLabel(workspace.currency, byCode)}
          </Badge>
        </span>
      }
      actions={
        workspace.isOrgAdmin ? (
          <Button disabled={!orgId} onClick={() => setCreating(true)}>
            <Plus /> 新建告警规则
          </Button>
        ) : undefined
      }
    >
      {!workspace.isOrgAdmin && orgId && (
        <Alert>
          <Lock className='size-4' />
          <AlertTitle>只读权限</AlertTitle>
          <AlertDescription>
            仅组织所有者（OWNER）或管理员（ADMIN）可创建、编辑、测试或删除告警规则。
          </AlertDescription>
        </Alert>
      )}

      {testBanner && (
        <Alert
          variant={testBanner.ok ? 'default' : 'destructive'}
          data-testid='alert-test-result'
        >
          {testBanner.ok ? (
            <CheckCircle2 className='size-4 text-emerald-600' />
          ) : (
            <AlertTriangle className='size-4' />
          )}
          <AlertTitle>{testBanner.title}</AlertTitle>
          <AlertDescription>{testBanner.detail}</AlertDescription>
        </Alert>
      )}

      {orgId ? (
        <Tabs defaultValue='rules' className='gap-4'>
          <TabsList>
            <TabsTrigger value='rules'>告警规则</TabsTrigger>
            <TabsTrigger value='deliveries'>投递记录</TabsTrigger>
          </TabsList>

          <TabsContent value='rules'>
            <QueryContent query={rulesQuery}>
              {({ items }) => (
                <DataGrid
                  rows={items}
                  columns={columns}
                  getRowId={(item) => item.id}
                  emptyText='暂未配置告警规则，点击右上角创建低余额、日消费或错误率告警。'
                />
              )}
            </QueryContent>
          </TabsContent>

          <TabsContent value='deliveries'>
            <AlertDeliveriesPanel
              orgId={orgId}
              rules={rulesQuery.data?.items ?? []}
            />
          </TabsContent>
        </Tabs>
      ) : (
        <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
          正在加载当前工作空间…
        </div>
      )}

      {creating && orgId && (
        <AlertRuleDialog
          orgId={orgId}
          currency={workspace.currency}
          currencies={byCode}
          isPersonal={workspace.isPersonal}
          onClose={() => setCreating(false)}
        />
      )}

      {editing && orgId && (
        <AlertRuleDialog
          orgId={orgId}
          currency={workspace.currency}
          currencies={byCode}
          isPersonal={workspace.isPersonal}
          existing={editing}
          onClose={() => setEditing(null)}
        />
      )}

      {deleting && orgId && (
        <ConfirmAction
          title='删除告警规则'
          description='删除后将停止该规则的后续评估与告警推送，历史投递记录不受影响。'
          confirmText='确认删除'
          destructive
          successText='告警规则已删除'
          refresh={['client-alert-rules']}
          onConfirm={() => alertsApi.deleteRule(orgId, deleting.id)}
          onClose={() => setDeleting(null)}
        />
      )}
    </PageLayout>
  )
}
