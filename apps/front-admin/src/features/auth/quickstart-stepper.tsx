import { cn } from '@gateway/console-ui/lib/utils'
import { Check } from 'lucide-react'

type QuickstartStepperProps = {
  step1Done: boolean
  step2Done: boolean
  completed: boolean
  step1Subtitle: string
}

export function QuickstartStepper({
  step1Done,
  step2Done,
  completed,
  step1Subtitle,
}: QuickstartStepperProps) {
  return (
    <nav
      aria-label='向导步骤'
      className='token-card flex flex-wrap items-center justify-between gap-4 px-6 py-4'
    >
      <div className='flex items-center gap-3'>
        <span
          className={cn(
            'flex size-7 items-center justify-center rounded-full border text-[12px] font-bold',
            step1Done
              ? 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]'
              : 'border-[var(--brand-primary)] bg-[var(--brand-primary)] text-[var(--text-on-brand)]'
          )}
        >
          {step1Done ? <Check className='size-3.5' /> : '1'}
        </span>
        <div className='flex flex-col'>
          <span className='text-[13px] font-semibold text-[var(--text-primary)]'>
            ① 管理员与结算币种
          </span>
          <span
            className={cn(
              'text-[11.5px]',
              step1Done
                ? 'text-[var(--status-success)]'
                : 'text-[var(--brand-text)]'
            )}
          >
            {step1Subtitle}
          </span>
        </div>
      </div>

      <div
        className={cn(
          'hidden h-px flex-1 md:block',
          step1Done ? 'bg-[var(--brand-border)]' : 'bg-[var(--border-subtle)]'
        )}
      />

      <div className='flex items-center gap-3'>
        <span
          className={cn(
            'font-mono-tabular flex size-7 items-center justify-center rounded-full border text-[12px] font-bold',
            completed
              ? 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]'
              : step1Done
                ? 'border-[var(--brand-primary)] bg-[var(--brand-primary)] text-[var(--text-on-brand)]'
                : 'border-[var(--border-strong)] bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)]'
          )}
        >
          {completed ? <Check className='size-3.5' /> : '2'}
        </span>
        <div className='flex flex-col'>
          <span
            className={cn(
              'text-[13px] font-semibold',
              !completed && step1Done
                ? 'text-[var(--brand-on-soft)]'
                : 'text-[var(--text-primary)]'
            )}
          >
            ② 上游供应商与加密密钥
          </span>
          <span
            className={cn(
              'text-[11.5px]',
              completed
                ? 'text-[var(--status-success)]'
                : step1Done
                  ? 'text-[var(--brand-text)]'
                  : 'text-[var(--text-muted)]'
            )}
          >
            {completed ? '已加密存储' : '当前步骤 · 选择预设模板'}
          </span>
        </div>
      </div>

      <div
        className={cn(
          'hidden h-px flex-1 md:block',
          step2Done ? 'bg-[var(--brand-border)]' : 'bg-[var(--border-subtle)]'
        )}
      />

      <div className='flex items-center gap-3'>
        <span
          className={cn(
            'font-mono-tabular flex size-7 items-center justify-center rounded-full border text-[12px] font-bold',
            completed
              ? 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]'
              : step2Done
                ? 'border-[var(--brand-primary)] bg-[var(--brand-primary)] text-[var(--text-on-brand)]'
                : 'border-[var(--border-strong)] bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)]'
          )}
        >
          {completed ? <Check className='size-3.5' /> : '3'}
        </span>
        <div className='flex flex-col'>
          <span className='text-[13px] font-semibold text-[var(--text-primary)]'>
            ③ 首个模型与定价
          </span>
          <span className='text-[11.5px] text-[var(--text-muted)]'>
            自动签发测试密钥
          </span>
        </div>
      </div>
    </nav>
  )
}
