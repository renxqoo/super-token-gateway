import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { observabilityApi } from '@/api'
import { Check, CheckCheck, Eye, Play, SlidersHorizontal } from 'lucide-react'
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
import { uuidSchema } from '@/lib/validation'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { JsonView } from '@/components/display/json-view'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'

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

export function UsageMonitorPage() {
  const queryClient = useQueryClient()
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
      void queryClient.invalidateQueries({
        queryKey: ['admin-usage-monitor-findings'],
      })
      void queryClient.invalidateQueries({ queryKey: ['admin-action-items'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const replayMutation = useMutation({
    mutationFn: () => observabilityApi.replayUsageMonitor({}),
    onSuccess: ({ data }) => {
      setLastReplay(data.summary)
      toast.success(
        `巡检完成，新生成 ${data.summary.findings_created} 条异常发现`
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
      description='滑动窗口巡检组织与 API Key 的费用突增、高频报错与高拒绝率异常，支持一键触发检测并跟进闭环处理。'
      actions={
        <div className='flex flex-wrap items-center gap-2'>
          <Button type='button' variant='outline' asChild>
            <Link to='/settings/monitor'>
              <SlidersHorizontal className='size-4' />
              配置阈值
            </Link>
          </Button>
          <Button
            type='button'
            disabled={replayMutation.isPending}
            onClick={() => replayMutation.mutate()}
          >
            <Play className='size-4' />
            {replayMutation.isPending ? '检测中…' : '立即执行检测'}
          </Button>
        </div>
      }
    >
      {lastReplay && (
        <Alert>
          <AlertTitle>最近一次手动检测结果</AlertTitle>
          <AlertDescription className='text-xs'>
            窗口 {formatDateTime(lastReplay.window_start)} 至{' '}
            {formatDateTime(lastReplay.window_end)} · 新增发现{' '}
            {lastReplay.findings_created} 条（费用突增{' '}
            {lastReplay.spend_spike_findings} · 高频报错{' '}
            {lastReplay.error_burst_findings} · 高拒绝率{' '}
            {lastReplay.high_reject_rate_findings} · IP 白名单拦截突增{' '}
            {lastReplay.ip_block_burst_findings ?? 0}）
          </AlertDescription>
        </Alert>
      )}

      <div className='flex flex-wrap items-center gap-2'>
        <Select
          value={statusFilter}
          onValueChange={(value) => {
            setStatusFilter(value as 'all' | UsageMonitorStatus)
            resetPagination()
          }}
        >
          <SelectTrigger className='w-36'>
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
          <SelectTrigger className='w-36'>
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
          <SelectTrigger className='w-44'>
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

        <Input
          value={orgFilter}
          onChange={(event) => {
            setOrgFilter(event.target.value)
            resetPagination()
          }}
          placeholder='按组织 UUID 筛选…'
          className='w-52 font-mono text-xs'
        />
        <div className='flex items-center gap-2 pl-1'>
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
            className='text-xs text-muted-foreground'
          >
            显示内部调试账户
          </Label>
        </div>
        {!orgValid && (
          <span className='text-xs text-destructive'>
            请输入完整有效的组织 UUID
          </span>
        )}
      </div>

      {!orgValid ? (
        <div className='rounded-lg border border-dashed p-8 text-center text-sm text-destructive'>
          请修正无效的组织 UUID 筛选条件后再查询异常用量发现记录。
        </div>
      ) : (
        <QueryContent query={findingsQuery}>
          {({ items, next_cursor, total }) => (
            <div className='space-y-3'>
              {items.length === 0 ? (
                <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
                  <div>暂无异常用量发现记录。</div>
                  {!includeInternal && (
                    <div className='mt-2 text-xs'>
                      平台内部调试账户的异常记录默认已隐藏，可开启上方「显示内部调试账户」查看，或点击右上角「配置阈值」调整检测底线。
                    </div>
                  )}
                </div>
              ) : (
                <div className='overflow-x-auto rounded-md border'>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>发现时间</TableHead>
                        <TableHead>规则 / 等级</TableHead>
                        <TableHead>组织 / API Key</TableHead>
                        <TableHead>检测窗口</TableHead>
                        <TableHead>状态</TableHead>
                        <TableHead className='text-right'>处置</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {items.map((finding) => (
                        <TableRow key={finding.id}>
                          <TableCell className='text-xs whitespace-nowrap text-muted-foreground'>
                            {formatDateTime(finding.created_at)}
                          </TableCell>
                          <TableCell>
                            <div className='flex flex-wrap items-center gap-1'>
                              <StatusBadge
                                domain='usageMonitorRule'
                                value={finding.rule_code}
                              />
                              <StatusBadge
                                domain='usageMonitorSeverity'
                                value={finding.severity}
                              />
                            </div>
                          </TableCell>
                          <TableCell className='text-xs'>
                            <div className='flex flex-wrap items-center gap-1.5 font-medium'>
                              <span>
                                {finding.organization_name ??
                                  finding.organization_id}
                              </span>
                              {finding.organization_is_internal && (
                                <Badge
                                  variant='secondary'
                                  className='text-[10px]'
                                >
                                  内部调试
                                </Badge>
                              )}
                            </div>
                            {finding.api_key_prefix && (
                              <div className='font-mono text-muted-foreground'>
                                {finding.api_key_name ?? ''} (
                                {finding.api_key_prefix}…)
                              </div>
                            )}
                          </TableCell>
                          <TableCell className='text-xs text-muted-foreground'>
                            <div>{formatDateTime(finding.window_start)}</div>
                            <div>至 {formatDateTime(finding.window_end)}</div>
                          </TableCell>
                          <TableCell>
                            <StatusBadge
                              domain='usageMonitorStatus'
                              value={finding.status}
                            />
                          </TableCell>
                          <TableCell className='text-right'>
                            <div className='inline-flex flex-wrap justify-end gap-1'>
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
                                onClick={() => setInspecting(finding)}
                              >
                                <Eye className='size-3.5' /> 指标
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}

              <div className='flex items-center justify-between'>
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  disabled={cursorStack.length <= 1}
                  onClick={() =>
                    setCursorStack((prev) =>
                      prev.length > 1 ? prev.slice(0, -1) : prev
                    )
                  }
                >
                  上一页
                </Button>
                {total !== undefined && (
                  <span className='text-xs text-muted-foreground tabular-nums'>
                    共 {total} 条
                  </span>
                )}
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  disabled={!next_cursor}
                  onClick={() => {
                    if (next_cursor) {
                      setCursorStack((prev) => [...prev, next_cursor])
                    }
                  }}
                >
                  下一页
                </Button>
              </div>
            </div>
          )}
        </QueryContent>
      )}

      <DetailSheet
        open={Boolean(inspecting)}
        onClose={() => setInspecting(null)}
        title='异常用量指标详情'
        description={inspecting?.rule_code ?? ''}
      >
        {inspecting && (
          <div className='space-y-4'>
            <DetailList
              items={[
                {
                  label: '发现 ID',
                  value: <CopyableText value={inspecting.id} />,
                },
                {
                  label: '组织 ID',
                  value: <CopyableText value={inspecting.organization_id} />,
                },
                {
                  label: 'API Key ID',
                  value: <CopyableText value={inspecting.api_key_id} />,
                },
                {
                  label: '状态',
                  value: (
                    <StatusBadge
                      domain='usageMonitorStatus'
                      value={inspecting.status}
                    />
                  ),
                },
                {
                  label: '解决时间',
                  value: formatDateTime(inspecting.resolved_at, true),
                },
              ]}
            />
            <div className='space-y-1.5'>
              <h3 className='text-sm font-medium'>检测指标（metrics）</h3>
              <JsonView value={inspecting.metrics} />
            </div>
          </div>
        )}
      </DetailSheet>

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
