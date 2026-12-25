import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { commerceApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { DetailList } from '@gateway/console-ui/display/detail-list'
import { StatCard } from '@gateway/console-ui/display/stat-card'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import { DataGrid } from '@gateway/console-ui/table'
import { type ReferralReward } from '@/api/commerce'
import { StatusBadge } from '@/components/display/status-badge'

export function ReferralsPanel({
  orgId,
  isPersonal = false,
}: {
  orgId: string
  isPersonal?: boolean
}) {
  const query = useQuery({
    queryKey: ['client-referrals', orgId],
    queryFn: () => commerceApi.getReferrals(orgId, { limit: 50 }),
  })
  const walletLabel = isPersonal ? '账户钱包' : '组织钱包'

  const columns: ColumnDef<ReferralReward>[] = [
    {
      accessorKey: 'created_at',
      header: '发放时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      accessorKey: 'trigger_type',
      header: '触发条件',
      cell: ({ row }) => (
        <StatusBadge
          domain='referralTrigger'
          value={row.original.trigger_type}
        />
      ),
    },
    {
      accessorKey: 'referee_org_id',
      header: isPersonal ? '受邀账户 ID' : '受邀组织 ID',
      cell: ({ row }) => (
        <CopyableText
          value={row.original.referee_org_id}
          className='font-mono text-xs'
        />
      ),
    },
    {
      accessorKey: 'reward_atoms',
      header: '奖励金额',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.reward_atoms}
          currency={row.original.currency}
          showSign
          className='font-mono'
        />
      ),
    },
    {
      accessorKey: 'clawed_back_atoms',
      header: '已追回',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.clawed_back_atoms}
          currency={row.original.currency}
          className='font-mono'
        />
      ),
    },
  ]

  return (
    <QueryContent query={query}>
      {(data) => {
        const shareUrl = `${window.location.origin}/register?referral_code=${encodeURIComponent(data.referral_code)}`
        return (
          <div className='space-y-6'>
            <div className='grid gap-4 sm:grid-cols-3'>
              <StatCard
                label={isPersonal ? '累计邀请账户数' : '累计邀请组织数'}
                value={data.total_referrals.toLocaleString('zh-CN')}
              />
              <StatCard
                label='累计获得返利'
                value={
                  <Amount
                    atoms={data.total_reward_atoms}
                    currency={data.currency}
                  />
                }
              />
              <StatCard
                label='退款追回金额'
                value={
                  <Amount
                    atoms={data.clawed_back_atoms}
                    currency={data.currency}
                  />
                }
              />
            </div>

            <SectionCard
              title='专属邀请码与推广链接'
              description={`好友通过你的推荐码注册或创建组织并产生充值后，返利赠金将自动折算并入账至当前${walletLabel}。`}
            >
              <DetailList
                items={[
                  {
                    label: isPersonal ? '个人推荐码' : '组织推荐码',
                    value: (
                      <CopyableText
                        value={data.referral_code}
                        className='font-mono font-semibold'
                      />
                    ),
                  },
                  {
                    label: '注册邀请链接',
                    value: (
                      <CopyableText
                        value={shareUrl}
                        className='max-w-full font-mono text-xs break-all'
                      />
                    ),
                  },
                ]}
              />
            </SectionCard>

            <SectionCard title='近期返利明细'>
              <DataGrid
                rows={data.rewards}
                columns={columns}
                getRowId={(row) => row.id}
                emptyText='暂无邀请返利记录。'
              />
            </SectionCard>
          </div>
        )
      }}
    </QueryContent>
  )
}
