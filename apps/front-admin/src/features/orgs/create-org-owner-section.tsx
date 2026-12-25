import { PasswordInput } from '@gateway/console-ui/form/password-input'
import { cn } from '@gateway/console-ui/lib/utils'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { type AdminUser } from '@/stores/auth-store'

export type CustomerKind = 'TEAM' | 'PERSONAL'
export type OwnerMode = 'NEW_USER' | 'EXISTING_USER'
export type ActivationMode = 'EMAIL_LINK' | 'SET_PASSWORD'

export function CustomerKindCard({
  selected,
  title,
  description,
  icon,
  onSelect,
}: {
  selected: boolean
  title: string
  description: string
  icon: React.ReactNode
  onSelect: () => void
}) {
  return (
    <button
      type='button'
      role='radio'
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        'group flex w-full items-start gap-3 rounded-xl border p-3 text-start transition-all outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]/30',
        selected
          ? 'border-[var(--brand-primary)] bg-[var(--brand-soft)] shadow-xs'
          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-subtle)]'
      )}
    >
      <span
        className={cn(
          'mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors',
          selected
            ? 'bg-[var(--brand-primary)] text-[var(--text-on-brand)]'
            : 'bg-[var(--bg-surface-muted)] text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]'
        )}
        aria-hidden='true'
      >
        {icon}
      </span>
      <span className='min-w-0 flex-1'>
        <span className='flex items-center justify-between gap-2'>
          <span
            className={cn(
              'text-[13.5px] leading-snug font-semibold',
              selected
                ? 'text-[var(--brand-on-soft)]'
                : 'text-[var(--text-primary)]'
            )}
          >
            {title}
          </span>
          <span
            className={cn(
              'flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors',
              selected
                ? 'border-[var(--brand-primary)] bg-[var(--bg-surface)]'
                : 'border-[var(--border-strong)] bg-[var(--bg-surface)]'
            )}
            aria-hidden='true'
          >
            {selected && (
              <span className='size-2 rounded-full bg-[var(--brand-primary)]' />
            )}
          </span>
        </span>
        <span className='mt-0.5 block text-[11.5px] leading-relaxed text-[var(--text-muted)]'>
          {description}
        </span>
      </span>
    </button>
  )
}

function InlineRadioOption({
  checked,
  label,
  onSelect,
}: {
  checked: boolean
  label: string
  onSelect: () => void
}) {
  return (
    <button
      type='button'
      role='radio'
      aria-checked={checked}
      onClick={onSelect}
      className={cn(
        'inline-flex items-center gap-2 rounded-md py-0.5 text-[12.5px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]/30',
        checked
          ? 'font-medium text-[var(--text-primary)]'
          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
      )}
    >
      <span
        className={cn(
          'flex size-3.5 shrink-0 items-center justify-center rounded-full border transition-colors',
          checked
            ? 'border-[var(--brand-primary)] bg-[var(--bg-surface)]'
            : 'border-[var(--border-strong)] bg-[var(--bg-surface)]'
        )}
        aria-hidden='true'
      >
        {checked && (
          <span className='size-1.5 rounded-full bg-[var(--brand-primary)]' />
        )}
      </span>
      <span>{label}</span>
    </button>
  )
}

type CreateOrgOwnerSectionProps = {
  ownerMode: OwnerMode
  activationMode: ActivationMode
  ownerUserId: string
  ownerEmail: string
  ownerName: string
  ownerPassword: string
  users: readonly AdminUser[]
  onOwnerModeChange: (mode: OwnerMode) => void
  onActivationModeChange: (mode: ActivationMode) => void
  onOwnerUserIdChange: (value: string) => void
  onOwnerEmailChange: (value: string) => void
  onOwnerNameChange: (value: string) => void
  onOwnerPasswordChange: (value: string) => void
}

