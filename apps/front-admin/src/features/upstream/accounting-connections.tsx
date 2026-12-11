import { useState } from 'react'
import { type Channel, type AccountingConnection } from '@/api/upstream'
import { formatDateTime } from '@/lib/datetime'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { AccountingConnectionForm } from './accounting-connection-form'
import { SupplierReceiptImport } from './supplier-receipt-import'
import { SupplierReceiptReviewPanel } from './supplier-receipt-review'

const accountingModes = [
  ['balance', '余额或额度'],
  ['webhook', '签名回执'],
  ['poll', '定时查单'],
  ['import_currency', '账单导入'],
] as const

export function AccountingConnections({
  accountId,
  channels,
  connections,
}: {
  accountId: string
  channels: Channel[]
  connections: AccountingConnection[]
}) {
  const [draft, setDraft] = useState<AccountingConnection | 'new' | null>(null)
  return (
    <>
      <div className='space-y-2'>
        {connections.map((connection) => (
          <div
            className='flex flex-wrap items-start justify-between gap-2 rounded-md border p-3'
            key={connection.id}
          >
            <div className='space-y-1 text-sm'>
              <p>
                {channels.find(
                  (channel) => channel.id === connection.channel_id
                )?.name ?? connection.channel_id}
              </p>
              <p className='text-muted-foreground'>
                {accountingModes
                  .filter(([key]) => connection[key])
                  .map(([key, label]) =>
                    key === 'webhook' &&
                    connection.webhook?.delivery === 'notification'
                      ? '签名通知'
                      : label
                  )
                  .join(' · ')}
                {' · '}
                {connection.active ? '已启用' : '已停用'}
                {' · 版本 '}
                {connection.revision}
              </p>
              {!!(
                connection.receipts_pending || connection.receipts_review
              ) && (
                <p className='text-muted-foreground'>
                  待匹配 {connection.receipts_pending ?? 0} · 待复核{' '}
                  {connection.receipts_review ?? 0}
                </p>
              )}
              {!!(
                connection.receipts_review || connection.receipts_archived
              ) && <SupplierReceiptReviewPanel connection={connection} />}
              {connection.poll_status && (
                <p className='text-muted-foreground'>
                  {connection.poll_status === 'OK'
                    ? '轮询成功'
                    : connection.poll_status === 'FAILED'
                      ? '轮询异常'
                      : '等待轮询'}
                  {connection.poll_error && ` · ${connection.poll_error}`}
                  {connection.poll_attempted_at &&
                    ` · ${formatDateTime(connection.poll_attempted_at)}`}
                </p>
              )}
              <SupplierReceiptImport connection={connection} />
              {connection.webhook && (
                <CopyableText
                  value={`/api/v1/integrations/upstream-reconciliation/${connection.id}`}
                />
              )}
            </div>
            <Button
              size='sm'
              variant='outline'
              onClick={() => setDraft(connection)}
            >
              编辑连接
            </Button>
          </div>
        ))}
      </div>
      {draft ? (
        <AccountingConnectionForm
          key={draft === 'new' ? draft : draft.id}
          accountId={accountId}
          channels={channels}
          existing={draft === 'new' ? undefined : draft}
          onClose={() => setDraft(null)}
        />
      ) : (
        <Button
          size='sm'
          variant='outline'
          disabled={!channels.length}
          onClick={() => setDraft('new')}
        >
          新建账务连接
        </Button>
      )}
    </>
  )
}
