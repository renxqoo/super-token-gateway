import { formatCurrencyOptionLabel } from '@gateway/console-ui/lib/money'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { type SettlementCurrency } from '@gateway/kernel'
import { Check } from 'lucide-react'
import { type CurrencyView } from '@/api/currencies'

type QuickstartAdminStepProps = {
  needsAdminAccount: boolean
  requiresBootstrapToken: boolean
  sessionEmail?: string
  adminEmail: string
  adminPassword: string
  adminName: string
  bootstrapToken: string
  defaultCurrency: SettlementCurrency
  settlementCurrencies: readonly CurrencyView[]
  onAdminEmailChange: (value: string) => void
  onAdminPasswordChange: (value: string) => void
  onAdminNameChange: (value: string) => void
  onBootstrapTokenChange: (value: string) => void
  onDefaultCurrencyChange: (value: SettlementCurrency) => void
}

export function QuickstartAdminStep({
  needsAdminAccount,
  requiresBootstrapToken,
  sessionEmail,
  adminEmail,
  adminPassword,
  adminName,
  bootstrapToken,
  defaultCurrency,
  settlementCurrencies,
  onAdminEmailChange,
  onAdminPasswordChange,
  onAdminNameChange,
  onBootstrapTokenChange,
  onDefaultCurrencyChange,
}: QuickstartAdminStepProps) {
  if (!needsAdminAccount) {
    return (
      <section className='token-card flex flex-col gap-2 px-5 py-4'>
        <div className='flex items-center justify-between gap-2'>
          <h2 className='text-[15px] font-semibold text-[var(--text-primary)]'>
            1. 管理员与结算币种
          </h2>
          <Badge variant='success' className='gap-1'>
            <Check className='size-3' /> 已完成
          </Badge>
        </div>
        <p className='text-[13px] text-[var(--text-secondary)]'>
          已使用超级管理员身份：
          <span className='font-mono-tabular font-semibold text-[var(--text-primary)]'>
            {sessionEmail}
          </span>
          （追加配置不会更改平台默认结算币种）
        </p>
      </section>
    )
  }

  return (
    <section className='token-card flex flex-col gap-4 p-5'>
      <div className='flex items-center justify-between'>
        <h2 className='text-[15px] font-semibold text-[var(--text-primary)]'>
          1. 创建平台超级管理员与结算币种
        </h2>
        <Badge variant='brand'>首次初始化</Badge>
      </div>
      <div className='grid gap-3.5 sm:grid-cols-2'>
        <div className='grid gap-1.5'>
          <Label htmlFor='qs-admin-email'>管理员邮箱</Label>
          <Input
            id='qs-admin-email'
            type='email'
            required
            value={adminEmail}
            onChange={(event) => onAdminEmailChange(event.target.value)}
            placeholder='admin@example.com'
          />
        </div>
        <div className='grid gap-1.5'>
          <Label htmlFor='qs-admin-password'>管理员密码（至少 8 位）</Label>
          <Input
            id='qs-admin-password'
            type='password'
            required
            value={adminPassword}
            onChange={(event) => onAdminPasswordChange(event.target.value)}
            placeholder='至少 8 位强密码'
          />
        </div>
        <div className='grid gap-1.5'>
          <Label htmlFor='qs-admin-name'>管理员名称</Label>
          <Input
            id='qs-admin-name'
            value={adminName}
            onChange={(event) => onAdminNameChange(event.target.value)}
            placeholder='Platform Admin'
          />
        </div>
        <div className='grid gap-1.5'>
          <Label htmlFor='qs-currency'>平台默认结算币种</Label>
          <Select
            value={defaultCurrency}
            onValueChange={(value) => onDefaultCurrencyChange(value)}
          >
            <SelectTrigger id='qs-currency' className='w-full'>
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
        {requiresBootstrapToken && (
          <div className='grid gap-1.5 sm:col-span-2'>
            <Label htmlFor='qs-bootstrap-token'>
              初始化令牌（ADMIN_BOOTSTRAP_TOKEN）
            </Label>
            <Input
              id='qs-bootstrap-token'
              type='password'
              required
              value={bootstrapToken}
              onChange={(event) => onBootstrapTokenChange(event.target.value)}
              placeholder='请填写服务端配置的初始化令牌'
            />
          </div>
        )}
      </div>
    </section>
  )
}
