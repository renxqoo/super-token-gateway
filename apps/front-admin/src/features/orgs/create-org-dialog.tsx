import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { Building2, Copy, MailCheck, User } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminCreateOrgResponse } from '@/api/ops'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { formatCurrencyOptionLabel } from '@/lib/money'
import { cn } from '@/lib/utils'
import {
  useCurrencies,
  usePlatformDefaultCurrency,
} from '@/hooks/use-currencies'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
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
import { PasswordInput } from '@/components/password-input'

type CustomerKind = 'TEAM' | 'PERSONAL'
type OwnerMode = 'NEW_USER' | 'EXISTING_USER'
type ActivationMode = 'EMAIL_LINK' | 'SET_PASSWORD'

function CustomerKindCard({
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

export function CreateOrgDialog({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient()
  const { settlementCurrencies } = useCurrencies()
  const platformDefaultCurrency = usePlatformDefaultCurrency(
    settlementCurrencies[0]?.code ?? 'USD'
  )
  const [kind, setKind] = useState<CustomerKind>('TEAM')
  const [ownerModeOverride, setOwnerModeOverride] = useState<OwnerMode | null>(
    null
  )
  const [activationMode, setActivationMode] =
    useState<ActivationMode>('EMAIL_LINK')
  const [name, setName] = useState('')
  const [slug, setSlug] = useState('')
  const [currencyOverride, setCurrencyOverride] =
    useState<SettlementCurrency | null>(null)
  const [ownerUserId, setOwnerUserId] = useState('')
  const [ownerEmail, setOwnerEmail] = useState('')
  const [ownerName, setOwnerName] = useState('')
  const [ownerPassword, setOwnerPassword] = useState('')
  const [customerGroupId, setCustomerGroupId] = useState('')
  const [maxConcurrency, setMaxConcurrency] = useState('100')
  const [allowMemberKeyCreation, setAllowMemberKeyCreation] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [createdResult, setCreatedResult] =
    useState<AdminCreateOrgResponse | null>(null)

  const usersQuery = useQuery({
    queryKey: ['admin-users-for-create-org'],
    queryFn: () => opsApi.listUsers({ limit: 100, role: 'USER' }),
  })
  const hasExternalUsers = (usersQuery.data?.items.length ?? 0) > 0
  const ownerMode: OwnerMode =
    ownerModeOverride ??
    (usersQuery.isSuccess && !hasExternalUsers ? 'NEW_USER' : 'EXISTING_USER')
  const settlementCurrency: SettlementCurrency =
    currencyOverride ??
    (settlementCurrencies.some((c) => c.code === platformDefaultCurrency)
      ? platformDefaultCurrency
      : (settlementCurrencies[0]?.code ?? 'USD'))

  function handleKindChange(nextKind: CustomerKind) {
    setKind(nextKind)
    setError(null)
    if (nextKind === 'PERSONAL') {
      setOwnerModeOverride('NEW_USER')
      setOwnerUserId('')
      setMaxConcurrency('20')
    } else {
      setMaxConcurrency('100')
    }
  }

  const mutation = useMutation({
    mutationFn: () => {
      if (!name.trim()) {
        throw new Error(
          kind === 'PERSONAL' ? '请填写个人客户名称' : '请填写组织客户名称'
        )
      }
      const conc = Number(maxConcurrency)
      if (!Number.isInteger(conc) || conc < 1 || conc > 100_000) {
        throw new Error('最大并发须为 1–100,000 整数')
      }

      if (ownerMode === 'NEW_USER') {
        const email = ownerEmail.trim().toLowerCase()
        if (!email) throw new Error('请填写客户登录邮箱')
        if (activationMode === 'SET_PASSWORD' && ownerPassword.length < 8) {
          throw new Error('登录密码长度至少为 8 位')
        }
        return opsApi.createOrg({
          kind,
          name: name.trim(),
          ...(slug.trim() ? { slug: slug.trim().toLowerCase() } : {}),
          settlement_currency: settlementCurrency,
          owner_email: email,
          ...(ownerName.trim() ? { owner_name: ownerName.trim() } : {}),
          ...(activationMode === 'EMAIL_LINK'
            ? { send_activation_email: true }
            : { owner_password: ownerPassword }),
          ...(customerGroupId.trim()
            ? { customer_group_id: customerGroupId.trim() }
            : {}),
          ...(kind === 'TEAM'
            ? { allow_member_key_creation: allowMemberKeyCreation }
            : {}),
          max_concurrency: conc,
        })
      }

      const chosenUserId = ownerUserId.trim()
      const chosenEmail = ownerEmail.trim().toLowerCase()
      if (!chosenUserId && !chosenEmail) {
        throw new Error('请选择已有外部用户或填写已注册邮箱')
      }
      return opsApi.createOrg({
        kind,
        name: name.trim(),
        ...(slug.trim() ? { slug: slug.trim().toLowerCase() } : {}),
        settlement_currency: settlementCurrency,
        ...(chosenUserId
          ? { owner_user_id: chosenUserId }
          : { owner_email: chosenEmail }),
        ...(customerGroupId.trim()
          ? { customer_group_id: customerGroupId.trim() }
          : {}),
        ...(kind === 'TEAM'
          ? { allow_member_key_creation: allowMemberKeyCreation }
          : {}),
        max_concurrency: conc,
      })
    },
    onSuccess: ({ data }) => {
      const label =
        data.organization.kind === 'PERSONAL' ? '个人客户' : '组织客户'
      toast.success(`${label}「${data.organization.name}」已创建`)
      void queryClient.invalidateQueries({ queryKey: ['admin-orgs'] })
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] })
      void queryClient.invalidateQueries({
        queryKey: ['admin-users-for-create-org'],
      })
      if (data.activation) {
        setCreatedResult(data)
      } else {
        onClose()
      }
    },
    onError: (err) => setError(describeError(err).message),
  })

  if (createdResult?.activation) {
    const activationUrl = createdResult.activation.activation_url
    return (
      <Dialog open onOpenChange={(next) => !next && onClose()}>
        <DialogContent className='overflow-hidden sm:max-w-[560px]'>
          <DialogHeader className='min-w-0'>
            <DialogTitle className='flex items-center gap-2'>
              <MailCheck
                className='size-4 shrink-0 text-[var(--brand-primary)]'
                aria-hidden='true'
              />
              <span>客户已创建，激活链接已入队发送</span>
            </DialogTitle>
            <DialogDescription className='break-words'>
              已为「{createdResult.organization.name}」创建账号（
              {createdResult.owner_user?.email ?? ownerEmail}
              ），并入队激活邮件。客户点击链接后即可自主设置密码并完成邮箱激活。
            </DialogDescription>
          </DialogHeader>
          <div className='min-w-0 space-y-3 overflow-hidden'>
            <Alert className='min-w-0 overflow-hidden border-[var(--status-info-border)] bg-[var(--status-info-bg)] text-[var(--status-info)]'>
              <AlertTitle className='text-[13px] font-semibold'>
                一次性激活链接（72 小时有效）
              </AlertTitle>
              <AlertDescription className='mt-2 min-w-0 space-y-2.5 text-[12px] text-[var(--text-secondary)]'>
                <p>
                  若平台尚未配置
                  SMTP，可直接复制下方链接发送给客户；关闭弹窗后将无法再次查看明文链接。
                </p>
                <div className='flex w-full min-w-0 items-start gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5'>
                  <code className='font-mono-tabular min-w-0 flex-1 text-[12px] leading-relaxed break-all text-[var(--text-primary)] select-all'>
                    {activationUrl}
                  </code>
                  <Button
                    type='button'
                    size='icon'
                    variant='outline'
                    className='size-7 shrink-0'
                    aria-label={`复制 ${activationUrl}`}
                    onClick={() => {
                      void navigator.clipboard
                        .writeText(activationUrl)
                        .then(() => toast.success('激活链接已复制'))
                        .catch(() =>
                          toast.error('复制失败，请手动选择文本复制')
                        )
                    }}
                  >
                    <Copy className='size-3.5' aria-hidden='true' />
                  </Button>
                </div>
                <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                  过期时间：
                  {formatDateTime(createdResult.activation.expires_at)}
                </div>
              </AlertDescription>
            </Alert>
          </div>
          <DialogFooter>
            <Button onClick={onClose}>完成</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='max-h-[90svh] overflow-y-auto overscroll-contain sm:max-w-[600px]'>
        <DialogHeader>
          <DialogTitle>新增客户</DialogTitle>
          <DialogDescription>
            创建独立的个人或组织客户账户，配置归属账号与结算策略。
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='space-y-5'
        >
          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <div className='space-y-2'>
            <span className='block text-[12.5px] font-semibold text-[var(--text-primary)]'>
              客户类型
            </span>
            <div
              role='radiogroup'
              aria-label='客户类型'
              className='grid gap-2.5 sm:grid-cols-2'
            >
              <CustomerKindCard
                selected={kind === 'TEAM'}
                title='组织客户'
                description='多人协作、成员子配额与独立钱包'
                icon={<Building2 className='size-4' />}
                onSelect={() => handleKindChange('TEAM')}
              />
              <CustomerKindCard
                selected={kind === 'PERSONAL'}
                title='个人客户'
                description='单人独立钱包，每账号限 1 个'
                icon={<User className='size-4' />}
                onSelect={() => handleKindChange('PERSONAL')}
              />
            </div>
          </div>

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
                  onClick={() => {
                    setOwnerModeOverride('NEW_USER')
                    setError(null)
                  }}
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
                  onClick={() => {
                    setOwnerModeOverride('EXISTING_USER')
                    setError(null)
                  }}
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
                      onChange={(e) => setOwnerEmail(e.target.value)}
                      placeholder='customer@example.com'
                      required
                    />
                  </div>
                  <div className='grid min-w-0 gap-1.5'>
                    <Label htmlFor='co-new-owner-name'>
                      联系人姓名（可选）
                    </Label>
                    <Input
                      id='co-new-owner-name'
                      autoComplete='off'
                      value={ownerName}
                      onChange={(e) => setOwnerName(e.target.value)}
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
                        onSelect={() => {
                          setActivationMode('EMAIL_LINK')
                          setError(null)
                        }}
                      />
                      <InlineRadioOption
                        checked={activationMode === 'SET_PASSWORD'}
                        label='手动设置初始密码'
                        onSelect={() => {
                          setActivationMode('SET_PASSWORD')
                          setError(null)
                        }}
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
                        onChange={(e) => setOwnerPassword(e.target.value)}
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
                    onValueChange={(v) =>
                      setOwnerUserId(v === '__email__' ? '' : v)
                    }
                  >
                    <SelectTrigger id='co-owner-select' className='w-full'>
                      <SelectValue placeholder='选择已有用户' />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value='__email__'>按邮箱手动输入…</SelectItem>
                      {(usersQuery.data?.items ?? []).map((u) => (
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
                    onChange={(e) => setOwnerEmail(e.target.value)}
                    placeholder='owner@company.com'
                  />
                </div>
              </div>
            )}
          </div>

          <div className='space-y-3'>
            <span className='block text-[12.5px] font-semibold text-[var(--text-primary)]'>
              账户与计费配置
            </span>
            <div className='grid gap-3.5 sm:grid-cols-2'>
              <div className='grid min-w-0 gap-1.5'>
                <Label htmlFor='co-name'>
                  {kind === 'PERSONAL' ? '个人客户名称' : '组织客户名称'}
                </Label>
                <Input
                  id='co-name'
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={
                    kind === 'PERSONAL'
                      ? '例如：张三的个人账户'
                      : '例如：星辰研发中心'
                  }
                  required
                />
              </div>
              <div className='grid min-w-0 gap-1.5'>
                <Label htmlFor='co-slug'>客户 Slug（可选）</Label>
                <Input
                  id='co-slug'
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  placeholder='留空自动生成'
                  className='font-mono-tabular'
                />
              </div>
            </div>

            <div className='grid items-start gap-3.5 sm:grid-cols-[1.45fr_0.75fr_1fr]'>
              <div className='grid min-w-0 gap-1.5'>
                <Label htmlFor='co-currency'>结算币种</Label>
                <Select
                  value={settlementCurrency}
                  onValueChange={setCurrencyOverride}
                >
                  <SelectTrigger id='co-currency' className='w-full min-w-0'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {settlementCurrencies.map((item) => (
                      <SelectItem key={item.code} value={item.code}>
                        {formatCurrencyOptionLabel(item)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className='grid min-w-0 gap-1.5'>
                <Label htmlFor='co-conc'>最大并发数</Label>
                <Input
                  id='co-conc'
                  type='number'
                  value={maxConcurrency}
                  onChange={(e) => setMaxConcurrency(e.target.value)}
                  className='font-mono-tabular'
                  required
                />
              </div>
              <div className='grid min-w-0 gap-1.5'>
                <Label htmlFor='co-group'>客户组 ID（可选）</Label>
                <Input
                  id='co-group'
                  value={customerGroupId}
                  onChange={(e) => setCustomerGroupId(e.target.value)}
                  placeholder='例如 vip-org'
                  className='font-mono-tabular'
                />
              </div>
            </div>

            {kind === 'TEAM' && (
              <div className='token-well flex items-center justify-between gap-3 px-3.5 py-2.5'>
                <div className='space-y-0.5'>
                  <Label htmlFor='co-allow-member-key'>
                    允许普通成员自主创建 API Key
                  </Label>
                  <p className='text-[12px] text-[var(--text-muted)]'>
                    关闭后仅组织 OWNER 与 ADMIN 可创建新 API Key。
                  </p>
                </div>
                <Switch
                  id='co-allow-member-key'
                  checked={allowMemberKeyCreation}
                  onCheckedChange={setAllowMemberKeyCreation}
                />
              </div>
            )}
          </div>

          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending
                ? '创建中…'
                : kind === 'PERSONAL'
                  ? '创建个人客户'
                  : '创建组织客户'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
