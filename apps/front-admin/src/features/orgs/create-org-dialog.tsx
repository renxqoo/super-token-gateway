import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { orgsApi, usersApi } from '@/api'
import { formatCurrencyOptionLabel } from '@gateway/console-ui/lib/money'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@gateway/console-ui/ui/dialog'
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
import { type SettlementCurrency } from '@gateway/kernel'
import { Building2, User } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminCreateOrgResponse } from '@/api/orgs'
import { describeError } from '@/lib/api-error'
import {
  useCurrencies,
  usePlatformDefaultCurrency,
} from '@/hooks/use-currencies'
import { ActivationLinkDialog } from './activation-link-dialog'
import {
  CreateOrgOwnerSection,
  CustomerKindCard,
  type ActivationMode,
  type CustomerKind,
  type OwnerMode,
} from './create-org-owner-section'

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
    queryFn: () => usersApi.listUsers({ limit: 100, role: 'USER' }),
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
        return orgsApi.createOrg({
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
      return orgsApi.createOrg({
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
    return (
      <ActivationLinkDialog
        organizationName={createdResult.organization.name}
        ownerEmail={createdResult.owner_user?.email ?? ownerEmail}
        activation={createdResult.activation}
        onClose={onClose}
      />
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

          <CreateOrgOwnerSection
            ownerMode={ownerMode}
            activationMode={activationMode}
            ownerUserId={ownerUserId}
            ownerEmail={ownerEmail}
            ownerName={ownerName}
            ownerPassword={ownerPassword}
            users={usersQuery.data?.items ?? []}
            onOwnerModeChange={(mode) => {
              setOwnerModeOverride(mode)
              setError(null)
            }}
            onActivationModeChange={(mode) => {
              setActivationMode(mode)
              setError(null)
            }}
            onOwnerUserIdChange={setOwnerUserId}
            onOwnerEmailChange={setOwnerEmail}
            onOwnerNameChange={setOwnerName}
            onOwnerPasswordChange={setOwnerPassword}
          />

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
                  onChange={(event) => setName(event.target.value)}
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
                  onChange={(event) => setSlug(event.target.value)}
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
                  onChange={(event) => setMaxConcurrency(event.target.value)}
                  className='font-mono-tabular'
                  required
                />
              </div>
              <div className='grid min-w-0 gap-1.5'>
                <Label htmlFor='co-group'>客户组 ID（可选）</Label>
                <Input
                  id='co-group'
                  value={customerGroupId}
                  onChange={(event) => setCustomerGroupId(event.target.value)}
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
