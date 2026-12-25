import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { observabilityApi } from '@/api'
import { ConfirmDialog } from '@gateway/console-ui/chrome/confirm-dialog'
import { uuidSchema } from '@gateway/console-ui/lib/validation'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { Radar, SlidersHorizontal } from 'lucide-react'
import { toast } from 'sonner'
import {
  type AdminUsageMonitorFinding,
  type UsageMonitorReplayResult,
  type UsageMonitorRuleCode,
  type UsageMonitorSeverity,
  type UsageMonitorStatus,
} from '@/api/observability'
import { type KeysetCursor } from '@/api/shared'
import { describeError } from '@/lib/api-error'
import { statusLabel } from '@/lib/status'
import { useCurrencies } from '@/hooks/use-currencies'
import { PageLayout } from '@/components/page/page-layout'
import { UsageMonitorDetailSheet } from './usage-monitor-detail-sheet'
import { UsageMonitorFilters } from './usage-monitor-filters'
import { UsageMonitorReplayBanner } from './usage-monitor-replay-banner'
import { UsageMonitorTable } from './usage-monitor-table'

const REPLAY_LOOKBACK_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '1', label: '最近 1 分钟' },
  { value: '15', label: '最近 15 分钟' },
  { value: '60', label: '最近 1 小时' },
  { value: '360', label: '最近 6 小时' },
  { value: '1440', label: '最近 24 小时' },
]

