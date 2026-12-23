import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { Copy, MailCheck } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminCreateOrgResponse } from '@/api/ops'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { formatCurrencyOptionLabel } from '@/lib/money'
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
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'

type CustomerKind = 'TEAM' | 'PERSONAL'
type OwnerMode = 'NEW_USER' | 'EXISTING_USER'
type ActivationMode = 'EMAIL_LINK' | 'SET_PASSWORD'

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
        <DialogContent className='overflow-hidden sm:max-w-lg'>
          <DialogHeader className='min-w-0'>
            <DialogTitle className='flex items-center gap-2'>
              <MailCheck className='size-4 shrink-0 text-primary' />
              客户已创建，激活链接已入队发送
            </DialogTitle>
            <DialogDescription className='break-words'>
              已为「{createdResult.organization.name}」创建账号（
              {createdResult.owner_user?.email ?? ownerEmail}
              ），并入队激活邮件。客户点击链接后即可自主设置密码并完成邮箱激活。
            </DialogDescription>
          </DialogHeader>
          <Alert className='min-w-0 overflow-hidden'>
            <AlertTitle>一次性激活链接（72 小时有效）</AlertTitle>
            <AlertDescription className='mt-2 min-w-0 space-y-2 text-xs'>
              <p>
                若平台尚未配置
                SMTP，可直接复制下方链接发送给客户；关闭弹窗后将无法再次查看明文链接。
              </p>
              <div className='flex w-full min-w-0 items-start gap-2 rounded-md border bg-muted/40 px-2.5 py-2'>
                <code className='min-w-0 flex-1 font-mono text-xs break-all select-all'>
                  {activationUrl}
                </code>
                <Button
                  type='button'
                  size='icon'
                  variant='ghost'
                  className='size-6 shrink-0'
                  aria-label={`复制 ${activationUrl}`}
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(activationUrl)
                      .then(() => toast.success('激活链接已复制'))
                      .catch(() => toast.error('复制失败，请手动选择文本复制'))
                  }}
                >
                  <Copy className='size-3.5' />
                </Button>
              </div>
              <div className='text-muted-foreground'>
                过期时间：{formatDateTime(createdResult.activation.expires_at)}
              </div>
            </AlertDescription>
          </Alert>
          <DialogFooter>
            <Button onClick={onClose}>完成</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='max-h-[90vh] overflow-y-auto sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>新增客户</DialogTitle>
          <DialogDescription>
            创建独立的个人客户或组织客户账户，支持发送邮箱激活链接或绑定已有外部用户。
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='space-y-4'
        >
          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <div className='space-y-2'>
            <Label>客户类型</Label>
            <Tabs
              value={kind}
              onValueChange={(v) => handleKindChange(v as CustomerKind)}
            >
              <TabsList className='grid w-full grid-cols-2'>
                <TabsTrigger value='TEAM'>组织客户（TEAM）</TabsTrigger>
                <TabsTrigger value='PERSONAL'>个人客户（PERSONAL）</TabsTrigger>
              </TabsList>
            </Tabs>
            <p className='text-xs text-muted-foreground'>
              {kind === 'TEAM'
                ? '支持多人协作、组织成员子配额分配与独立组织钱包结算。'
                : '单人专属独立钱包与计费账户；每个登录账号最多绑定 1 个个人客户账户。'}
            </p>
          </div>

          <div className='space-y-2'>
            <Label>归属登录账号</Label>
            <Tabs
              value={ownerMode}
              onValueChange={(v) => {
                setOwnerModeOverride(v as OwnerMode)
                setError(null)
              }}
            >
              <TabsList className='grid w-full grid-cols-2'>
                <TabsTrigger value='NEW_USER'>新建登录账号</TabsTrigger>
                <TabsTrigger value='EXISTING_USER'>绑定已有用户</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>

          {ownerMode === 'NEW_USER' ? (
            <div className='space-y-3 rounded-md border bg-muted/20 p-3'>
              <div className='space-y-1.5'>
                <Label>账号激活方式</Label>
                <Tabs
                  value={activationMode}
                  onValueChange={(v) => {
                    setActivationMode(v as ActivationMode)
                    setError(null)
                  }}
                >
                  <TabsList className='grid w-full grid-cols-2'>
                    <TabsTrigger value='EMAIL_LINK'>
                      邮箱发送激活链接
                    </TabsTrigger>
                    <TabsTrigger value='SET_PASSWORD'>
                      手动设置初始密码
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>
              <div className='grid gap-3 sm:grid-cols-2'>
                <div className='grid gap-1.5'>
                  <Label htmlFor='co-new-email'>登录邮箱</Label>
                  <Input
                    id='co-new-email'
                    type='email'
                    value={ownerEmail}
                    onChange={(e) => setOwnerEmail(e.target.value)}
                    placeholder='customer@example.com'
                    required
                  />
                </div>
                <div className='grid gap-1.5'>
                  <Label htmlFor='co-new-owner-name'>联系人姓名（可选）</Label>
                  <Input
                    id='co-new-owner-name'
                    value={ownerName}
                    onChange={(e) => setOwnerName(e.target.value)}
                    placeholder='留空取邮箱前缀'
                  />
                </div>
                {activationMode === 'SET_PASSWORD' ? (
                  <div className='grid gap-1.5 sm:col-span-2'>
                    <Label htmlFor='co-new-password'>初始登录密码</Label>
                    <Input
                      id='co-new-password'
                      type='password'
                      value={ownerPassword}
                      onChange={(e) => setOwnerPassword(e.target.value)}
                      placeholder='至少 8 位'
                      minLength={8}
                      required
                    />
                  </div>
                ) : (
                  <p className='text-xs text-muted-foreground sm:col-span-2'>
                    系统将发送一次性激活链接至该邮箱（72
                    小时有效），客户点击后自行设置密码并激活账号。
                  </p>
                )}
              </div>
            </div>
          ) : (
            <div className='grid gap-4 sm:grid-cols-2'>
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

          <div className='grid gap-4 sm:grid-cols-2'>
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
                className='font-mono text-xs'
              />
            </div>
          </div>

          <div className='grid gap-4 sm:grid-cols-2'>
            <div className='grid min-w-0 gap-1.5'>
              <Label htmlFor='co-currency'>结算币种</Label>
              <Select
                value={settlementCurrency}
                onValueChange={setCurrencyOverride}
              >
                <SelectTrigger id='co-currency' className='w-full'>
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
                required
              />
            </div>
            <div className='grid min-w-0 gap-1.5 sm:col-span-2'>
              <Label htmlFor='co-group'>客户组 ID（可选）</Label>
              <Input
                id='co-group'
                value={customerGroupId}
                onChange={(e) => setCustomerGroupId(e.target.value)}
                placeholder='例如 vip-enterprise'
                className='font-mono text-xs'
              />
            </div>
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
