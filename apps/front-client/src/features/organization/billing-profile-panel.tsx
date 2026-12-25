import { z } from 'zod'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery } from '@tanstack/react-query'
import { enterpriseApi } from '@/api'
import { ErrorAlert } from '@gateway/console-ui/display/error-alert'
import { TextField } from '@gateway/console-ui/form'
import { useApiMutation } from '@gateway/console-ui/hooks/use-api-mutation'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { requiredText } from '@gateway/console-ui/lib/validation'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { Form } from '@gateway/console-ui/ui/form'
import { FileText, Loader2, Lock } from 'lucide-react'
import { type OrgBillingProfile } from '@/api/enterprise'

const billingProfileSchema = z.object({
  legal_name: requiredText('开票主体法定名称', 200),
  tax_id: z.string().trim().max(64, '税号不能超过 64 个字符'),
  billing_email: z
    .string()
    .trim()
    .max(254, '收票邮箱不能超过 254 个字符')
    .refine((value) => value === '' || z.email().safeParse(value).success, {
      error: '请填写有效的收票邮箱',
    }),
  address_line1: z.string().trim().max(300, '地址不能超过 300 个字符'),
  city: z.string().trim().max(120, '城市不能超过 120 个字符'),
  country: z
    .string()
    .trim()
    .toUpperCase()
    .refine((value) => value === '' || /^[A-Z]{2}$/.test(value), {
      error: '国家/地区代码须为 2 位大写 ISO 代码（如 CN、US、SG）',
    }),
})

type BillingProfileFormValues = z.infer<typeof billingProfileSchema>

function BillingProfileForm({
  orgId,
  profile,
  canEdit,
}: {
  orgId: string
  profile: OrgBillingProfile | null
  canEdit: boolean
}) {
  const form = useForm<BillingProfileFormValues>({
    resolver: zodResolver(billingProfileSchema),
    defaultValues: {
      legal_name: profile?.legal_name ?? '',
      tax_id: profile?.tax_id ?? '',
      billing_email: profile?.billing_email ?? '',
      address_line1: profile?.address_line1 ?? '',
      city: profile?.city ?? '',
      country: profile?.country ?? '',
    },
  })

  const mutation = useApiMutation({
    mutationFn: (values: BillingProfileFormValues) =>
      enterpriseApi.updateBillingProfile(orgId, {
        legal_name: values.legal_name,
        tax_id: values.tax_id || null,
        billing_email: values.billing_email || null,
        address_line1: values.address_line1 || null,
        city: values.city || null,
        country: values.country ? values.country.toUpperCase() : null,
      }),
    successText: '开票资料已保存',
    refresh: ['client-org-billing-profile'],
    inlineError: true,
  })

  return (
    <Form {...form}>
      <form
        noValidate
        className='space-y-4'
        onSubmit={(event) => {
          event.stopPropagation()
          void form.handleSubmit((values) => {
            if (canEdit && !mutation.isPending) mutation.mutate(values)
          })(event)
        }}
      >
        <fieldset
          disabled={!canEdit || mutation.isPending}
          className='grid min-w-0 gap-4 sm:grid-cols-2 [&>.full]:sm:col-span-2'
        >
          <div className='full'>
            <TextField
              control={form.control}
              name='legal_name'
              label='开票主体法定名称'
              placeholder='例如：Acme Cloud Technologies Inc.'
            />
          </div>
          <TextField
            control={form.control}
            name='tax_id'
            label='税号 / 统一社会信用代码 / VAT ID（选填）'
            placeholder='例如：91110108MA00123456'
          />
          <TextField
            control={form.control}
            name='billing_email'
            label='财务 / 收票邮箱（选填）'
            type='email'
            placeholder='billing@example.com'
          />
          <div className='full'>
            <TextField
              control={form.control}
              name='address_line1'
              label='注册或收票地址（选填）'
              placeholder='例如：北京市海淀区中关村大街 1 号'
            />
          </div>
          <TextField
            control={form.control}
            name='city'
            label='城市（选填）'
            placeholder='例如：Beijing / San Francisco'
          />
          <TextField
            control={form.control}
            name='country'
            label='国家/地区代码（2 位 ISO，选填）'
            placeholder='CN / US / SG'
          />
        </fieldset>

        {mutation.isError && <ErrorAlert error={mutation.error} write />}

        <div className='flex flex-wrap items-center justify-between gap-2 pt-2'>
          <span className='text-xs text-muted-foreground'>
            {profile
              ? `最近更新：${formatDateTime(profile.updated_at)}`
              : '暂未保存开票资料'}
          </span>
          {canEdit && (
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending && <Loader2 className='animate-spin' />}
              保存开票资料
            </Button>
          )}
        </div>
      </form>
    </Form>
  )
}

export function BillingProfilePanel({
  orgId,
  isPersonal = false,
  canEdit,
}: {
  orgId: string
  isPersonal?: boolean
  canEdit: boolean
}) {
  const query = useQuery({
    queryKey: ['client-org-billing-profile', orgId],
    queryFn: () => enterpriseApi.getBillingProfile(orgId),
  })

  return (
    <div className='space-y-4'>
      <Alert>
        <FileText className='size-4' />
        <AlertTitle>发票抬头自动快照</AlertTitle>
        <AlertDescription>
          保存后的开票主体与税务资料将在每次充值或订阅账单自动开票时写入发票快照，历史已开具发票不受后续修改影响。
        </AlertDescription>
      </Alert>

      {!canEdit && (
        <Alert>
          <Lock className='size-4' />
          <AlertTitle>只读权限</AlertTitle>
          <AlertDescription>
            仅组织所有者（OWNER）或管理员（ADMIN）可编辑组织开票资料。
          </AlertDescription>
        </Alert>
      )}

      <SectionCard
        title={isPersonal ? '个人开票抬头与税务资料' : '组织开票抬头与税务资料'}
      >
        <QueryContent query={query}>
          {({ billing_profile }) => (
            <BillingProfileForm
              key={`${orgId}:${billing_profile?.updated_at ?? 'empty'}`}
              orgId={orgId}
              profile={billing_profile}
              canEdit={canEdit}
            />
          )}
        </QueryContent>
      </SectionCard>
    </div>
  )
}
