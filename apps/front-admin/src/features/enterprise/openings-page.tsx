import { useState } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { enterpriseApi, parityApi } from '@/api'
import { type AdminEnterpriseOpeningItem } from '@/api/parity'
import { formatDateTime } from '@/lib/datetime'
import { currencySchema, requiredText } from '@/lib/validation'
import { Button } from '@/components/ui/button'
import { JsonView } from '@/components/display/json-view'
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
import { useUsers } from '@/features/shared/entity-options'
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
  const users = useUsers()
  const eligible = new Set(
    users.rows
      .filter((user) => user.status === 'ACTIVE' && !user.is_platform_admin)
      .map((user) => user.id)
  )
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
      }}
    >
      {({ control, watch }) => (
        <>
          <TextField control={control} name='name' label='企业名称' />
          <CurrencyField
            control={control}
            name='billing_currency'
            label='计费币种'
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
              description='仅列出状态正常的非管理员用户。'
              options={users.options.filter(({ value }) => eligible.has(value))}
              loading={users.loading}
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
      {(opening) => (
        <div className='space-y-3'>
          <StatusBadge domain='application' value={opening.status} />
          <JsonView value={opening} />
        </div>
      )}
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
    { accessorKey: 'currency', header: '币种' },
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
      title='平台开通企业'
      description='查看平台直开企业的历史记录与进度，也可随时点击右上角发起新企业开通。'
    >
      <div className='grid items-start gap-6 xl:grid-cols-2'>
        <SectionCard title='新建企业'>
          <OpeningForm onCreated={open} />
        </SectionCard>
        <SectionCard
          title='查询开通进度'
          description='邀请被接受后，请重新查询以查看最新状态。'
        >
          <IdLookup label='开通 ID' value={id} onLookup={open} />
          {id && <OpeningStatus id={id} />}
        </SectionCard>
      </div>
      <OpeningsList onSelect={open} />
    </PageLayout>
  )
}