export function CreateOrgOwnerSection({
  ownerMode,
  activationMode,
  ownerUserId,
  ownerEmail,
  ownerName,
  ownerPassword,
  users,
  onOwnerModeChange,
  onActivationModeChange,
  onOwnerUserIdChange,
  onOwnerEmailChange,
  onOwnerNameChange,
  onOwnerPasswordChange,
}: CreateOrgOwnerSectionProps) {
  return (
    <div className='space-y-2'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <span className='text-[12.5px] font-semibold text-[var(--text-primary)]'>
          归属登录账号
        </span>
        <div
          role='tablist'
          aria-label='归属登录账号'
          className='inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-0.5'
        >
          <button
            type='button'
            role='tab'
            aria-selected={ownerMode === 'NEW_USER'}
            onClick={() => onOwnerModeChange('NEW_USER')}
            className={cn(
              'h-7 rounded-md px-2.5 text-[12px] transition-all',
              ownerMode === 'NEW_USER'
                ? 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--brand-text)] shadow-xs'
                : 'border border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            )}
          >
            新建账号
          </button>
          <button
            type='button'
            role='tab'
            aria-selected={ownerMode === 'EXISTING_USER'}
            onClick={() => onOwnerModeChange('EXISTING_USER')}
            className={cn(
              'h-7 rounded-md px-2.5 text-[12px] transition-all',
              ownerMode === 'EXISTING_USER'
                ? 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--brand-text)] shadow-xs'
                : 'border border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            )}
          >
            绑定已有用户
          </button>
        </div>
      </div>

      {ownerMode === 'NEW_USER' ? (
        <div className='token-well space-y-3.5 p-4'>
          <div className='grid gap-3.5 sm:grid-cols-2'>
            <div className='grid min-w-0 gap-1.5'>
              <Label htmlFor='co-new-email'>登录邮箱</Label>
              <Input
                id='co-new-email'
                type='email'
                autoComplete='off'
                value={ownerEmail}
                onChange={(event) => onOwnerEmailChange(event.target.value)}
                placeholder='customer@example.com'
                required
              />
            </div>
            <div className='grid min-w-0 gap-1.5'>
              <Label htmlFor='co-new-owner-name'>联系人姓名（可选）</Label>
              <Input
                id='co-new-owner-name'
                autoComplete='off'
                value={ownerName}
                onChange={(event) => onOwnerNameChange(event.target.value)}
                placeholder='留空取邮箱前缀'
              />
            </div>
          </div>

          <div className='space-y-2.5 border-t border-[var(--border-subtle)]/80 pt-3'>
            <div className='flex flex-wrap items-center gap-x-5 gap-y-2'>
              <span className='text-[12px] font-medium text-[var(--text-muted)]'>
                激活方式
              </span>
              <div
                role='radiogroup'
                aria-label='账号激活方式'
                className='flex flex-wrap items-center gap-x-5 gap-y-1.5'
              >
                <InlineRadioOption
                  checked={activationMode === 'EMAIL_LINK'}
                  label='邮箱发送激活链接'
                  onSelect={() => onActivationModeChange('EMAIL_LINK')}
                />
                <InlineRadioOption
                  checked={activationMode === 'SET_PASSWORD'}
                  label='手动设置初始密码'
                  onSelect={() => onActivationModeChange('SET_PASSWORD')}
                />
              </div>
            </div>
            {activationMode === 'SET_PASSWORD' ? (
              <div className='grid min-w-0 gap-1.5'>
                <Label htmlFor='co-new-password'>初始登录密码</Label>
                <PasswordInput
                  id='co-new-password'
                  autoComplete='new-password'
                  value={ownerPassword}
                  onChange={(event) =>
                    onOwnerPasswordChange(event.target.value)
                  }
                  placeholder='至少 8 位字符'
                  minLength={8}
                  spellCheck={false}
                  required
                />
              </div>
            ) : (
              <p className='text-[12px] leading-relaxed text-[var(--text-muted)]'>
                将向该邮箱发送一次性激活链接（72
                小时有效），客户点击后自行设置密码并激活账号。
              </p>
            )}
          </div>
        </div>
      ) : (
        <div className='token-well grid gap-3.5 p-4 sm:grid-cols-2'>
          <div className='grid min-w-0 gap-1.5'>
            <Label htmlFor='co-owner-select'>选择已有外部用户</Label>
            <Select
              value={ownerUserId || '__email__'}
              onValueChange={(value) =>
                onOwnerUserIdChange(value === '__email__' ? '' : value)
              }
            >
              <SelectTrigger id='co-owner-select' className='w-full'>
                <SelectValue placeholder='选择已有用户' />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='__email__'>按邮箱手动输入…</SelectItem>
                {users.map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    {u.name ? `${u.name} (${u.email})` : u.email}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className='grid min-w-0 gap-1.5'>
            <Label htmlFor='co-owner-email'>或输入已注册邮箱</Label>
            <Input
              id='co-owner-email'
              type='email'
              disabled={Boolean(ownerUserId)}
              value={ownerEmail}
              onChange={(event) => onOwnerEmailChange(event.target.value)}
              placeholder='owner@company.com'
            />
          </div>
        </div>
      )}
    </div>
  )
}
