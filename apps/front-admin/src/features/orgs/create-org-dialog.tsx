import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { toast } from 'sonner'
import { describeError } from '@/lib/api-error'
import { formatCurrencyOptionLabel } from '@/lib/money'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription } from '@/components/ui/alert'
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

export function CreateOrgDialog({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient()
  const { settlementCurrencies } = useCurrencies()
  const [name, setName] = useState('')
  const [slug, setSlug] = useState('')
  const [settlementCurrency, setSettlementCurrency] =
    useState<SettlementCurrency>(settlementCurrencies[0]?.code ?? 'USD')
  const [ownerUserId, setOwnerUserId] = useState('')
  const [ownerEmail, setOwnerEmail] = useState('')
  const [customerGroupId, setCustomerGroupId] = useState('')
  const [maxConcurrency, setMaxConcurrency] = useState('100')
  const [error, setError] = useState<string | null>(null)

  const usersQuery = useQuery({
    queryKey: ['admin-users-for-create-org'],
    queryFn: () => opsApi.listUsers({ limit: 100 }),
  })

  const mutation = useMutation({
    mutationFn: () => {
      if (!name.trim()) throw new Error('请填写企业/团队组织名称')
      const conc = Number(maxConcurrency)
      if (!Number.isInteger(conc) || conc < 1 || conc > 100_000) {
        throw new Error('最大并发须为 1–100,000 整数')
      }
      const chosenUserId = ownerUserId.trim()
      const chosenEmail = ownerEmail.trim().toLowerCase()
      if (!chosenUserId && !chosenEmail) {
        throw new Error('请选择企业所有者用户或填写所有者邮箱')
      }
      return opsApi.createOrg({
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
      toast.success(`企业组织「${data.organization.name}」已开通`)
      void queryClient.invalidateQueries({ queryKey: ['admin-orgs'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>平台主动开通企业组织</DialogTitle>
          <DialogDescription>
            为企业客户创建独立结算的团队组织（TEAM），指定所有者、结算币种、并发额度与专属客户组折扣标识。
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
          <div className='grid gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='co-name'>企业 / 组织名称</Label>
              <Input
                id='co-name'
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder='例如：星辰研发中心'
                required
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='co-slug'>组织 Slug（可选）</Label>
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
            <div className='grid gap-1.5'>
              <Label htmlFor='co-owner-select'>选择已有用户作为所有者</Label>
              <Select
                value={ownerUserId || '__email__'}
                onValueChange={(v) =>
                  setOwnerUserId(v === '__email__' ? '' : v)
                }
              >
                <SelectTrigger id='co-owner-select'>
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
            <div className='grid gap-1.5'>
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

          <div className='grid gap-4 sm:grid-cols-3'>
            <div className='grid gap-1.5'>
              <Label htmlFor='co-currency'>结算币种</Label>
              <Select
                value={settlementCurrency}
                onValueChange={setSettlementCurrency}
              >
                <SelectTrigger id='co-currency'>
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
            <div className='grid gap-1.5'>
              <Label htmlFor='co-group'>客户组 ID（可选）</Label>
              <Input
                id='co-group'
                value={customerGroupId}
                onChange={(e) => setCustomerGroupId(e.target.value)}
                placeholder='例如 vip-enterprise'
                className='font-mono text-xs'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='co-conc'>最大并发数</Label>
              <Input
                id='co-conc'
                type='number'
                value={maxConcurrency}
                onChange={(e) => setMaxConcurrency(e.target.value)}
                required
              />
            </div>
          </div>

          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '开通中…' : '确认开通'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