export function UsageMonitorPage() {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const [statusFilter, setStatusFilter] = useState<'all' | UsageMonitorStatus>(
    'all'
  )
  const [severityFilter, setSeverityFilter] = useState<
    'all' | UsageMonitorSeverity
  >('all')
  const [ruleFilter, setRuleFilter] = useState<'all' | UsageMonitorRuleCode>(
    'all'
  )
  const [orgFilter, setOrgFilter] = useState('')
  const [includeInternal, setIncludeInternal] = useState(false)
  const [lookbackMinutes, setLookbackMinutes] = useState('15')
  const [cursorStack, setCursorStack] = useState<(KeysetCursor | null)[]>([
    null,
  ])
  const [inspecting, setInspecting] = useState<AdminUsageMonitorFinding | null>(
    null
  )
  const [resolvingFinding, setResolvingFinding] =
    useState<AdminUsageMonitorFinding | null>(null)
  const [lastReplay, setLastReplay] = useState<
    UsageMonitorReplayResult['summary'] | null
  >(null)

  const currentCursor = cursorStack[cursorStack.length - 1] ?? null
  const trimmedOrg = orgFilter.trim()
  const orgValid = !trimmedOrg || uuidSchema.safeParse(trimmedOrg).success

  const findingsQuery = useQuery({
    queryKey: [
      'admin-usage-monitor-findings',
      statusFilter,
      severityFilter,
      ruleFilter,
      trimmedOrg,
      includeInternal,
      currentCursor,
    ],
    enabled: orgValid,
    queryFn: () =>
      observabilityApi.listUsageMonitorFindings({
        limit: 100,
        ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
        ...(severityFilter !== 'all' ? { severity: severityFilter } : {}),
        ...(ruleFilter !== 'all' ? { rule_code: ruleFilter } : {}),
        ...(trimmedOrg ? { organization_id: trimmedOrg } : {}),
        ...(includeInternal ? { include_internal: 'true' as const } : {}),
        ...(currentCursor
          ? {
              before_created_at: currentCursor.before_created_at,
              before_id: currentCursor.before_id,
            }
          : {}),
      }),
  })

  const updateMutation = useMutation({
    mutationFn: ({
      id,
      status,
    }: {
      id: string
      status: 'ACKNOWLEDGED' | 'RESOLVED'
    }) => observabilityApi.updateUsageMonitorFinding(id, { status }),
    onSuccess: (_, variables) => {
      toast.success(
        variables.status === 'RESOLVED'
          ? '异常告警已标为已解决'
          : '异常告警已确认'
      )
      if (variables.status === 'RESOLVED') {
        setResolvingFinding(null)
      }
      if (inspecting?.id === variables.id) {
        setInspecting((prev) =>
          prev ? { ...prev, status: variables.status } : null
        )
      }
      void queryClient.invalidateQueries({
        queryKey: ['admin-usage-monitor-findings'],
      })
      void queryClient.invalidateQueries({ queryKey: ['admin-action-items'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const replayMutation = useMutation({
    mutationFn: () =>
      observabilityApi.replayUsageMonitor({
        lookback_minutes: Number(lookbackMinutes),
      }),
    onSuccess: ({ data }) => {
      setLastReplay(data.summary)
      const windowsEvaluated = data.summary.windows_evaluated ?? 1
      toast.success(
        `巡检完成（扫描 ${windowsEvaluated} 个活跃窗口），新生成 ${data.summary.findings_created} 条异常发现`
      )
      void queryClient.invalidateQueries({
        queryKey: ['admin-usage-monitor-findings'],
      })
      void queryClient.invalidateQueries({ queryKey: ['admin-action-items'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  function resetPagination() {
    setCursorStack([null])
  }

  return (
    <PageLayout
      title='异常用量监控'
      description='基于滑动基线自动巡检组织与 API Key 的费用突增、高频报错与限流拒绝异常。'
      actions={
        <div className='flex flex-wrap items-center gap-2'>
          <Button type='button' variant='outline' asChild>
            <Link to='/settings/monitor'>
              <SlidersHorizontal className='size-4' />
              配置阈值
            </Link>
          </Button>
          <Select value={lookbackMinutes} onValueChange={setLookbackMinutes}>
            <SelectTrigger
              aria-label='回溯时间窗口'
              className='h-9 w-36 bg-[var(--bg-surface)] text-[12.5px]'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {REPLAY_LOOKBACK_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            type='button'
            disabled={replayMutation.isPending}
            onClick={() => replayMutation.mutate()}
          >
            <Radar className='size-4' />
            {replayMutation.isPending ? '检测中…' : '立即执行检测'}
          </Button>
        </div>
      }
    >
      <UsageMonitorReplayBanner
        lastReplay={lastReplay}
        items={findingsQuery.data?.items}
        total={findingsQuery.data?.total}
      />

      <UsageMonitorFilters
        statusFilter={statusFilter}
        severityFilter={severityFilter}
        ruleFilter={ruleFilter}
        orgFilter={orgFilter}
        orgValid={orgValid}
        includeInternal={includeInternal}
        onStatusChange={(value) => {
          setStatusFilter(value)
          resetPagination()
        }}
        onSeverityChange={(value) => {
          setSeverityFilter(value)
          resetPagination()
        }}
        onRuleChange={(value) => {
          setRuleFilter(value)
          resetPagination()
        }}
        onOrgChange={(value) => {
          setOrgFilter(value)
          resetPagination()
        }}
        onIncludeInternalChange={(checked) => {
          setIncludeInternal(checked)
          resetPagination()
        }}
      />

      {!orgValid ? (
        <div className='rounded-xl border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-4 py-6 text-center text-[13px] text-[var(--status-danger)]'>
          请修正无效的组织 UUID 筛选条件后再查询异常用量发现记录。
        </div>
      ) : (
        <QueryContent query={findingsQuery}>
          {({ items, next_cursor, total }) => (
            <DataTableCard
              isEmpty={items.length === 0}
              emptyTitle='暂无异常用量发现记录。'
              emptyDescription={
                !includeInternal
                  ? '平台内部调试账户的异常记录默认已隐藏，可开启上方「显示内部调试账户」查看，或点击右上角「配置阈值」调整检测底线。'
                  : '当前筛选条件下未发现异常用量记录。'
              }
              total={total}
              countLabel={
                total !== undefined
                  ? `共 ${total} 条`
                  : `本页 ${items.length} 条`
              }
              hasPrev={cursorStack.length > 1}
              hasNext={Boolean(next_cursor)}
              onPrev={() =>
                setCursorStack((prev) =>
                  prev.length > 1 ? prev.slice(0, -1) : prev
                )
              }
              onNext={() => {
                if (next_cursor) {
                  setCursorStack((prev) => [...prev, next_cursor])
                }
              }}
            >
              <UsageMonitorTable
                items={items}
                selectedFindingId={inspecting?.id ?? null}
                isUpdating={updateMutation.isPending}
                onAcknowledge={(finding) =>
                  updateMutation.mutate({
                    id: finding.id,
                    status: 'ACKNOWLEDGED',
                  })
                }
                onRequestResolve={setResolvingFinding}
                onInspect={setInspecting}
              />
            </DataTableCard>
          )}
        </QueryContent>
      )}

      <UsageMonitorDetailSheet
        finding={inspecting}
        registry={registry}
        isUpdating={updateMutation.isPending}
        onClose={() => setInspecting(null)}
        onAcknowledge={(target) =>
          updateMutation.mutate({ id: target.id, status: 'ACKNOWLEDGED' })
        }
        onRequestResolve={(target) => setResolvingFinding(target)}
      />

      <ConfirmDialog
        open={Boolean(resolvingFinding)}
        onOpenChange={(open) => !open && setResolvingFinding(null)}
        title='确认标记异常已解决'
        desc={`确认将组织「${resolvingFinding?.organization_name ?? resolvingFinding?.organization_id ?? ''}」的${resolvingFinding ? `「${statusLabel('usageMonitorRule', resolvingFinding.rule_code)}」` : ''}异常告警标记为已解决？标记后该告警将从待办风险列表移出。`}
        cancelBtnText='取消'
        confirmText='确认标为已解决'
        isLoading={updateMutation.isPending}
        handleConfirm={() =>
          resolvingFinding &&
          updateMutation.mutate({
            id: resolvingFinding.id,
            status: 'RESOLVED',
          })
        }
      />
    </PageLayout>
  )
}
