import { FilterToolbar } from '@gateway/console-ui/page/filter-toolbar'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { Switch } from '@gateway/console-ui/ui/switch'
import { Search } from 'lucide-react'
import {
  type UsageMonitorRuleCode,
  type UsageMonitorSeverity,
  type UsageMonitorStatus,
} from '@/api/observability'
import { statusLabel } from '@/lib/status'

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

type UsageMonitorFiltersProps = {
  statusFilter: 'all' | UsageMonitorStatus
  severityFilter: 'all' | UsageMonitorSeverity
  ruleFilter: 'all' | UsageMonitorRuleCode
  orgFilter: string
  orgValid: boolean
  includeInternal: boolean
  onStatusChange: (value: 'all' | UsageMonitorStatus) => void
  onSeverityChange: (value: 'all' | UsageMonitorSeverity) => void
  onRuleChange: (value: 'all' | UsageMonitorRuleCode) => void
  onOrgChange: (value: string) => void
  onIncludeInternalChange: (checked: boolean) => void
}

export function UsageMonitorFilters({
  statusFilter,
  severityFilter,
  ruleFilter,
  orgFilter,
  orgValid,
  includeInternal,
  onStatusChange,
  onSeverityChange,
  onRuleChange,
  onOrgChange,
  onIncludeInternalChange,
}: UsageMonitorFiltersProps) {
  return (
    <FilterToolbar
      rightSlot={
        <div className='flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5'>
          <Switch
            id='um-include-internal'
            checked={includeInternal}
            onCheckedChange={onIncludeInternalChange}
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
        onValueChange={(value) =>
          onStatusChange(value as 'all' | UsageMonitorStatus)
        }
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
              {statusLabel('usageMonitorStatus', st)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select
        value={severityFilter}
        onValueChange={(value) =>
          onSeverityChange(value as 'all' | UsageMonitorSeverity)
        }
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
              {statusLabel('usageMonitorSeverity', sev)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select
        value={ruleFilter}
        onValueChange={(value) =>
          onRuleChange(value as 'all' | UsageMonitorRuleCode)
        }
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
              {statusLabel('usageMonitorRule', code)}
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
          onChange={(event) => onOrgChange(event.target.value)}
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
  )
}
