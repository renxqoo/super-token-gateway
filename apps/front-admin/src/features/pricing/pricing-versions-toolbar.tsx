import { type CurrencyMeta } from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { FilterToolbar } from '@gateway/console-ui/page/filter-toolbar'
import { Label } from '@gateway/console-ui/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { Switch } from '@gateway/console-ui/ui/switch'
import { type PricingSide } from '@gateway/kernel'
import { type AdminModel } from '@/api/catalog'
import {
  type PriceVersionLifecycleStatus,
  type PricingOperation,
} from '@/api/pricing'
import { OPERATION_OPTIONS } from '@/lib/pricing'

export type PricingQuickViewKey = 'all' | 'negative_margin' | 'formula'
export type PricingScopeViewKey = 'active_scheduled' | 'all_history'

export function PricingVersionsToolbar({
  quickView,
  onQuickViewChange,
  triageCounts,
  scopeView,
  onScopeViewChange,
  statusFilter,
  onStatusFilterChange,
  modelFilter,
  onModelFilterChange,
  sideFilter,
  onSideFilterChange,
  currencyFilter,
  onCurrencyFilterChange,
  operationFilter,
  onOperationFilterChange,
  includeOverrideCards,
  onIncludeOverrideCardsChange,
  models,
  currencies,
}: {
  quickView: PricingQuickViewKey
  onQuickViewChange: (next: PricingQuickViewKey) => void
  triageCounts: { negativeMargin: number; formula: number }
  scopeView: PricingScopeViewKey
  onScopeViewChange: (next: PricingScopeViewKey) => void
  statusFilter: 'all' | PriceVersionLifecycleStatus
  onStatusFilterChange: (next: 'all' | PriceVersionLifecycleStatus) => void
  modelFilter: string
  onModelFilterChange: (next: string) => void
  sideFilter: 'all' | PricingSide
  onSideFilterChange: (next: 'all' | PricingSide) => void
  currencyFilter: string
  onCurrencyFilterChange: (next: string) => void
  operationFilter: 'all' | PricingOperation
  onOperationFilterChange: (next: 'all' | PricingOperation) => void
  includeOverrideCards: boolean
  onIncludeOverrideCardsChange: (next: boolean) => void
  models: readonly AdminModel[]
  currencies: readonly CurrencyMeta[]
}) {
  return (
    <FilterToolbar
      rightSlot={
        <div
          className='flex items-center gap-2'
          role='group'
          aria-label='价卡快捷筛选'
        >
          <button
            type='button'
            aria-pressed={quickView === 'formula'}
            onClick={() =>
              onQuickViewChange(quickView === 'formula' ? 'all' : 'formula')
            }
            className={cn(
              'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12px] whitespace-nowrap transition-colors',
              quickView === 'formula'
                ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] font-semibold text-[var(--brand-on-soft)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)]'
            )}
          >
            <span>公式 DSL</span>
            <span className='font-mono-tabular text-[11px] opacity-80'>
              {triageCounts.formula}
            </span>
          </button>
          <button
            type='button'
            aria-pressed={quickView === 'negative_margin'}
            onClick={() =>
              onQuickViewChange(
                quickView === 'negative_margin' ? 'all' : 'negative_margin'
              )
            }
            className={cn(
              'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12px] whitespace-nowrap transition-colors',
              quickView === 'negative_margin' || triageCounts.negativeMargin > 0
                ? 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] font-semibold text-[var(--status-danger)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)]'
            )}
          >
            <span
              aria-hidden='true'
              className={cn(
                'size-1.5 shrink-0 rounded-full',
                triageCounts.negativeMargin > 0
                  ? 'bg-[var(--status-danger)]'
                  : 'bg-[var(--text-muted)]'
              )}
            />
            <span>负毛利风险</span>
            <span className='font-mono-tabular text-[11px]'>
              {triageCounts.negativeMargin}
            </span>
          </button>
        </div>
      }
    >
      <div
        className='inline-flex h-9 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-0.5'
        role='group'
        aria-label='价目状态视图'
      >
        {(
          [
            { id: 'active_scheduled', label: '生效与预约' },
            { id: 'all_history', label: '全部历史' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type='button'
            aria-pressed={scopeView === item.id}
            onClick={() => {
              onScopeViewChange(item.id)
              if (item.id === 'active_scheduled') onStatusFilterChange('all')
            }}
            className={cn(
              'h-8 rounded-md px-3 text-[12.5px] whitespace-nowrap transition-colors',
              scopeView === item.id
                ? 'bg-[var(--bg-surface)] font-semibold text-[var(--text-primary)] shadow-xs'
                : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            )}
          >
            {item.label}
          </button>
        ))}
      </div>

      {scopeView === 'all_history' && (
        <Select
          value={statusFilter}
          onValueChange={(value) =>
            onStatusFilterChange(value as 'all' | PriceVersionLifecycleStatus)
          }
        >
          <SelectTrigger
            className='w-36 bg-[var(--bg-surface)]'
            aria-label='按生命周期状态筛选'
          >
            <SelectValue placeholder='全部状态' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部状态</SelectItem>
            <SelectItem value='ACTIVE'>生效中</SelectItem>
            <SelectItem value='SCHEDULED'>待生效预约</SelectItem>
            <SelectItem value='SUPERSEDED'>已替代</SelectItem>
            <SelectItem value='RETIRED'>已停用</SelectItem>
            <SelectItem value='CANCELLED'>已撤销</SelectItem>
          </SelectContent>
        </Select>
      )}

      <Select value={modelFilter} onValueChange={onModelFilterChange}>
        <SelectTrigger
          className='w-44 bg-[var(--bg-surface)]'
          aria-label='按模型筛选价目表'
        >
          <SelectValue placeholder='全部模型' />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value='all'>全部模型</SelectItem>
          {models.map((item) => (
            <SelectItem key={item.id} value={item.id}>
              {item.public_id}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select
        value={sideFilter}
        onValueChange={(value) =>
          onSideFilterChange(value as 'all' | PricingSide)
        }
      >
        <SelectTrigger
          className='w-32 bg-[var(--bg-surface)]'
          aria-label='按侧别筛选价目表'
        >
          <SelectValue placeholder='全部侧别' />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value='all'>全部侧别</SelectItem>
          <SelectItem value='CUSTOMER'>客户售价</SelectItem>
          <SelectItem value='SUPPLIER'>供应商成本</SelectItem>
        </SelectContent>
      </Select>

      <Select value={currencyFilter} onValueChange={onCurrencyFilterChange}>
        <SelectTrigger
          className='w-28 bg-[var(--bg-surface)]'
          aria-label='按币种筛选价目表'
        >
          <SelectValue placeholder='全部币种' />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value='all'>全部币种</SelectItem>
          {currencies.map((item) => (
            <SelectItem key={item.code} value={item.code}>
              {item.code} ({item.symbol})
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select
        value={operationFilter}
        onValueChange={(value) =>
          onOperationFilterChange(value as 'all' | PricingOperation)
        }
      >
        <SelectTrigger
          className='w-36 bg-[var(--bg-surface)]'
          aria-label='按操作筛选价目表'
        >
          <SelectValue placeholder='全部操作' />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value='all'>全部操作</SelectItem>
          {OPERATION_OPTIONS.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <div className='mx-1 hidden h-5 w-px bg-[var(--border-subtle)] sm:block' />

      <div className='flex items-center gap-1.5'>
        <Switch
          id='pv-include-override'
          checked={includeOverrideCards}
          onCheckedChange={onIncludeOverrideCardsChange}
        />
        <Label
          htmlFor='pv-include-override'
          className='cursor-pointer text-[12.5px] font-medium whitespace-nowrap text-[var(--text-secondary)]'
        >
          含覆盖专用价卡
        </Label>
      </div>
    </FilterToolbar>
  )
}
