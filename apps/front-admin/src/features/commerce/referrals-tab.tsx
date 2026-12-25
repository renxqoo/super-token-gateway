import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { uuidSchema } from '@gateway/console-ui/lib/validation'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { EmptyState } from '@gateway/console-ui/page/empty-state'
import { FilterToolbar } from '@gateway/console-ui/page/filter-toolbar'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Input } from '@gateway/console-ui/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { useCurrencies } from '@/hooks/use-currencies'
import { StatusBadge } from '@/components/display/status-badge'

export function ReferralsTab({ enabled = true }: { enabled?: boolean }) {
  const { registry } = useCurrencies()
  const [referrerFilter, setReferrerFilter] = useState('')

  const trimmedReferrer = referrerFilter.trim()
  const referrerValid =
    !trimmedReferrer || uuidSchema.safeParse(trimmedReferrer).success

  const referralsQuery = useQuery({
    queryKey: ['admin-referrals', trimmedReferrer],
    enabled: enabled && referrerValid,
    queryFn: () =>
      billingApi.listReferrals({
        limit: 100,
        ...(trimmedReferrer ? { referrer_org_id: trimmedReferrer } : {}),
      }),
  })

  return (
    <div className='space-y-4'>
      <FilterToolbar>
        <Input
          value={referrerFilter}
          onChange={(event) => setReferrerFilter(event.target.value)}
          placeholder='按推荐人组织 UUID 筛选…'
          aria-label='按推荐人组织 UUID 筛选'
          className='font-mono-tabular w-72 text-[12.5px]'
          spellCheck={false}
        />
        {!referrerValid && (
          <span className='text-[12px] font-medium text-[var(--status-danger)]'>
            请输入完整有效的组织 UUID
          </span>
        )}
      </FilterToolbar>

      {!referrerValid ? (
        <EmptyState
          title='组织 UUID 格式无效'
          description='请修正无效的组织 UUID 筛选条件后再查询返佣记录。'
        />
      ) : (
        <QueryContent query={referralsQuery}>
          {({ items }) => (
            <DataTableCard
              isEmpty={items.length === 0}
              emptyTitle='暂无返佣发放记录'
              emptyDescription='当前筛选条件下未找到组织推广返佣或追回流水。'
              countLabel={`共 ${items.length} 条返佣记录`}
            >
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>推荐组织</TableHead>
                    <TableHead>受邀组织</TableHead>
                    <TableHead>触发类型</TableHead>
                    <TableHead className='text-right'>奖励金额</TableHead>
                    <TableHead className='text-right'>已追回</TableHead>
                    <TableHead className='text-right'>时间</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((reward) => {
                    const clawedBack = BigInt(reward.clawed_back_atoms) > 0n
                    return (
                      <TableRow key={reward.id}>
                        <TableCell>
                          <CopyableText value={reward.referrer_org_id} />
                        </TableCell>
                        <TableCell>
                          <CopyableText value={reward.referee_org_id} />
                        </TableCell>
                        <TableCell>
                          <StatusBadge
                            domain='referralTrigger'
                            value={reward.trigger_type}
                            dot
                          />
                        </TableCell>
                        <TableCell className='text-right'>
                          <Amount
                            atoms={reward.reward_atoms}
                            currency={reward.currency}
                            registry={registry}
                            className='font-semibold text-[var(--status-success)]'
                          />
                        </TableCell>
                        <TableCell className='text-right'>
                          <Amount
                            atoms={reward.clawed_back_atoms}
                            currency={reward.currency}
                            registry={registry}
                            className={
                              clawedBack
                                ? 'font-medium text-[var(--status-danger)]'
                                : 'text-[var(--text-muted)]'
                            }
                          />
                        </TableCell>
                        <TableCell className='font-mono-tabular text-right text-[12.5px] whitespace-nowrap text-[var(--text-muted)]'>
                          {formatDateTime(reward.created_at)}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </DataTableCard>
          )}
        </QueryContent>
      )}
    </div>
  )
}
