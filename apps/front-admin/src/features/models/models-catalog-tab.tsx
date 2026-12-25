import { type UseQueryResult } from '@tanstack/react-query'
import { TagList } from '@gateway/console-ui/display/tag-list'
import { cn } from '@gateway/console-ui/lib/utils'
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
import { Pencil, Search, Trash2 } from 'lucide-react'
import { type AdminModel } from '@/api/catalog'
import { ProviderBadge } from '@/components/display/provider-badge'
import { StatusBadge } from '@/components/display/status-badge'

function familyBadgeVariant(
  family: string
): 'brand' | 'info' | 'success' | 'secondary' {
  const lower = family.toLowerCase()
  if (lower.includes('anthropic') || lower.includes('claude')) return 'brand'
  if (lower.includes('openai') || lower.includes('gpt')) return 'info'
  if (lower.includes('google') || lower.includes('gemini')) return 'success'
  return 'secondary'
}

export function ModelsCatalogTab({
  modelsQuery,
  familyFilter,
  onFamilyFilterChange,
  modelSearch,
  onModelSearchChange,
  editingModelId,
  onEditModel,
  onDeleteModel,
}: {
  modelsQuery: UseQueryResult<{ items: AdminModel[] }>
  familyFilter: string
  onFamilyFilterChange: (next: string) => void
  modelSearch: string
  onModelSearchChange: (next: string) => void
  editingModelId: string | null
  onEditModel: (model: AdminModel) => void
  onDeleteModel: (model: AdminModel) => void
}) {
  return (
    <QueryContent query={modelsQuery}>
      {({ items }) => {
        const familyCounts = new Map<string, number>()
        for (const item of items) {
          const key = item.provider_family || 'other'
          familyCounts.set(key, (familyCounts.get(key) ?? 0) + 1)
        }
        const topFamilies = [...familyCounts.entries()]
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .slice(0, 6)

        const familyTabs = [
          { key: 'ALL', label: '全部', count: items.length },
          ...topFamilies.map(([family, count]) => ({
            key: family,
            label: family,
            count,
          })),
        ]

        const term = modelSearch.trim().toLowerCase()
        const filtered = items.filter((item) => {
          if (familyFilter !== 'ALL' && item.provider_family !== familyFilter) {
            return false
          }
          if (
            term &&
            !(
              item.public_id.toLowerCase().includes(term) ||
              item.display_name.toLowerCase().includes(term) ||
              item.provider_family.toLowerCase().includes(term)
            )
          ) {
            return false
          }
          return true
        })

        return (
          <div className='space-y-4'>
            <div className='flex flex-wrap items-center justify-between gap-3'>
              <div
                className='flex flex-wrap items-center gap-2'
                role='group'
                aria-label='模型家族筛选'
              >
                {familyTabs.map((item) => {
                  const active = familyFilter === item.key
                  return (
                    <button
                      key={item.key}
                      type='button'
                      aria-pressed={active}
                      onClick={() =>
                        onFamilyFilterChange(
                          item.key === 'ALL' ? 'ALL' : active ? 'ALL' : item.key
                        )
                      }
                      className={cn(
                        'inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[12.5px] transition-colors',
                        active
                          ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] font-semibold text-[var(--brand-on-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-subtle)] hover:text-[var(--text-primary)]'
                      )}
                    >
                      <span>{item.label}</span>
                      <span className='font-mono-tabular text-[11.5px] opacity-80'>
                        {item.count}
                      </span>
                    </button>
                  )
                })}
              </div>
              <div className='relative w-full sm:w-72'>
                <Search
                  aria-hidden='true'
                  className='pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-[var(--text-muted)]'
                />
                <Input
                  value={modelSearch}
                  onChange={(event) => onModelSearchChange(event.target.value)}
                  placeholder='搜索公开模型 ID 或展示名称…'
                  aria-label='搜索模型'
                  className='h-9 bg-[var(--bg-surface)] pl-8.5 text-[12.5px]'
                />
              </div>
            </div>

            <DataTableCard
              isEmpty={filtered.length === 0}
              emptyTitle='暂无匹配的模型记录'
              emptyDescription={
                items.length === 0
                  ? '点击右上角「新建模型」或「一键发现批量上架」导入上游模型。'
                  : '尝试更换模型家族或清空搜索关键词。'
              }
              emptyAction={
                items.length > 0 ? (
                  <Button
                    size='sm'
                    variant='outline'
                    onClick={() => {
                      onFamilyFilterChange('ALL')
                      onModelSearchChange('')
                    }}
                  >
                    重置筛选
                  </Button>
                ) : undefined
              }
              countLabel={`显示 ${filtered.length} / 共 ${items.length} 个模型`}
            >
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>模型 ID / 名称</TableHead>
                    <TableHead>家族</TableHead>
                    <TableHead>能力与白名单</TableHead>
                    <TableHead className='text-right'>
                      上下文 / 最大输出
                    </TableHead>
                    <TableHead className='w-px text-right'>
                      状态 &amp; 操作
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map((item) => {
                    const isEditing = editingModelId === item.id
                    return (
                      <TableRow
                        key={item.id}
                        data-state={isEditing ? 'selected' : undefined}
                      >
                        <TableCell>
                          <div className='flex items-center gap-2'>
                            <ProviderBadge
                              provider={item.provider_family || item.public_id}
                            />
                            <span className='font-mono-tabular font-semibold text-[var(--text-primary)]'>
                              {item.public_id}
                            </span>
                          </div>
                          <div className='mt-0.5 text-[12px] text-[var(--text-muted)]'>
                            {item.display_name}
                          </div>
                        </TableCell>
                        <TableCell className='whitespace-nowrap'>
                          <Badge
                            variant={familyBadgeVariant(item.provider_family)}
                          >
                            {item.provider_family}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <div className='space-y-1'>
                            <TagList values={item.capabilities} />
                            {item.allowed_operations &&
                              item.allowed_operations.length > 0 && (
                                <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                                  白名单：
                                  {item.allowed_operations.join(' · ')}
                                </div>
                              )}
                          </div>
                        </TableCell>
                        <TableCell className='font-mono-tabular text-right text-[12.5px] whitespace-nowrap text-[var(--text-secondary)]'>
                          {item.context_window.toLocaleString()} /{' '}
                          {item.max_output_tokens.toLocaleString()}
                        </TableCell>
                        <TableCell className='w-px text-right whitespace-nowrap'>
                          <div className='inline-flex items-center gap-2'>
                            <StatusBadge
                              domain='enabled'
                              value={item.enabled}
                              dot
                            />
                            <Button
                              type='button'
                              size='sm'
                              variant='ghost'
                              className='text-[var(--brand-text)]'
                              aria-label={`编辑模型 ${item.public_id}`}
                              onClick={() => onEditModel(item)}
                            >
                              <Pencil className='size-3.5' />
                              编辑
                            </Button>
                            <Button
                              type='button'
                              size='icon'
                              variant='ghost'
                              className='size-8 text-[var(--text-muted)] hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)]'
                              aria-label={`删除模型 ${item.public_id}`}
                              onClick={() => onDeleteModel(item)}
                            >
                              <Trash2 className='size-4' />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </DataTableCard>
          </div>
        )
      }}
    </QueryContent>
  )
}
