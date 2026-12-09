import { useState } from 'react'
import { z } from 'zod'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { enterpriseApi, parityApi, usersApi } from '@/api'
import { type AdminEnterpriseOpeningItem } from '@/api/parity'
import { formatDateTime } from '@/lib/datetime'
import { billingUnitLabel } from '@/lib/money'
import { currencySchema, requiredText } from '@/lib/validation'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { StatusBadge } from '@/components/display/status-badge'
import {
  ApiForm,
  ComboboxField,
  SelectField,
  TextField,
  TextareaField,
} from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid } from '@/components/resource-table'
import { CurrencyField } from '@/features/shared/currency-select'
import { IdLookup } from '@/features/shared/id-lookup'
import { useIntentId } from '@/features/shared/use-intent-id'

const schema = z
  .object({
    name: requiredText('企业名称', 120),
    billing_currency: currencySchema,
    purpose: requiredText('用途', 500),
    owner_mode: z.enum(['USER', 'EMAIL']),
    owner_user_id: z.string(),
    owner_email: z.string().trim(),
    owner_display_name: z.string().trim(),
  })
  .superRefine((value, ctx) => {
    if (value.owner_mode === 'USER') {
      if (!z.uuid().safeParse(value.owner_user_id).success)
        ctx.addIssue({
          code: 'custom',
          path: ['owner_user_id'],
          message: '请选择用户',
        })
      return
    }
    if (!z.email().max(200).safeParse(value.owner_email).success)
      ctx.addIssue({
        code: 'custom',
        path: ['owner_email'],
        message: '请填写正确的邮箱',
      })
    if (!requiredText('', 120).safeParse(value.owner_display_name).success)
      ctx.addIssue({
        code: 'custom',
        path: ['owner_display_name'],
        message: '请填写显示名称，最多 120 个字符',
      })
  })

const ownerModes = [
  { value: 'USER', label: '选择已有用户' },
  { value: 'EMAIL', label: '通过邮箱邀请' },
]

export function OpeningForm({
  onCreated,
}: {
  onCreated: (id: string) => void
}) {
  const ids = useIntentId()
  const [userSearch, setUserSearch] = useState('')
  const trimmedSearch = userSearch.trim()
  const usersQuery = useQuery({
    queryKey: ['users', 'opening-owner-options', trimmedSearch],
    queryFn: () =>
      usersApi.list({
        limit: 30,
        offset: 0,
        status: 'ACTIVE',
        is_platform_admin: 'false',
        ...(trimmedSearch ? { search: trimmedSearch } : {}),
      }),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  })
  const userOptions = (usersQuery.data?.items ?? [])
    .filter((user) => user.status === 'ACTIVE' && !user.is_platform_admin)
    .map((user) => ({
      value: user.id,
      label: `${user.display_name}（${user.email}）`,
    }))
  const [openingId, setOpeningId] = useState('')

  return (
    <ApiForm
      schema={schema}
      defaultValues={{
        name: '',
        billing_currency: '',
        purpose: '',
        owner_mode: 'USER',
        owner_user_id: '',
        owner_email: '',
        owner_display_name: '',
      }}
      successText='企业已开通'
      pendingText='开通已受理，可以查看开通进度'
      submitText='开通企业'
      refresh={[
        'enterprise-applications',
        'enterprise-openings',
        'billing-accounts',
        'invitations',
        'admin-orgs',
      ]}
      onSubmit={async (values) => {
        const intent = {
          name: values.name,
          billing_currency: values.billing_currency,
          purpose: values.purpose,
          ...(values.owner_mode === 'USER'
            ? { owner_user_id: values.owner_user_id }
            : {
                owner_email: values.owner_email,
                owner_display_name: values.owner_display_name,
              }),
        }
        const id = ids.idFor(intent)
        setOpeningId(id)
        const { pending } = await enterpriseApi.createOpening({ id, ...intent })
        return { pending, data: { id } }
      }}
      resetOnDone
      onDone={({ data }) => {
        onCreated(data.id)
        ids.reset()
        setOpeningId('')
        setUserSearch('')
      }}
    >
      {({ control, watch }) => (
        <>
          <TextField control={control} name='name' label='企业名称' />
          <CurrencyField
            control={control}
            name='billing_currency'
            label='计费单位'
            description='支持法币或积分（POINTS），开通后不可变更。'
            includePoints
          />
          <div className='full'>
            <TextareaField control={control} name='purpose' label='用途' />
          </div>
          <SelectField
            control={control}
            name='owner_mode'
            label='企业所有者'
            options={ownerModes}
          />
          {watch('owner_mode') === 'USER' ? (
            <ComboboxField
              control={control}
              name='owner_user_id'
              label='用户'
              description='按姓名或邮箱服务端搜索，仅列出状态正常的非管理员用户。'
              options={userOptions}
              loading={usersQuery.isFetching}
              allowCustom={false}
              searchValue={userSearch}
              onSearchChange={setUserSearch}
              shouldFilter={false}
              searchPlaceholder='搜索用户名或邮箱…'
            />
          ) : (
            <>
              <TextField
                control={control}
                name='owner_email'
                label='所有者邮箱'
                type='email'
              />
              <TextField
                control={control}
                name='owner_display_name'
                label='所有者显示名称'
              />
            </>
          )}
          {openingId && (
            <p className='full text-sm text-muted-foreground'>
              本次开通 ID：
              <span className='font-mono break-all'>{openingId}</span>
            </p>
          )}
        </>
      )}
    </ApiForm>
  )
}

