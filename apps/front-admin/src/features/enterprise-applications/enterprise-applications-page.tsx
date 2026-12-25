import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { enterpriseApplicationsApi } from '@/api'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@gateway/console-ui/ui/tabs'
import { Check, ClipboardCheck, Search, X } from 'lucide-react'
import {
  type AdminEnterpriseApplication,
  type EnterpriseApplicationStatus,
} from '@/api/enterprise-applications'
import { type KeysetCursor } from '@/api/shared'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { ApplicationDetailSheet } from './application-detail-sheet'
import { ApproveApplicationDialog } from './approve-application-dialog'
import { RejectApplicationDialog } from './reject-application-dialog'

export function EnterpriseApplicationsPage() {
  const [statusFilter, setStatusFilter] = useState<
    'ALL' | EnterpriseApplicationStatus
  >('PENDING')
  const [search, setSearch] = useState('')
  const [cursorStack, setCursorStack] = useState<(KeysetCursor | null)[]>([
    null,
  ])
  const [inspecting, setInspecting] =
    useState<AdminEnterpriseApplication | null>(null)
  const [approving, setApproving] = useState<AdminEnterpriseApplication | null>(
    null
  )
  const [rejecting, setRejecting] = useState<AdminEnterpriseApplication | null>(
    null
  )

  const currentCursor = cursorStack[cursorStack.length - 1] ?? null
  const trimmedSearch = search.trim()

  const query = useQuery({
    queryKey: [
      'admin-enterprise-applications',
      statusFilter,
      trimmedSearch,
      currentCursor,
    ],
    queryFn: () =>
      enterpriseApplicationsApi.list({
        limit: 50,
        ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}),
        ...(trimmedSearch ? { q: trimmedSearch } : {}),
        ...(currentCursor
          ? {
              before_created_at: currentCursor.before_created_at,
              before_id: currentCursor.before_id,
            }
          : {}),
      }),
  })

  const pendingCount = query.data?.pending_count ?? 0

  return (
    <PageLayout
      title='组织开通申请审批'
      description='审核个人开发者提交的组织客户开通申请。批准后保留原个人账户，并原子创建独立组织客户、开票资料与可选初始赠金。'
      actions={
        pendingCount > 0 ? (
          <Badge variant='warning' className='gap-1.5 px-3 py-1 text-[12px]'>
            <span
              aria-hidden='true'
              className='size-1.5 rounded-full bg-[var(--status-warning)]'
            />
            <span>待审批 {pendingCount} 条</span>
          </Badge>
        ) : null
      }
    >
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div className='flex flex-1 flex-wrap items-center gap-3'>
          <div className='relative w-full sm:w-80'>
            <Search
              className='pointer-events-none absolute inset-s-3 top-1/2 size-4 -translate-y-1/2 text-[var(--text-muted)]'
              aria-hidden='true'
            />
            <Input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value)
                setCursorStack([null])
              }}
              placeholder='按组织名、抬头或申请人邮箱搜索…'
              aria-label='按组织名、抬头或申请人邮箱搜索'
              className='ps-9'
            />
          </div>

          <Tabs
            value={statusFilter}
            onValueChange={(value) => {
              setStatusFilter(value as 'ALL' | EnterpriseApplicationStatus)
              setCursorStack([null])
            }}
            className='gap-0'
          >
            <TabsList className='h-auto flex-wrap gap-1.5 border-0 bg-transparent p-0'>
              <TabsTrigger
                value='PENDING'
                className='h-8 flex-none rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[12.5px] font-medium text-[var(--text-secondary)] shadow-none hover:bg-[var(--bg-surface-subtle)] data-[state=active]:border-[var(--status-warning-border)] data-[state=active]:bg-[var(--status-warning-bg)] data-[state=active]:font-semibold data-[state=active]:text-[var(--status-warning)] data-[state=active]:shadow-none'
              >
                <span>待审批</span>
                {query.data && (
                  <span className='font-mono-tabular text-[11px] opacity-80'>
                    {pendingCount}
                  </span>
                )}
              </TabsTrigger>
              <TabsTrigger
                value='APPROVED'
                className='h-8 flex-none rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[12.5px] font-medium text-[var(--text-secondary)] shadow-none hover:bg-[var(--bg-surface-subtle)] data-[state=active]:border-[var(--status-success-border)] data-[state=active]:bg-[var(--status-success-bg)] data-[state=active]:font-semibold data-[state=active]:text-[var(--status-success)] data-[state=active]:shadow-none'
              >
                已通过
              </TabsTrigger>
              <TabsTrigger
                value='REJECTED'
                className='h-8 flex-none rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[12.5px] font-medium text-[var(--text-secondary)] shadow-none hover:bg-[var(--bg-surface-subtle)] data-[state=active]:border-[var(--status-danger-border)] data-[state=active]:bg-[var(--status-danger-bg)] data-[state=active]:font-semibold data-[state=active]:text-[var(--status-danger)] data-[state=active]:shadow-none'
              >
                已驳回
              </TabsTrigger>
              <TabsTrigger
                value='CANCELLED'
                className='h-8 flex-none rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[12.5px] font-medium text-[var(--text-secondary)] shadow-none hover:bg-[var(--bg-surface-subtle)] data-[state=active]:border-[var(--brand-border)] data-[state=active]:bg-[var(--brand-soft)] data-[state=active]:font-semibold data-[state=active]:text-[var(--brand-on-soft)] data-[state=active]:shadow-none'
              >
                已撤回
              </TabsTrigger>
              <TabsTrigger
                value='ALL'
                className='h-8 flex-none rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[12.5px] font-medium text-[var(--text-secondary)] shadow-none hover:bg-[var(--bg-surface-subtle)] data-[state=active]:border-[var(--brand-border)] data-[state=active]:bg-[var(--brand-soft)] data-[state=active]:font-semibold data-[state=active]:text-[var(--brand-on-soft)] data-[state=active]:shadow-none'
              >
                全部
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        {query.data && (
          <span className='font-mono-tabular shrink-0 text-[12.5px] font-medium text-[var(--text-secondary)]'>
            共 {query.data.total.toLocaleString()} 条
          </span>
        )}
      </div>

      <QueryContent query={query}>
        {({ items, next_cursor, total }) => (
          <DataTableCard
            isEmpty={items.length === 0}
            emptyTitle='暂无匹配的组织开通申请'
            emptyDescription='当前状态下没有组织申请记录，可切换顶部快捷状态筛选查看历史记录。'
            emptyAction={
              statusFilter !== 'ALL' ? (
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  onClick={() => {
                    setStatusFilter('ALL')
                    setCursorStack([null])
                  }}
                >
                  <ClipboardCheck className='size-3.5' aria-hidden='true' />
                  <span>查看全部申请</span>
                </Button>
              ) : undefined
            }
            total={total}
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
                  <TableHead>组织与开票信息</TableHead>
                  <TableHead>申请人</TableHead>
                  <TableHead>状态与结论</TableHead>
                  <TableHead>提交时间</TableHead>
                  <TableHead className='w-px text-right'>审批操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => {
                  const isSelected = inspecting?.id === item.id
                  return (
                    <TableRow
                      key={item.id}
                      data-state={isSelected ? 'selected' : undefined}
                      className='h-16'
                    >
                      <TableCell>
                        <div className='flex flex-wrap items-center gap-2'>
                          <span className='font-semibold text-[var(--text-primary)]'>
                            {item.company_name}
                          </span>
                          <StatusBadge
                            domain='currency'
                            value={item.settlement_currency}
                          />
                          {item.slug && (
                            <span className='font-mono-tabular rounded bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]'>
                              {item.slug}
                            </span>
                          )}
                        </div>
                        <div className='mt-0.5 text-[12px] text-[var(--text-muted)]'>
                          <span>{item.legal_name || '未填抬头'}</span>
                          {item.tax_id && (
                            <span className='font-mono-tabular'>
                              {' '}
                              · {item.tax_id}
                            </span>
                          )}
                          {item.expected_monthly_spend_note && (
                            <span> · {item.expected_monthly_spend_note}</span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className='font-medium text-[var(--text-primary)]'>
                          {item.applicant_name || '—'}
                        </div>
                        <div className='font-mono-tabular mt-0.5 text-[12px] text-[var(--text-muted)]'>
                          {item.applicant_email ?? item.applicant_user_id}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className='flex flex-col items-start gap-1'>
                          <StatusBadge
                            domain='enterpriseApplicationStatus'
                            value={item.status}
                            dot
                          />
                          {item.review_note && (
                            <div className='max-w-xs truncate text-[11.5px] text-[var(--text-muted)]'>
                              {item.review_note}
                            </div>
                          )}
                          {item.created_organization_id && (
                            <div className='flex items-center gap-1 text-[11.5px] text-[var(--text-muted)]'>
                              <span>组织 ID：</span>
                              <CopyableText
                                value={item.created_organization_id}
                              />
                            </div>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className='font-mono-tabular text-[12px] whitespace-nowrap text-[var(--text-secondary)]'>
                        <div>{formatDateTime(item.created_at)}</div>
                        {item.reviewed_at && (
                          <div className='mt-0.5 text-[11px] text-[var(--text-muted)]'>
                            审于 {formatDateTime(item.reviewed_at)}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className='w-px text-right whitespace-nowrap'>
                        <div className='inline-flex items-center justify-end gap-1.5'>
                          <Button
                            type='button'
                            size='sm'
                            variant={isSelected ? 'soft' : 'ghost'}
                            onClick={() => setInspecting(item)}
                          >
                            详情
                          </Button>
                          {item.status === 'PENDING' && (
                            <>
                              <Button
                                type='button'
                                size='sm'
                                onClick={() => setApproving(item)}
                              >
                                <Check
                                  className='size-3.5'
                                  aria-hidden='true'
                                />
                                <span>批准</span>
                              </Button>
                              <Button
                                type='button'
                                size='sm'
                                variant='ghost'
                                onClick={() => setRejecting(item)}
                                className='hover-danger-bg text-[var(--status-danger)] hover:text-[var(--status-danger)]'
                              >
                                <X className='size-3.5' aria-hidden='true' />
                                <span>驳回</span>
                              </Button>
                            </>
                          )}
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

      <ApplicationDetailSheet
        application={inspecting}
        onClose={() => setInspecting(null)}
        onApprove={setApproving}
        onReject={setRejecting}
      />

      {approving && (
        <ApproveApplicationDialog
          key={approving.id}
          application={approving}
          onClose={() => setApproving(null)}
        />
      )}

      {rejecting && (
        <RejectApplicationDialog
          key={rejecting.id}
          application={rejecting}
          onClose={() => setRejecting(null)}
        />
      )}
    </PageLayout>
  )
}
