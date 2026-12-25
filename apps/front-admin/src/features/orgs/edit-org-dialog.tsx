import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { orgsApi } from '@/api'
import {
  atomsToDecimal,
  currencyUnitLabel,
  decimalToAtoms,
  formatCurrencyOptionLabel,
  isValidCurrencyAmount,
} from '@gateway/console-ui/lib/money'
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
import { toast } from 'sonner'
import { type AdminOrg } from '@/api/orgs'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'

export function EditOrgDialog({
  org,
  onClose,
}: {
  org: AdminOrg
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { settlementCurrencies, currencies, registry } = useCurrencies()
  const [name, setName] = useState(org.name)
  const [settlementCurrency, setSettlementCurrency] = useState(
    org.settlement_currency
  )
  const [customerGroupId, setCustomerGroupId] = useState(
    org.customer_group_id ?? ''
  )
  const [minBalance, setMinBalance] = useState(
    atomsToDecimal(org.min_balance_atoms, org.settlement_currency, { registry })
  )
  const [maxConcurrency, setMaxConcurrency] = useState(
    String(org.max_concurrency)
  )
  const [allowMemberKeyCreation, setAllowMemberKeyCreation] = useState(
    org.allow_member_key_creation !== false
  )
  const [disabled, setDisabled] = useState(org.disabled)
  const [error, setError] = useState<string | null>(null)

  const currencyOptions = useMemo(() => {
    const hasCurrent = settlementCurrencies.some(
      (item) => item.code === org.settlement_currency
    )
    if (hasCurrent) return settlementCurrencies
    const currentMeta = currencies.find(
      (item) => item.code === org.settlement_currency
    )
    return currentMeta
      ? [currentMeta, ...settlementCurrencies]
      : settlementCurrencies
  }, [settlementCurrencies, currencies, org.settlement_currency])

  const mutation = useMutation({
    mutationFn: () => {
      if (!name.trim()) throw new Error('请填写组织名称')
      if (
        !isValidCurrencyAmount(minBalance, settlementCurrency, {
          allowZero: true,
          allowNegative: true,
          registry,
        })
      ) {
        throw new Error(`最低余额阈值格式无效（${settlementCurrency}）`)
      }
      const conc = Number(maxConcurrency)
      if (!Number.isInteger(conc) || conc < 1 || conc > 100_000) {
        throw new Error('最大并发须为 1–100,000 整数')
      }
      const trimmedGroup = customerGroupId.trim()
      return orgsApi.updateOrg(org.id, {
        name: name.trim(),
        ...(settlementCurrency !== org.settlement_currency
          ? { settlement_currency: settlementCurrency }
          : {}),
        customer_group_id: trimmedGroup ? trimmedGroup : null,
        min_balance_atoms: decimalToAtoms(minBalance, settlementCurrency, {
          allowZero: true,
          allowNegative: true,
          registry,
        }),
        max_concurrency: conc,
        ...(org.kind === 'TEAM'
          ? { allow_member_key_creation: allowMemberKeyCreation }
          : {}),
        disabled,
      })
    },
    onSuccess: () => {
      toast.success(
        org.kind === 'PERSONAL' ? '个人账户配置已更新' : '组织配置已更新'
      )
      void queryClient.invalidateQueries({ queryKey: ['admin-orgs'] })
      void queryClient.invalidateQueries({
        queryKey: ['admin-org-detail', org.id],
      })
      void queryClient.invalidateQueries({ queryKey: ['admin-action-items'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  const entityLabel = org.kind === 'PERSONAL' ? '个人账户' : '组织'

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-[560px]'>
        <DialogHeader>
          <DialogTitle>
            编辑{entityLabel}：{org.name}
          </DialogTitle>
          <DialogDescription>
            零流水{entityLabel}支持切换结算币种；已产生账务流水的{entityLabel}
            将锁定结算币种（返回 409 currency_locked）。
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
              <Label htmlFor='eo-name'>
                {org.kind === 'PERSONAL' ? '账户名称' : '组织名称'}
              </Label>
              <Input
                id='eo-name'
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='eo-currency'>结算币种</Label>
              <Select
                value={settlementCurrency}
                onValueChange={setSettlementCurrency}
              >
                <SelectTrigger id='eo-currency' className='w-full'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {currencyOptions.map((item) => (
                    <SelectItem key={item.code} value={item.code}>
                      {formatCurrencyOptionLabel(item)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className='grid gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='eo-min'>
                最低余额阈值（{currencyUnitLabel(settlementCurrency, registry)}
                ）
              </Label>
              <Input
                id='eo-min'
                value={minBalance}
                onChange={(event) => setMinBalance(event.target.value)}
                className='font-mono-tabular'
                required
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='eo-conc'>最大并发数</Label>
              <Input
                id='eo-conc'
                type='number'
                value={maxConcurrency}
                onChange={(event) => setMaxConcurrency(event.target.value)}
                className='font-mono-tabular'
                required
              />
            </div>
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='eo-group'>
              专属客户组 ID（customer_group_id，可选）
            </Label>
            <Input
              id='eo-group'
              value={customerGroupId}
              onChange={(event) => setCustomerGroupId(event.target.value)}
              placeholder='例如 vip-org（留空表示不分组）'
              className='font-mono-tabular'
            />
          </div>
          {org.kind === 'TEAM' && (
            <div className='token-well flex items-center justify-between px-3.5 py-2.5'>
              <div className='space-y-0.5'>
                <Label htmlFor='eo-allow-member-key'>
                  允许普通成员自主创建 API Key
                </Label>
                <p className='text-[12px] text-[var(--text-muted)]'>
                  关闭后仅 OWNER 与 ADMIN 可创建新 API Key。
                </p>
              </div>
              <Switch
                id='eo-allow-member-key'
                checked={allowMemberKeyCreation}
                onCheckedChange={setAllowMemberKeyCreation}
              />
            </div>
          )}
          <div className='token-well flex items-center justify-between px-3.5 py-2.5'>
            <div className='space-y-0.5'>
              <Label htmlFor='eo-disabled'>停用{entityLabel}</Label>
              <p className='text-[12px] text-[var(--text-muted)]'>
                停用后该{entityLabel}名下全部 API Key 推理请求将被拒绝。
              </p>
            </div>
            <Switch
              id='eo-disabled'
              checked={disabled}
              onCheckedChange={setDisabled}
            />
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '保存中…' : '保存'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
