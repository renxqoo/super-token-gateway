import { type Operation } from '@gateway/ai/values'
import { nowLocalInput } from '@gateway/console-ui/lib/datetime'
import { formatCurrencyOptionLabel } from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { EmptyState } from '@gateway/console-ui/page/empty-state'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { type ExecutionMode } from '@gateway/kernel'
import { Calculator, Clock, Play } from 'lucide-react'
import { SIMULATOR_OPERATIONS } from '@/lib/pricing'
import { PricingOrgSelect } from './pricing-org-select'
import { PricingSimulatorResultCard } from './pricing-simulator-result-card'
import { PricingSimulatorUsageFields } from './pricing-simulator-usage-fields'
import {
  buildLocalPresetDateTime,
  SIMULATOR_NONE_VALUE,
  usePricingSimulator,
} from './use-pricing-simulator'

export function PricingSimulatorPanel() {
  const sim = usePricingSimulator()

  return (
    <div className='grid grid-cols-1 items-start gap-6 lg:grid-cols-12'>
      <section className='token-card space-y-4 p-5 lg:col-span-5'>
        <div className='flex items-center justify-between gap-2'>
          <h2 className='text-[15px] font-semibold text-[var(--text-primary)]'>
            试算条件配置
          </h2>
          <span className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
            精确计价引擎
          </span>
        </div>

        <form onSubmit={sim.handleSubmit} className='space-y-4'>
          <div className='grid grid-cols-2 gap-3'>
            <div className='grid min-w-0 gap-1'>
              <Label
                htmlFor='sim-model'
                className='text-[11.5px] font-semibold text-[var(--text-secondary)]'
              >
                试算模型
              </Label>
              <Select
                value={sim.effectiveModel}
                onValueChange={sim.setModelPublicId}
              >
                <SelectTrigger
                  id='sim-model'
                  className='font-mono-tabular w-full min-w-0'
                >
                  <SelectValue placeholder='选择模型' />
                </SelectTrigger>
                <SelectContent>
                  {sim.models.map((item) => (
                    <SelectItem key={item.id} value={item.public_id}>
                      {item.public_id}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className='grid min-w-0 gap-1'>
              <Label
                htmlFor='sim-op'
                className='text-[11.5px] font-semibold text-[var(--text-secondary)]'
              >
                操作类型
              </Label>
              <Select
                value={sim.operation}
                onValueChange={(v) => sim.setOperation(v as Operation)}
              >
                <SelectTrigger id='sim-op' className='w-full min-w-0'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SIMULATOR_OPERATIONS.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className='grid min-w-0 gap-1'>
              <Label
                htmlFor='sim-currency'
                className='text-[11.5px] font-semibold text-[var(--text-secondary)]'
              >
                客户结算币种
              </Label>
              <Select value={sim.currency} onValueChange={sim.setCurrency}>
                <SelectTrigger
                  id='sim-currency'
                  className='font-mono-tabular w-full min-w-0'
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {sim.currencies.map((item) => (
                    <SelectItem key={item.code} value={item.code}>
                      {formatCurrencyOptionLabel(item)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className='grid min-w-0 gap-1'>
              <Label
                htmlFor='sim-exec'
                className='text-[11.5px] font-semibold text-[var(--text-secondary)]'
              >
                执行模式
              </Label>
              <Select
                value={sim.executionMode}
                onValueChange={(v) => sim.setExecutionMode(v as ExecutionMode)}
              >
                <SelectTrigger id='sim-exec' className='w-full min-w-0'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='SYNC'>实时同步 (SYNC)</SelectItem>
                  <SelectItem value='BATCH'>批量异步 (BATCH)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className='space-y-2'>
            <Label
              htmlFor='sim-rated-at'
              className='flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-secondary)]'
            >
              <Clock className='size-3.5 text-[var(--brand-primary)]' />{' '}
              模拟计费时间
            </Label>
            <Input
              id='sim-rated-at'
              type='datetime-local'
              step={1}
              value={sim.ratedAtLocal}
              onChange={(e) => {
                sim.setTimePreset('custom')
                sim.setRatedAtLocal(e.target.value)
              }}
              className='font-mono-tabular text-[12px]'
            />
            <div className='flex flex-wrap items-center gap-1.5'>
              <button
                type='button'
                onClick={() => {
                  sim.setTimePreset('now')
                  sim.setRatedAtLocal(nowLocalInput())
                }}
                className={cn(
                  'rounded-lg border px-2.5 py-1 text-[11.5px] whitespace-nowrap transition-colors',
                  sim.timePreset === 'now'
                    ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] font-semibold text-[var(--brand-on-soft)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-subtle)]'
                )}
              >
                当前时间
              </button>
              <button
                type='button'
                onClick={() => {
                  sim.setTimePreset('peak')
                  sim.setRatedAtLocal(buildLocalPresetDateTime(14, 0))
                }}
                className={cn(
                  'rounded-lg border px-2.5 py-1 text-[11.5px] whitespace-nowrap transition-colors',
                  sim.timePreset === 'peak'
                    ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] font-semibold text-[var(--brand-on-soft)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-subtle)]'
                )}
              >
                白天高峰 14:00
              </button>
              <button
                type='button'
                onClick={() => {
                  sim.setTimePreset('offpeak')
                  sim.setRatedAtLocal(buildLocalPresetDateTime(2, 0))
                }}
                className={cn(
                  'rounded-lg border px-2.5 py-1 text-[11.5px] whitespace-nowrap transition-colors',
                  sim.timePreset === 'offpeak'
                    ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] font-semibold text-[var(--brand-on-soft)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-subtle)]'
                )}
              >
                夜间闲时 02:00
              </button>
            </div>
          </div>

          <div className='grid grid-cols-2 gap-3'>
            <div className='grid min-w-0 gap-1'>
              <Label
                htmlFor='sim-org'
                className='text-[11.5px] font-semibold text-[var(--text-secondary)]'
              >
                模拟组织（可选）
              </Label>
              <PricingOrgSelect
                id='sim-org'
                value={sim.orgId}
                onValueChange={sim.setOrgId}
                emptyValue={SIMULATOR_NONE_VALUE}
                emptyLabel='不指定组织'
                initialOrgs={sim.orgs}
              />
            </div>
            <div className='grid min-w-0 gap-1'>
              <Label
                htmlFor='sim-ch'
                className='text-[11.5px] font-semibold text-[var(--text-secondary)]'
              >
                模拟渠道（可选）
              </Label>
              <Select value={sim.channelId} onValueChange={sim.setChannelId}>
                <SelectTrigger id='sim-ch' className='w-full min-w-0'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={SIMULATOR_NONE_VALUE}>
                    不指定渠道
                  </SelectItem>
                  {sim.channels.map((ch) => (
                    <SelectItem key={ch.id} value={ch.id}>
                      {ch.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <PricingSimulatorUsageFields
            operation={sim.operation}
            modality={sim.modality}
            fields={sim.usageFields}
            onChange={sim.updateUsageField}
            formulaExtrasOpen={sim.formulaExtrasOpen}
            onFormulaExtrasOpenChange={sim.setFormulaExtrasOpen}
          />

          <Button
            type='submit'
            size='lg'
            className='w-full'
            disabled={sim.isPending}
          >
            <Play className='size-4' />
            {sim.isPending ? '试算中…' : '开始试算'}
          </Button>
        </form>
      </section>

      <section className='token-card p-5 lg:col-span-7'>
        {sim.error && (
          <Alert variant='destructive' className='mb-4'>
            <AlertDescription>{sim.error}</AlertDescription>
          </Alert>
        )}

        {sim.result ? (
          <PricingSimulatorResultCard
            result={sim.result}
            registry={sim.registry}
          />
        ) : (
          <EmptyState
            icon={<Calculator className='size-5' />}
            title='试算结果与毛利拆解'
            description='在左侧配置模型、模拟计费时间（支持高峰/闲时一键切换）与模拟用量，点击「开始试算」实时核算客户应收、上游成本、预计毛利与生效调价链路。'
            className='min-h-[540px]'
          />
        )}
      </section>
    </div>
  )
}
