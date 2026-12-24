import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { observabilityApi } from '@/api'
import {
  Check,
  CheckCheck,
  Eye,
  Radar,
  Search,
  SlidersHorizontal,
} from 'lucide-react'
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
import { formatDateTime } from '@/lib/datetime'
import { cn } from '@/lib/utils'
import { uuidSchema } from '@/lib/validation'
import { useCurrencies } from '@/hooks/use-currencies'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { StatusBadge } from '@/components/display/status-badge'
import { DataTableCard } from '@/components/page/data-table-card'
import { FilterToolbar } from '@/components/page/filter-toolbar'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { UsageMonitorDetailSheet } from './usage-monitor-detail-sheet'

const RULE_CODES: readonly UsageMonitorRuleCode[] = [
  'SPEND_SPIKE',
  'ERROR_BURST',
  'HIGH_REJECT_RATE',
  'KEY_ABUSE',
  'IP_BLOCK_BURST',
]

const SEVERITIES: readonly UsageMonitorSeverity[] = ['INFO', 'WARN', 'CRITICAL']

const STATUSES: readonly UsageMonitorStatus[] = [
  'OPEN',
  'ACKNOWLEDGED',
  'RESOLVED',
]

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

  const liveSummary = useMemo(() => {
    const items = findingsQuery.data?.items ?? []
    let open = 0
    let spendSpike = 0
    let errorBurst = 0
    let highReject = 0
    for (const item of items) {
      if (item.status === 'OPEN') open += 1
      if (item.rule_code === 'SPEND_SPIKE') spendSpike += 1
      if (item.rule_code === 'ERROR_BURST') errorBurst += 1
      if (item.rule_code === 'HIGH_REJECT_RATE') highReject += 1
    }
    return {
      total: findingsQuery.data?.total ?? items.length,
      open,
      spendSpike,
      errorBurst,
      highReject,
    }
  }, [findingsQuery.data])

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
      {lastReplay ? (
        <div className='flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-4 py-2.5 text-[12.5px]'>
          <div className='flex items-center gap-2.5'>
            <span
              aria-hidden='true'
              className='size-2 shrink-0 rounded-full bg-[var(--brand-primary)]'
            />
            <span className='font-medium text-[var(--text-primary)]'>
              最近检测{' '}
              <span className='font-mono-tabular'>
                {formatDateTime(lastReplay.window_start)}–
                {formatDateTime(lastReplay.window_end)}
              </span>
              {lastReplay.windows_evaluated !== undefined && (
                <>
                  {' '}
                  · 扫描{' '}
                  <span className='font-mono-tabular font-semibold'>
                    {lastReplay.windows_evaluated}
                  </span>{' '}
                  个活跃窗口
                </>
              )}{' '}
              · 新增发现{' '}
              <span className='font-mono-tabular font-semibold'>
                {lastReplay.findings_created}
              </span>{' '}
              条（费用突增{' '}
              <span className='font-mono-tabular font-semibold'>
                {lastReplay.spend_spike_findings}
              </span>{' '}
              · 高频报错{' '}
              <span className='font-mono-tabular font-semibold'>
                {lastReplay.error_burst_findings}
              </span>{' '}
              · 高拒绝率{' '}
              <span className='font-mono-tabular'>
                {lastReplay.high_reject_rate_findings}
              </span>
              {(lastReplay.ip_block_burst_findings ?? 0) > 0
                ? ` · IP 白名单拦截突增 ${lastReplay.ip_block_burst_findings}`
                : ''}
              ）
            </span>
          </div>
          <span className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
            手动巡检完成
          </span>
        </div>
      ) : (
        findingsQuery.data && (
          <div className='flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-4 py-2.5 text-[12.5px]'>
            <div className='flex items-center gap-2.5'>
              <span
                aria-hidden='true'
                className={cn(
                  'size-2 shrink-0 rounded-full',
                  liveSummary.open > 0
                    ? 'bg-[var(--status-danger)]'
                    : 'bg-[var(--brand-primary)]'
                )}
              />
              <span className='font-medium text-[var(--text-primary)]'>
                当前视图{' '}
                <span className='font-mono-tabular font-semibold'>
                  {liveSummary.total}
                </span>{' '}
                条异常发现 · 待处理{' '}
                <span className='font-mono-tabular font-semibold'>
                  {liveSummary.open}
                </span>{' '}
                条（费用突增{' '}
                <span className='font-mono-tabular font-semibold'>
                  {liveSummary.spendSpike}
                </span>{' '}
                · 高频报错{' '}
                <span className='font-mono-tabular font-semibold'>
                  {liveSummary.errorBurst}
                </span>{' '}
                · 高拒绝率{' '}
                <span className='font-mono-tabular'>
                  {liveSummary.highReject}
                </span>
                ）
              </span>
            </div>
            <span className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
              自动滑动基线巡检 · 支持手动回放
            </span>
          </div>
        )
      )}

      <FilterToolbar
        rightSlot={
          <div className='flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5'>
            <Switch
              id='um-include-internal'
              checked={includeInternal}
              onCheckedChange={(checked) => {
                setIncludeInternal(checked)
                resetPagination()
              }}
            />
            <Label
              htmlFor='um-include-internal'
              className='cursor-pointer text-[12px] font-medium whitespace-nowrap text-[var(--text-secondary)]'
            >
              显示内部调试账户
            </Label>
          </div>
        }
      >
        <Select
          value={statusFilter}
          onValueChange={(value) => {
            setStatusFilter(value as 'all' | UsageMonitorStatus)
            resetPagination()
          }}
        >
          <SelectTrigger
            aria-label='按处理状态筛选'
            className='h-9 w-36 bg-[var(--bg-surface)] text-[12.5px]'
          >
            <SelectValue placeholder='处理状态' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部状态</SelectItem>
            {STATUSES.map((st) => (
              <SelectItem key={st} value={st}>
                {st}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={severityFilter}
          onValueChange={(value) => {
            setSeverityFilter(value as 'all' | UsageMonitorSeverity)
            resetPagination()
          }}
        >
          <SelectTrigger
            aria-label='按严重等级筛选'
            className='h-9 w-36 bg-[var(--bg-surface)] text-[12.5px]'
          >
            <SelectValue placeholder='严重等级' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部等级</SelectItem>
            {SEVERITIES.map((sev) => (
              <SelectItem key={sev} value={sev}>
                {sev}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={ruleFilter}
          onValueChange={(value) => {
            setRuleFilter(value as 'all' | UsageMonitorRuleCode)
            resetPagination()
          }}
        >
          <SelectTrigger
            aria-label='按触发规则筛选'
            className='h-9 w-44 bg-[var(--bg-surface)] text-[12.5px]'
          >
            <SelectValue placeholder='触发规则' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部规则</SelectItem>
            {RULE_CODES.map((code) => (
              <SelectItem key={code} value={code}>
                {code}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className='relative w-56'>
          <Search
            aria-hidden='true'
            className='pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--text-muted)]'
          />
          <Input
            value={orgFilter}
            onChange={(event) => {
              setOrgFilter(event.target.value)
              resetPagination()
            }}
            placeholder='按组织 UUID 筛选…'
            aria-label='按组织 UUID 筛选'
            className='font-mono-tabular h-9 bg-[var(--bg-surface)] pl-8 text-[12.5px]'
          />
        </div>

        {!orgValid && (
          <span className='text-[12px] font-medium text-[var(--status-danger)]'>
            请输入完整有效的组织 UUID
          </span>
        )}
      </FilterToolbar>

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
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>发现时间</TableHead>
                    <TableHead>规则 / 等级</TableHead>
                    <TableHead>组织 / API Key</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead className='text-right'>处置</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((finding) => {
                    const isSelected = inspecting?.id === finding.id
                    return (
                      <TableRow
                        key={finding.id}
                        data-state={isSelected ? 'selected' : undefined}
                      >
                        <TableCell>
                          <div className='space-y-0.5'>
                            <div
                              className={cn(
                                'font-mono-tabular text-[12.5px] whitespace-nowrap',
                                isSelected
                                  ? 'font-semibold text-[var(--brand-on-soft)]'
                                  : 'font-medium text-[var(--text-primary)]'
                              )}
                            >
                              {formatDateTime(finding.created_at)}
                            </div>
                            <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                              {formatDateTime(finding.window_start)} →{' '}
                              {formatDateTime(finding.window_end)}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className='flex flex-wrap items-center gap-1.5'>
                            <StatusBadge
                              domain='usageMonitorSeverity'
                              value={finding.severity}
                              dot
                            />
                            <StatusBadge
                              domain='usageMonitorRule'
                              value={finding.rule_code}
                            />
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className='space-y-0.5'>
                            <div className='flex flex-wrap items-center gap-1.5 text-[13px] font-medium text-[var(--text-primary)]'>
                              <span>
                                {finding.organization_name ??
                                  finding.organization_id}
                              </span>
                              {finding.organization_is_internal && (
                                <Badge
                                  variant='secondary'
                                  className='text-[10.5px]'
                                >
                                  内部调试
                                </Badge>
                              )}
                            </div>
                            {finding.api_key_prefix && (
                              <div className='font-mono-tabular text-[12px] text-[var(--text-muted)]'>
                                {finding.api_key_name ?? ''} (
                                {finding.api_key_prefix}…)
                              </div>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <StatusBadge
                            domain='usageMonitorStatus'
                            value={finding.status}
                            dot
                          />
                        </TableCell>
                        <TableCell className='w-px text-right whitespace-nowrap'>
                          <div className='inline-flex items-center justify-end gap-1.5'>
                            {finding.status === 'OPEN' && (
                              <Button
                                type='button'
                                size='sm'
                                variant='outline'
                                disabled={updateMutation.isPending}
                                onClick={() =>
                                  updateMutation.mutate({
                                    id: finding.id,
                                    status: 'ACKNOWLEDGED',
                                  })
                                }
                              >
                                <Check className='size-3.5' /> 确认
                              </Button>
                            )}
                            {finding.status !== 'RESOLVED' && (
                              <Button
                                type='button'
                                size='sm'
                                disabled={updateMutation.isPending}
                                onClick={() => setResolvingFinding(finding)}
                              >
                                <CheckCheck className='size-3.5' /> 标为已解决
                              </Button>
                            )}
                            <Button
                              type='button'
                              size='sm'
                              variant='ghost'
                              className='text-[var(--brand-text)] hover:bg-[var(--brand-soft)]'
                              onClick={() => setInspecting(finding)}
                            >
                              <Eye className='size-3.5' /> 指标
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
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
        desc={`确认将组织「${resolvingFinding?.organization_name ?? resolvingFinding?.organization_id ?? ''}」的 ${resolvingFinding?.rule_code ?? ''} 异常告警标记为已解决？标记后该告警将从待办风险列表移出。`}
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
