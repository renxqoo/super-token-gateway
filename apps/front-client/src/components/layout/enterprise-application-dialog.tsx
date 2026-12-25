import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { enterpriseApplicationsApi } from '@/api'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { currencySelectLabel } from '@gateway/console-ui/lib/money'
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
import { Textarea } from '@gateway/console-ui/ui/textarea'
import { type SettlementCurrency } from '@gateway/kernel'
import { toast } from 'sonner'
import { type EnterpriseOnboardingMode, type Organization } from '@/api/orgs'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'
import { StatusBadge } from '@/components/display/status-badge'

export function EnterpriseApplicationDialog({
  mode,
  isAdditional = false,
  onCreated,
  onClose,
}: {
  mode: EnterpriseOnboardingMode
  isAdditional?: boolean
  onCreated?: (org: Organization) => void
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { settlementCurrencies } = useCurrencies()
  const defaultCurrency: SettlementCurrency =
    settlementCurrencies.find((item) => item.code === 'USD')?.code ??
    settlementCurrencies[0]?.code ??
    'USD'

  const [companyName, setCompanyName] = useState('')
  const [slug, setSlug] = useState('')
  const [currency, setCurrency] = useState<SettlementCurrency>(defaultCurrency)
  const [legalName, setLegalName] = useState('')
  const [taxId, setTaxId] = useState('')
  const [billingEmail, setBillingEmail] = useState('')
  const [contactName, setContactName] = useState('')
  const [contactPhone, setContactPhone] = useState('')
  const [spendNote, setSpendNote] = useState('')
  const [error, setError] = useState<string | null>(null)

  const appsQuery = useQuery({
    queryKey: ['client-enterprise-applications'],
    queryFn: () => enterpriseApplicationsApi.list(),
  })

  const currencyOptions = useMemo(
    () =>
      settlementCurrencies.map((item) => ({
        value: item.code,
        label: currencySelectLabel(item),
      })),
    [settlementCurrencies]
  )

  const submitMutation = useMutation({
    mutationFn: () => {
      if (!companyName.trim()) throw new Error('请填写组织名称')
      return enterpriseApplicationsApi.submit({
        company_name: companyName.trim(),
        ...(slug.trim() ? { slug: slug.trim().toLowerCase() } : {}),
        settlement_currency: currency,
        ...(legalName.trim() ? { legal_name: legalName.trim() } : {}),
        ...(taxId.trim() ? { tax_id: taxId.trim() } : {}),
        ...(billingEmail.trim()
          ? { billing_email: billingEmail.trim().toLowerCase() }
          : {}),
        ...(contactName.trim() ? { contact_name: contactName.trim() } : {}),
        ...(contactPhone.trim() ? { contact_phone: contactPhone.trim() } : {}),
        ...(spendNote.trim()
          ? { expected_monthly_spend_note: spendNote.trim() }
          : {}),
      })
    },
    onSuccess: async ({ data }) => {
      void queryClient.invalidateQueries({
        queryKey: ['client-enterprise-applications'],
      })
      if (data.organization) {
        toast.success(`组织账户「${data.organization.name}」已开通`)
        onCreated?.(data.organization)
        await queryClient.refetchQueries({ queryKey: ['client-orgs'] })
        onClose()
      } else {
        void queryClient.invalidateQueries({ queryKey: ['client-orgs'] })
        toast.success('组织开通申请已提交，请等待平台管理员审核')
        setCompanyName('')
        setSlug('')
        setLegalName('')
        setTaxId('')
        setBillingEmail('')
        setContactName('')
        setContactPhone('')
        setSpendNote('')
      }
    },
    onError: (err) => setError(describeError(err).message),
  })

  const cancelMutation = useMutation({
    mutationFn: (id: string) => enterpriseApplicationsApi.cancel(id),
    onSuccess: () => {
      toast.success('已撤回组织开通申请')
      void queryClient.invalidateQueries({
        queryKey: ['client-enterprise-applications'],
      })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const effectiveMode = appsQuery.data?.enterprise_onboarding_mode ?? mode
  const applications = appsQuery.data?.items ?? []

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className='max-h-[90vh] overflow-y-auto sm:max-w-xl'>
        <DialogHeader>
          <DialogTitle>
            {effectiveMode === 'AUTO'
              ? isAdditional
                ? '新建组织'
                : '开通组织账户'
              : isAdditional
                ? '申请新组织'
                : '申请开通组织'}
          </DialogTitle>
          <DialogDescription>
            {effectiveMode === 'AUTO'
              ? '提交后将为您创建独立的组织账户与钱包，保留您原有的个人账户与其他组织不变。'
              : '提交组织信息与结算偏好，管理员审核通过后将为您开通独立组织账户（原有个人账户保持不变）。'}
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            submitMutation.mutate()
          }}
          className='space-y-4'
        >
          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className='grid gap-3 sm:grid-cols-2'>
            <div className='grid gap-1.5 sm:col-span-2'>
              <Label htmlFor='ent-app-name'>组织名称</Label>
              <Input
                id='ent-app-name'
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                placeholder='例如：星辰研发团队'
                required
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='ent-app-slug'>组织标识 Slug（选填）</Label>
              <Input
                id='ent-app-slug'
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                placeholder='star-ai'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='ent-app-currency'>组织结算币种</Label>
              <Select value={currency} onValueChange={setCurrency}>
                <SelectTrigger id='ent-app-currency'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {currencyOptions.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='ent-app-legal'>开票抬头（选填）</Label>
              <Input
                id='ent-app-legal'
                value={legalName}
                onChange={(e) => setLegalName(e.target.value)}
                placeholder='星辰智能科技有限公司'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='ent-app-tax'>
                税号 / 统一社会信用代码（选填）
              </Label>
              <Input
                id='ent-app-tax'
                value={taxId}
                onChange={(e) => setTaxId(e.target.value)}
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='ent-app-email'>财务邮箱（选填）</Label>
              <Input
                id='ent-app-email'
                type='email'
                value={billingEmail}
                onChange={(e) => setBillingEmail(e.target.value)}
                placeholder='finance@company.com'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='ent-app-contact'>联系人（选填）</Label>
              <Input
                id='ent-app-contact'
                value={contactName}
                onChange={(e) => setContactName(e.target.value)}
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='ent-app-phone'>联系电话（选填）</Label>
              <Input
                id='ent-app-phone'
                value={contactPhone}
                onChange={(e) => setContactPhone(e.target.value)}
              />
            </div>
            <div className='grid gap-1.5 sm:col-span-2'>
              <Label htmlFor='ent-app-note'>预估月用量与业务说明（选填）</Label>
              <Textarea
                id='ent-app-note'
                rows={2}
                value={spendNote}
                onChange={(e) => setSpendNote(e.target.value)}
                placeholder='例如：团队 20 人研发接入，预计月消耗 5000 USD'
              />
            </div>
          </div>

          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              关闭
            </Button>
            <Button type='submit' disabled={submitMutation.isPending}>
              {submitMutation.isPending
                ? '提交中…'
                : effectiveMode === 'AUTO'
                  ? isAdditional
                    ? '立即创建组织'
                    : '立即开通组织'
                  : '提交组织申请'}
            </Button>
          </DialogFooter>
        </form>

        {applications.length > 0 && (
          <div className='space-y-2 border-t pt-4'>
            <div className='text-xs font-medium text-muted-foreground'>
              我的组织申请记录
            </div>
            <div className='space-y-2'>
              {applications.map((item) => (
                <div
                  key={item.id}
                  className='flex flex-wrap items-center justify-between gap-2 rounded-md border p-2.5 text-xs'
                >
                  <div className='min-w-0 space-y-0.5'>
                    <div className='flex items-center gap-2 font-medium'>
                      <span>{item.company_name}</span>
                      <StatusBadge
                        domain='enterpriseApplicationStatus'
                        value={item.status}
                      />
                    </div>
                    <div className='text-muted-foreground'>
                      {item.settlement_currency} ·{' '}
                      {formatDateTime(item.created_at)}
                    </div>
                    {item.review_note && (
                      <div className='text-muted-foreground'>
                        审核说明：{item.review_note}
                      </div>
                    )}
                  </div>
                  {item.status === 'PENDING' && (
                    <Button
                      type='button'
                      size='sm'
                      variant='outline'
                      disabled={cancelMutation.isPending}
                      onClick={() => cancelMutation.mutate(item.id)}
                    >
                      撤回申请
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