function OpeningStatus({ id }: { id: string }) {
  const query = useQuery({
    queryKey: ['enterprise-openings', id],
    queryFn: () => enterpriseApi.getOpening(id),
  })
  return (
    <QueryContent query={query}>
      {(opening) => {
        const orgId =
          typeof opening.organization_id === 'string'
            ? opening.organization_id
            : null
        const accountId =
          typeof opening.billing_account_id === 'string'
            ? opening.billing_account_id
            : null
        const name = typeof opening.name === 'string' ? opening.name : '—'
        const currency =
          typeof opening.billing_currency === 'string'
            ? opening.billing_currency
            : '—'
        const purpose =
          typeof opening.purpose === 'string' ? opening.purpose : '—'
        const createdAt =
          typeof opening.created_at === 'string' ? opening.created_at : null
        const decidedAt =
          typeof opening.decided_at === 'string' ? opening.decided_at : null
        return (
          <div className='space-y-4'>
            <div className='flex flex-wrap items-center gap-2'>
              <StatusBadge domain='application' value={opening.status} />
              {orgId && (
                <Button size='sm' variant='outline' asChild>
                  <Link to='/organizations/$orgId' params={{ orgId }}>
                    查看企业组织
                  </Link>
                </Button>
              )}
              {accountId && (
                <Button size='sm' variant='outline' asChild>
                  <Link
                    to='/billing-accounts/$accountId'
                    params={{ accountId }}
                  >
                    查看企业钱包
                  </Link>
                </Button>
              )}
            </div>
            <DetailList
              items={[
                {
                  label: '开通 ID',
                  value: <CopyableText value={opening.id} />,
                },
                { label: '企业名称', value: name },
                {
                  label: '计费单位',
                  value: currency === '—' ? '—' : billingUnitLabel(currency),
                },
                ...(opening.owner_email
                  ? [{ label: '所有者邮箱', value: opening.owner_email }]
                  : []),
                { label: '开通用途', value: purpose },
                { label: '创建时间', value: formatDateTime(createdAt) },
                ...(decidedAt
                  ? [{ label: '完成时间', value: formatDateTime(decidedAt) }]
                  : []),
              ]}
            />
          </div>
        )
      }}
    </QueryContent>
  )
}

function OpeningsList({ onSelect }: { onSelect: (id: string) => void }) {
  const query = useQuery({
    queryKey: ['enterprise-openings', 'list'],
    queryFn: () => parityApi.listEnterpriseOpenings({ limit: 50, offset: 0 }),
  })
  const columns: ColumnDef<AdminEnterpriseOpeningItem>[] = [
    {
      accessorKey: 'name',
      header: '企业名称',
      cell: ({ row }) => (
        <Button
          variant='link'
          className='h-auto p-0 font-medium'
          onClick={() => onSelect(row.original.id)}
        >
          {row.original.name}
        </Button>
      ),
    },
    { accessorKey: 'email', header: '所有者邮箱' },
    {
      accessorKey: 'currency',
      header: '计费单位',
      cell: ({ row }) => billingUnitLabel(row.original.currency),
    },
    {
      accessorKey: 'status',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='application' value={row.original.status} />
      ),
    },
    {
      accessorKey: 'created_at',
      header: '创建时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      accessorKey: 'completed_at',
      header: '完成时间',
      cell: ({ row }) => formatDateTime(row.original.completed_at),
    },
  ]

  return (
    <SectionCard title='近期开通记录'>
      <QueryContent query={query}>
        {({ items }) => (
          <DataGrid
            rows={items}
            columns={columns}
            getRowId={(item) => item.id}
            emptyText='暂无平台开通记录'
          />
        )}
      </QueryContent>
    </SectionCard>
  )
}

export function OpeningsPage() {
  const search = useSearch({ strict: false }) as { id?: string }
  const navigate = useNavigate()
  const id = typeof search.id === 'string' ? search.id : undefined
  const open = (next: string) =>
    void navigate({
      to: '.',
      search: ((prev: Record<string, unknown>) => ({
        ...prev,
        id: next || undefined,
      })) as never,
    })

  return (
    <PageLayout
      title='平台开通记录'
      description='查看平台直开企业的历史记录与进度；如需开通新企业，请点击页面右上角「平台开通企业」。'
    >
      <SectionCard
        title='查询开通进度'
        description='点击下方列表中的企业名称，或输入开通 ID 查看结构化开通状态与关联跳转。'
      >
        <IdLookup label='开通 ID' value={id} onLookup={open} />
        {id && <OpeningStatus id={id} />}
      </SectionCard>
      <OpeningsList onSelect={open} />
    </PageLayout>
  )
}
