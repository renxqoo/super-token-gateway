import { Amount } from '@gateway/console-ui/display/amount'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { type CurrencyRegistry } from '@gateway/console-ui/lib/money'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Switch } from '@gateway/console-ui/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { FileText, Gift, Pencil, Scale, Users } from 'lucide-react'
import { type AdminOrg } from '@/api/orgs'
import { StatusBadge } from '@/components/display/status-badge'
import { type CustomerDrawerTab } from './customer-detail-sheet'
import {
  formatOrgListBalanceBreakdown,
  resolveOrgAvailableAtoms,
} from './org-balance-helpers'

type OrgsTableProps = {
  items: readonly AdminOrg[]
  registry: CurrencyRegistry
  highlightedOrgId: string | null
  togglePending: boolean
  onToggle: (org: AdminOrg, nextDisabled: boolean) => void
  onAdjust: (org: AdminOrg) => void
  onGrant: (org: AdminOrg) => void
  onOpenDrawer: (org: AdminOrg, tab: CustomerDrawerTab) => void
  onEdit: (org: AdminOrg) => void
}

export function OrgsTable({
  items,
  registry,
  highlightedOrgId,
  togglePending,
  onToggle,
  onAdjust,
  onGrant,
  onOpenDrawer,
  onEdit,
}: OrgsTableProps) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>客户 / 类型与客户组</TableHead>
          <TableHead>结算币种</TableHead>
          <TableHead className='text-right'>可用余额 / 状态</TableHead>
          <TableHead className='text-right'>最低阈值 / 并发</TableHead>
          <TableHead className='text-center'>启停</TableHead>
          <TableHead className='w-px text-right'>操作</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((org) => {
          const isHighlighted = highlightedOrgId === org.id
          const breakdown = formatOrgListBalanceBreakdown(org, registry)
          return (
            <TableRow
              key={org.id}
              data-state={isHighlighted ? 'selected' : undefined}
              className='h-16'
            >
              <TableCell>
                <div className='flex flex-wrap items-center gap-1.5'>
                  <span className='font-semibold text-[var(--text-primary)]'>
                    {org.name}
                  </span>
                  <StatusBadge domain='orgKind' value={org.kind} />
                  {org.is_internal && (
                    <Badge variant='secondary'>内部调试</Badge>
                  )}
                  {org.customer_group_id && (
                    <Badge variant='outline' className='font-mono-tabular'>
                      组:{org.customer_group_id}
                    </Badge>
                  )}
                </div>
                <div className='mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-[var(--text-muted)]'>
                  {org.owner_email && (
                    <>
                      <span className='text-[var(--text-secondary)]'>
                        {org.kind === 'PERSONAL' ? '归属' : 'Owner'}：
                        {org.owner_email}
                        {org.owner_name ? `（${org.owner_name}）` : ''}
                      </span>
                      <span aria-hidden='true'>·</span>
                    </>
                  )}
                  <span className='font-mono-tabular'>{org.slug}</span>
                  <span aria-hidden='true'>·</span>
                  <CopyableText value={org.id} />
                  {org.kind === 'TEAM' && org.member_count !== undefined && (
                    <>
                      <span aria-hidden='true'>·</span>
                      <span className='font-mono-tabular'>
                        成员 {org.member_count} · 配额{' '}
                        {org.active_allocation_count ?? 0}
                      </span>
                    </>
                  )}
                </div>
              </TableCell>
              <TableCell>
                <StatusBadge
                  domain='currency'
                  value={org.settlement_currency}
                />
              </TableCell>
              <TableCell className='text-right whitespace-nowrap'>
                <div
                  className={
                    org.frozen_debt
                      ? 'font-semibold text-[var(--status-danger)]'
                      : 'font-semibold text-[var(--text-primary)]'
                  }
                >
                  <Amount
                    atoms={resolveOrgAvailableAtoms(org)}
                    currency={org.settlement_currency}
                    registry={registry}
                  />
                </div>
                {breakdown && (
                  <div className='font-mono-tabular mt-0.5 text-[11px] text-[var(--text-muted)]'>
                    {breakdown}
                  </div>
                )}
                <div className='mt-0.5 flex justify-end'>
                  {org.frozen_debt ? (
                    <Badge
                      variant='destructive'
                      className='gap-1 px-2 py-0 text-[11px]'
                    >
                      <span
                        aria-hidden='true'
                        className='size-1.5 rounded-full bg-[var(--status-danger)]'
                      />
                      <span>欠费冻结</span>
                    </Badge>
                  ) : org.disabled ? (
                    <span className='text-[11.5px] font-medium text-[var(--text-muted)]'>
                      已停用
                    </span>
                  ) : (
                    <span className='text-[11.5px] font-medium text-[var(--status-success)]'>
                      正常可用
                    </span>
                  )}
                </div>
              </TableCell>
              <TableCell className='font-mono-tabular text-right text-[12.5px] whitespace-nowrap'>
                <div className='text-[var(--text-secondary)]'>
                  <Amount
                    atoms={org.min_balance_atoms}
                    currency={org.settlement_currency}
                    registry={registry}
                  />
                </div>
                <div className='mt-0.5 text-[11.5px] text-[var(--text-muted)]'>
                  {org.max_concurrency} 并发
                </div>
              </TableCell>
              <TableCell className='text-center'>
                <div className='inline-flex items-center justify-center'>
                  <Switch
                    aria-label={
                      org.kind === 'PERSONAL'
                        ? `切换个人账户 ${org.name} 启用状态`
                        : `切换组织 ${org.name} 启用状态`
                    }
                    checked={!org.disabled}
                    disabled={togglePending}
                    onCheckedChange={(enabled) => onToggle(org, !enabled)}
                  />
                </div>
              </TableCell>
              <TableCell className='w-px text-right whitespace-nowrap'>
                <div className='inline-flex items-center justify-end gap-1'>
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    onClick={() => onAdjust(org)}
                  >
                    <Scale className='size-3.5' aria-hidden='true' />
                    <span>调账</span>
                  </Button>
                  <Button
                    type='button'
                    size='sm'
                    variant='ghost'
                    onClick={() => onGrant(org)}
                  >
                    <Gift className='size-3.5' aria-hidden='true' />
                    <span>赠金</span>
                  </Button>
                  {org.kind === 'TEAM' ? (
                    <Button
                      type='button'
                      size='sm'
                      variant='soft'
                      onClick={() => onOpenDrawer(org, 'allocations')}
                    >
                      <Users className='size-3.5' aria-hidden='true' />
                      <span>成员配额</span>
                    </Button>
                  ) : (
                    <Button
                      type='button'
                      size='sm'
                      variant='soft'
                      onClick={() => onOpenDrawer(org, 'overview')}
                    >
                      <FileText className='size-3.5' aria-hidden='true' />
                      <span>账户详情</span>
                    </Button>
                  )}
                  <Button
                    type='button'
                    size='icon'
                    variant='ghost'
                    aria-label={
                      org.kind === 'PERSONAL'
                        ? `编辑个人账户 ${org.name}`
                        : `编辑组织 ${org.name}`
                    }
                    onClick={() => onEdit(org)}
                    className='size-8'
                  >
                    <Pencil className='size-3.5' aria-hidden='true' />
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}
