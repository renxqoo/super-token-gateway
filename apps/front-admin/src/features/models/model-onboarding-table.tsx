import { cn } from '@gateway/console-ui/lib/utils'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Checkbox } from '@gateway/console-ui/ui/checkbox'
import { Input } from '@gateway/console-ui/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { Info, Search } from 'lucide-react'
import {
  type DiscoveredChannelModel,
  type OnboardingPreviewResponse,
} from '@/api/onboarding'
import { ProviderBadge } from '@/components/display/provider-badge'

export type EditableCandidate = DiscoveredChannelModel & {
  selected: boolean
  public_id: string
  priority: number
  weight: number
}

export function ModelOnboardingTable({
  search,
  onSearchChange,
  candidatesCount,
  selectedCount,
  filteredCandidates,
  preview,
  onToggleAllFiltered,
  onToggleCandidate,
  onChangePublicId,
}: {
  search: string
  onSearchChange: (next: string) => void
  candidatesCount: number
  selectedCount: number
  filteredCandidates: readonly EditableCandidate[]
  preview: OnboardingPreviewResponse | null
  onToggleAllFiltered: (checked: boolean) => void
  onToggleCandidate: (upstreamModelId: string, selected: boolean) => void
  onChangePublicId: (upstreamModelId: string, publicId: string) => void
}) {
  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-center justify-between gap-2.5'>
        <div className='relative min-w-44 flex-1'>
          <Search
            aria-hidden='true'
            className='pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--text-muted)]'
          />
          <Input
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder='过滤上游模型 ID…'
            aria-label='过滤上游模型'
            className='h-8 pl-8 text-[12px]'
          />
        </div>
        <div className='flex flex-wrap items-center gap-1.5'>
          <Button
            type='button'
            size='sm'
            variant='outline'
            onClick={() => onToggleAllFiltered(true)}
          >
            全选当前
          </Button>
          <Button
            type='button'
            size='sm'
            variant='outline'
            onClick={() => onToggleAllFiltered(false)}
          >
            取消全选
          </Button>
          <Badge variant='brand' className='font-mono-tabular h-8 px-2.5'>
            已选 {selectedCount} / {candidatesCount}
          </Badge>
        </div>
      </div>

      <div className='token-card max-h-[360px] overflow-auto'>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className='w-10'>选</TableHead>
              <TableHead>上游模型 ID &amp; 家族</TableHead>
              <TableHead>建议公开 ID</TableHead>
              <TableHead className='text-right'>状态</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filteredCandidates.map((item) => (
              <TableRow
                key={item.upstream_model_id}
                className={cn(
                  'h-[52px]',
                  item.route_exists && 'bg-[var(--bg-surface-subtle)]'
                )}
              >
                <TableCell>
                  <Checkbox
                    aria-label={`选择模型 ${item.upstream_model_id}`}
                    checked={item.selected}
                    onCheckedChange={(checked) =>
                      onToggleCandidate(
                        item.upstream_model_id,
                        Boolean(checked)
                      )
                    }
                  />
                </TableCell>
                <TableCell>
                  <div className='flex items-center gap-1.5'>
                    <ProviderBadge
                      provider={item.provider_family || item.upstream_model_id}
                    />
                    <span className='font-mono-tabular text-[12.5px] font-semibold text-[var(--text-primary)]'>
                      {item.upstream_model_id}
                    </span>
                  </div>
                  <div className='mt-0.5 text-[11px] text-[var(--text-muted)]'>
                    {item.display_name} · {item.provider_family}
                  </div>
                </TableCell>
                <TableCell>
                  <Input
                    value={item.public_id}
                    aria-label={`建议公开 ID ${item.upstream_model_id}`}
                    onChange={(event) =>
                      onChangePublicId(
                        item.upstream_model_id,
                        event.target.value
                      )
                    }
                    className='font-mono-tabular h-8 text-[12px]'
                  />
                </TableCell>
                <TableCell className='text-right whitespace-nowrap'>
                  <div className='inline-flex flex-wrap justify-end gap-1'>
                    {item.route_exists ? (
                      <Badge variant='outline'>路由已存在</Badge>
                    ) : item.already_exists ? (
                      <Badge variant='secondary'>模型已存在</Badge>
                    ) : (
                      <Badge variant='success'>新建模型</Badge>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {preview && (
        <div className='flex items-start gap-2.5 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft)] px-4 py-3 text-[12.5px] font-medium text-[var(--brand-on-soft)]'>
          <Info className='mt-0.5 size-4 shrink-0 text-[var(--brand-text)]' />
          <div>
            差异预览：共提交 {preview.summary.total} 项，将新建模型{' '}
            {preview.summary.to_create_models} 个（跳过已有{' '}
            {preview.summary.existing_models} 个），新建路由{' '}
            {preview.summary.to_create_routes} 条（跳过已有{' '}
            {preview.summary.existing_routes} 条）。
          </div>
        </div>
      )}
    </div>
  )
}
