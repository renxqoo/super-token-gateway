import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { catalogApi, opsApi, pricingApi } from '@/api'
import { ConfirmDialog } from '@gateway/console-ui/chrome/confirm-dialog'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { FilterToolbar } from '@gateway/console-ui/page/filter-toolbar'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { Switch } from '@gateway/console-ui/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { type OrgPricingOverrideView } from '@/api/pricing'
import { describeError } from '@/lib/api-error'
import { formatRationalDisplay, operationLabel } from '@/lib/pricing'
import { ProviderBadge } from '@/components/display/provider-badge'
import { PricingOrgSelect } from './pricing-org-select'
import { PricingOverrideDialog } from './pricing-override-dialog'

export function PricingOverridesPanel() {
  const queryClient = useQueryClient()
  const [orgFilter, setOrgFilter] = useState('all')
  const [modelFilter, setModelFilter] = useState('all')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<OrgPricingOverrideView | null>(null)
  const [deleting, setDeleting] = useState<OrgPricingOverrideView | null>(null)

  const overridesQuery = useQuery({
    queryKey: ['admin-pricing-overrides', orgFilter, modelFilter],
    queryFn: () =>
      pricingApi.listOverrides({
        ...(orgFilter !== 'all' ? { organization_id: orgFilter } : {}),
        ...(modelFilter !== 'all' ? { model_id: modelFilter } : {}),
      }),
  })

  const orgsQuery = useQuery({
    queryKey: ['admin-orgs-selector', ''],
    queryFn: () => opsApi.listOrgs({ limit: 100 }),
    staleTime: 30_000,
  })
  const modelsQuery = useQuery({
    queryKey: ['admin-models'],
    queryFn: () => catalogApi.listModels(),
  })
  const customerVersionsQuery = useQuery({
    queryKey: ['admin-pricing-versions', 'select-customer'],
    queryFn: () =>
      pricingApi.listPriceVersions({
        side: 'CUSTOMER',
        latest_only: false,
        include_override_cards: true,
        limit: 200,
      }),
  })

  const orgs = useMemo(
    () => orgsQuery.data?.items ?? [],
    [orgsQuery.data?.items]
  )
  const models = useMemo(
    () => modelsQuery.data?.items ?? [],
    [modelsQuery.data?.items]
  )
  const orgMap = useMemo(
    () => new Map(orgs.map((item) => [item.id, item])),
    [orgs]
  )
  const modelMap = useMemo(
    () => new Map(models.map((item) => [item.id, item])),
    [models]
  )

  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      pricingApi.updateOverride(id, { enabled }),
    onSuccess: () => {
      toast.success('客户覆盖状态已更新')
      void queryClient.invalidateQueries({
        queryKey: ['admin-pricing-overrides'],
      })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => pricingApi.deleteOverride(id),
    onSuccess: () => {
      toast.success('客户价格覆盖已删除')
      void queryClient.invalidateQueries({
        queryKey: ['admin-pricing-overrides'],
      })
      setDeleting(null)
    },
    onError: (err) => {
      toast.error(describeError(err).message)
      setDeleting(null)
    },
  })

  return (
    <div className='space-y-4'>
      <FilterToolbar
        rightSlot={
          <Button
            disabled={orgs.length === 0 && !orgsQuery.isPending}
            onClick={() => {
              setEditing(null)
              setDialogOpen(true)
            }}
          >
            <Plus className='size-4' /> 新建客户覆盖
          </Button>
        }
      >
        <PricingOrgSelect
          value={orgFilter}
          onValueChange={setOrgFilter}
          emptyValue='all'
          emptyLabel='全部组织'
          ariaLabel='按组织筛选覆盖'
          initialOrgs={orgs}
          className='w-56'
        />

        <Select value={modelFilter} onValueChange={setModelFilter}>
          <SelectTrigger
            className='w-52 bg-[var(--bg-surface)]'
            aria-label='按模型筛选覆盖'
          >
            <SelectValue placeholder='全部模型' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部模型</SelectItem>
            {models.map((item) => (
              <SelectItem key={item.id} value={item.id}>
                {item.public_id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FilterToolbar>

      <QueryContent query={overridesQuery}>
        {({ items }) => (
          <DataTableCard
            isEmpty={items.length === 0}
            emptyTitle='暂无组织专属定价覆盖'
            emptyDescription='点击右上角「新建客户覆盖」为大客户或协议组织配置定向折扣倍率或独立专属价卡。'
            footerLeft={<span>组织客户定向折扣 · 精确有理数覆盖</span>}
            countLabel={`共 ${items.length} 条覆盖规则`}
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>组织 & 币种</TableHead>
                  <TableHead>模型 / 操作</TableHead>
                  <TableHead>覆盖方式与值</TableHead>
                  <TableHead>启用开关</TableHead>
                  <TableHead className='w-px text-right whitespace-nowrap'>
                    操作
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => {
                  const org = orgMap.get(item.organization_id)
                  const model = item.model_id
                    ? modelMap.get(item.model_id)
                    : null
                  const multiplierBadge =
                    item.override_kind === 'MULTIPLIER' &&
                    item.multiplier_numerator &&
                    item.multiplier_denominator
                      ? (() => {
                          const fmt = formatRationalDisplay(
                            item.multiplier_numerator,
                            item.multiplier_denominator
                          )
                          return `折扣 ${fmt.decimal}x (${fmt.fraction})`
                        })()
                      : null
                  return (
                    <TableRow key={item.id} className='h-[60px]'>
                      <TableCell className='py-3'>
                        <div className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
                          {org?.name ?? item.organization_id}
                        </div>
                        <div className='font-mono-tabular mt-0.5 text-[11.5px] text-[var(--text-muted)]'>
                          {item.organization_id.slice(0, 12)}
                          {org ? ` · ${org.settlement_currency}` : ''}
                        </div>
                      </TableCell>
                      <TableCell className='py-3'>
                        <div className='flex items-center gap-2'>
                          {item.model_id && (
                            <ProviderBadge
                              provider={
                                model?.provider_family ??
                                model?.public_id ??
                                item.model_id
                              }
                            />
                          )}
                          <span className='font-mono-tabular text-[12.5px] font-semibold whitespace-nowrap text-[var(--text-primary)]'>
                            {item.model_id
                              ? (model?.public_id ?? item.model_id)
                              : '全部模型 (*)'}
                          </span>
                          <span className='font-mono-tabular text-[12px] whitespace-nowrap text-[var(--text-muted)]'>
                            / {operationLabel(item.operation)}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className='py-3'>
                        {multiplierBadge ? (
                          <span className='font-mono-tabular inline-flex items-center rounded-md border border-[var(--brand-border)] bg-[var(--brand-soft)] px-2.5 py-1 text-[12px] font-semibold whitespace-nowrap text-[var(--brand-on-soft)]'>
                            {multiplierBadge}
                          </span>
                        ) : (
                          <span className='font-mono-tabular inline-flex items-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface-subtle)] px-2.5 py-1 text-[12px] font-semibold whitespace-nowrap text-[var(--text-primary)]'>
                            专属价卡 {item.price_version_id?.slice(0, 8) ?? '—'}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className='py-3'>
                        <Switch
                          aria-label={`切换客户覆盖 ${org?.name ?? item.id} 状态`}
                          checked={item.enabled}
                          disabled={toggleMutation.isPending}
                          onCheckedChange={(checked) =>
                            toggleMutation.mutate({
                              id: item.id,
                              enabled: checked,
                            })
                          }
                        />
                      </TableCell>
                      <TableCell className='w-px py-3 text-right whitespace-nowrap'>
                        <div className='inline-flex items-center justify-end gap-1'>
                          <Button
                            type='button'
                            size='icon'
                            variant='ghost'
                            aria-label='编辑客户覆盖'
                            onClick={() => {
                              setEditing(item)
                              setDialogOpen(true)
                            }}
                          >
                            <Pencil className='size-4' />
                          </Button>
                          <Button
                            type='button'
                            size='icon'
                            variant='ghost'
                            className='hover-danger-bg text-[var(--status-danger)] hover:text-[var(--status-danger)]'
                            aria-label='删除客户覆盖'
                            onClick={() => setDeleting(item)}
                          >
                            <Trash2 className='size-4' />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </DataTableCard>
        )}
      </QueryContent>

      {dialogOpen && (
        <PricingOverrideDialog
          key={editing?.id ?? 'new'}
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          override={editing}
          orgs={orgs}
          models={models}
          customerVersions={customerVersionsQuery.data?.items ?? []}
        />
      )}

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(next) => !next && setDeleting(null)}
        title='删除客户价格覆盖'
        desc='删除后该组织将恢复按标准价目表及公共调价规则计费。'
        confirmText='确认删除'
        destructive
        isLoading={deleteMutation.isPending}
        handleConfirm={() => {
          if (deleting) deleteMutation.mutate(deleting.id)
        }}
      />
    </div>
  )
}
