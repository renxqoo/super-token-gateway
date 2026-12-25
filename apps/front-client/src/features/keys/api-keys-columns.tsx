import { type ReactNode } from 'react'
import { type ColumnDef } from '@tanstack/react-table'
import { Amount } from '@gateway/console-ui/display/amount'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { TagList } from '@gateway/console-ui/display/tag-list'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { Badge } from '@gateway/console-ui/ui/badge'
import { type SettlementCurrency } from '@gateway/kernel'
import { type ApiKeyRecord } from '@/api/keys'
import { type OrgMember } from '@/api/orgs'
import { statusLabel } from '@/lib/status'
import { StatusBadge } from '@/components/display/status-badge'

export function isKeyRevoked(record: ApiKeyRecord) {
  return Boolean(record.revoked_at)
}

export function buildApiKeyColumns({
  isPersonal,
  isTeamMember,
  currency,
  membersById,
  userId,
  userName,
  userEmail,
  renderActions,
}: {
  isPersonal: boolean
  isTeamMember: boolean
  currency: SettlementCurrency
  membersById: ReadonlyMap<string, OrgMember>
  userId?: string
  userName?: string
  userEmail?: string
  renderActions: (record: ApiKeyRecord) => ReactNode
}): ColumnDef<ApiKeyRecord>[] {
  const isLockedByAdmin = (record: ApiKeyRecord) =>
    isTeamMember && !record.enabled && Boolean(record.disabled_by_admin)

  return [
    { accessorKey: 'name', header: '名称' },
    {
      accessorKey: 'key_prefix',
      header: '密钥前缀',
      cell: ({ row }) => (
        <CopyableText value={row.original.key_prefix} className='font-mono' />
      ),
    },
    ...(isPersonal
      ? []
      : [
          {
            id: 'member_user_id',
            header: '绑定成员',
            cell: ({ row }) => {
              const boundId = row.original.member_user_id
              if (!boundId) {
                return (
                  <span className='text-xs text-muted-foreground'>未绑定</span>
                )
              }
              const member = membersById.get(boundId)
              const selfFallback =
                boundId === userId ? userName || userEmail || '本人' : null
              const label =
                member?.name ||
                member?.email ||
                selfFallback ||
                `${boundId.slice(0, 8)}…`
              return (
                <Badge variant='secondary' className='text-xs'>
                  {label}
                </Badge>
              )
            },
          } satisfies ColumnDef<ApiKeyRecord>,
        ]),
    {
      id: 'tags',
      header: '标签',
      cell: ({ row }) => <TagList values={row.original.tags} />,
    },
    {
      id: 'allowed_models',
      header: '允许模型',
      cell: ({ row }) =>
        row.original.allowed_models &&
        row.original.allowed_models.length > 0 ? (
          <div className='flex flex-wrap gap-1'>
            {row.original.allowed_models.slice(0, 3).map((model) => (
              <Badge
                key={model}
                variant='outline'
                className='font-mono text-[10px]'
              >
                {model}
              </Badge>
            ))}
            {row.original.allowed_models.length > 3 && (
              <Badge variant='secondary' className='text-[10px]'>
                +{row.original.allowed_models.length - 3}
              </Badge>
            )}
          </div>
        ) : (
          <span className='text-xs text-muted-foreground'>全部模型</span>
        ),
    },
    {
      id: 'limits',
      header: 'RPM / TPM / 并发',
      cell: ({ row }) => {
        const { rpm_limit, tpm_limit, max_concurrency } = row.original
        if (!rpm_limit && !tpm_limit && !max_concurrency) {
          return <span className='text-xs text-muted-foreground'>默认</span>
        }
        return (
          <span className='font-mono text-xs'>
            {rpm_limit ?? '—'} / {tpm_limit ?? '—'} / {max_concurrency ?? '—'}
          </span>
        )
      },
    },
    {
      id: 'spend_limit',
      header: '周期消费 / 上限',
      cell: ({ row }) => {
        if (!row.original.spend_limit_atoms) {
          const totalSpent =
            row.original.total_spend_atoms ?? row.original.current_spend_atoms
          if (totalSpent && BigInt(totalSpent) > 0n) {
            return (
              <div className='text-xs'>
                <span className='font-mono tabular-nums'>
                  <Amount atoms={totalSpent} currency={currency} />
                </span>
                <span className='text-muted-foreground'> / 不限</span>
              </div>
            )
          }
          return <span className='text-xs text-muted-foreground'>不限</span>
        }
        const limitBig = BigInt(row.original.spend_limit_atoms)
        const spentBig = BigInt(row.original.current_spend_atoms ?? '0')
        const pct =
          limitBig > 0n
            ? Math.min(100, Number((spentBig * 10000n) / limitBig) / 100)
            : 0
        const barClass =
          pct >= 100
            ? 'bg-destructive'
            : pct >= 80
              ? 'bg-amber-500'
              : 'bg-emerald-500'
        return (
          <div className='space-y-1 text-xs'>
            <div className='font-mono tabular-nums'>
              <Amount
                atoms={row.original.current_spend_atoms ?? '0'}
                currency={currency}
              />{' '}
              /{' '}
              <Amount
                atoms={row.original.spend_limit_atoms}
                currency={currency}
              />
              {row.original.spend_limit_window && (
                <span className='text-muted-foreground'>
                  {' '}
                  ({statusLabel('spendWindow', row.original.spend_limit_window)}
                  {row.original.current_spend_window_key
                    ? ` · ${row.original.current_spend_window_key}`
                    : ''}
                  )
                </span>
              )}
            </div>
            <div className='h-1.5 w-32 overflow-hidden rounded-full bg-muted'>
              <div
                className={`h-full rounded-full ${barClass}`}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        )
      },
    },
    {
      accessorKey: 'enabled',
      header: '状态',
      cell: ({ row }) => {
        const keyStatus = isKeyRevoked(row.original)
          ? 'REVOKED'
          : row.original.enabled
            ? 'ACTIVE'
            : 'DISABLED'
        const adminLocked = isLockedByAdmin(row.original)
        return (
          <div className='space-y-1'>
            <StatusBadge domain='keyStatus' value={keyStatus} />
            {adminLocked && (
              <div className='text-[11px] text-[var(--status-warning)]'>
                该密钥已被管理员禁用，请联系组织管理员恢复
              </div>
            )}
          </div>
        )
      },
    },
    {
      accessorKey: 'last_used_at',
      header: '最近调用',
      cell: ({ row }) => formatDateTime(row.original.last_used_at),
    },
    {
      accessorKey: 'expires_at',
      header: '过期时间',
      cell: ({ row }) => formatDateTime(row.original.expires_at),
    },
    {
      id: 'actions',
      cell: ({ row: { original } }) => renderActions(original),
    },
  ]
}
