import { useEffect, useState } from 'react'
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { pointPurchasesApi } from '@/api'
import { SERVICE_POINTS } from '@gateway/kernel'
import { toast } from 'sonner'
import type { PointOrder, PointPackage } from '@/api/point-purchases'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { createIntentSubmitter } from '@/lib/intent-id'
import { formatMinorPrice } from '@/lib/money'
import { Button } from '@/components/ui/button'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { CustomPointOffer } from './custom-point-offer'

const orderPageSize = 30

const stateLabel: Record<PointOrder['state'], string> = {
  PENDING: '待支付',
  EXPIRED: '已过期',
  PAID: '待入账',
  CREDITED: '已入账',
  PAYMENT_REVIEW: '付款核对中',
  REFUNDED: '已原路退款',
}

function BonusLine({
  atoms,
  validDays,
  expiresAt,
}: {
  atoms: string
  validDays: number | null
  expiresAt?: string | null
}) {
  if (atoms === '0') return null
  return (
    <div className='text-muted-foreground'>
      赠送 <Amount atoms={atoms} currency={SERVICE_POINTS} />
      {expiresAt
        ? `，${formatDateTime(expiresAt)} 到期`
        : validDays
          ? `，付款后 ${validDays} 天有效`
          : '，长期有效'}
    </div>
  )
}

function OrderRefundLines({ order }: { order: PointOrder }) {
  const price = (minor: string) =>
    formatMinorPrice(minor, order.payment_currency, order.payment_minor_digits)
  return (
    <>
      {order.refunded_minor !== '0' && (
        <div className='text-muted-foreground'>
          已退款 {price(order.refunded_minor)}
        </div>
      )}
      {order.refund_in_progress && (
        <div className='text-muted-foreground'>退款处理中</div>
      )}
      {order.refund_limit_reason === 'enterprise_bonus_allocated' && (
        <div className='text-muted-foreground'>
          已分配的赠送积分限制退款，请先收回未使用的成员额度。
        </div>
      )}
      {!order.refund_in_progress &&
        order.refundable_minor !== '0' &&
        order.refund_deadline && (
          <div className='text-muted-foreground'>
            可退 {price(order.refundable_minor)}，
            {formatDateTime(order.refund_deadline)} 前申请
          </div>
        )}
    </>
  )
}

export function PointPurchases({
  accountId,
  purchasable,
  enterprise = false,
}: {
  accountId: string
  purchasable: boolean
  enterprise?: boolean
}) {
  const client = useQueryClient()
  const [intent] = useState(() => createIntentSubmitter(window.sessionStorage))
  const packages = useQuery({
    queryKey: ['point-packages'],
    queryFn: pointPurchasesApi.packages,
  })
  const orders = useInfiniteQuery({
    queryKey: ['point-orders', accountId],
    queryFn: ({ pageParam }) =>
      pointPurchasesApi.orders(accountId, {
        limit: orderPageSize,
        offset: pageParam,
      }),
    initialPageParam: 0,
    getNextPageParam: (page, pages) =>
      page.items.length < orderPageSize
        ? undefined
        : pages.length * orderPageSize,
    refetchInterval: ({ state }) =>
      state.data?.pages.some(({ items }) =>
        items.some(({ state }) => state === 'PENDING' || state === 'PAID')
      )
        ? 5000
        : false,
  })
  const orderItems = [
    ...new Map(
      (orders.data?.pages ?? [])
        .flatMap(({ items }) => items)
        .map((order) => [order.id, order])
    ).values(),
  ]
  const creditedOrders = orderItems
    .filter(({ state }) => state === 'CREDITED')
    .map(({ id }) => id)
    .sort()
    .join(',')
  useEffect(() => {
    if (!creditedOrders) return
    void client.invalidateQueries({ queryKey: ['client-wallet', accountId] })
    void client.invalidateQueries({
      queryKey: ['client-transactions', accountId],
    })
  }, [client, accountId, creditedOrders])
  const purchase = useMutation({
    mutationFn: ({ offer, minor }: { offer: PointPackage; minor?: string }) =>
      intent.submit([accountId, offer.id, minor ?? null], (id) =>
        pointPurchasesApi.purchase(accountId, {
          id,
          package_id: offer.id,
          ...(minor ? { payment_minor: minor } : {}),
        })
      ),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['point-orders', accountId] })
      toast.success('积分订单已创建')
    },
    onError: (error) => toast.error(describeError(error).message),
  })
  return (
    <SectionCard
      title='购买积分'
      description={
        enterprise
          ? '购买的积分与赠分将进入企业可分配池；付款后 7 天内可按企业池中未分配的付费积分申请原路退款（已分配给成员的额度需先收回至企业池）。'
          : '付费积分长期有效，付款后 7 天内可按未使用的付费积分申请原路退款。'
      }
    >
      {!purchasable ? (
        <p className='text-sm text-muted-foreground'>
          账户已停用，暂不能购买积分。
        </p>
      ) : (
        <QueryContent query={packages}>
          {(data) =>
            data.items.length > 0 ? (
              <div className='grid gap-3 md:grid-cols-2'>
                {data.items.map((offer) =>
                  offer.amount_mode === 'CUSTOM' ? (
                    <CustomPointOffer
                      key={offer.id}
                      offer={offer}
                      disabled={purchase.isPending}
                      onPurchase={(minor) =>
                        purchase.mutateAsync({ offer, minor })
                      }
                    />
                  ) : (
                    <div
                      key={offer.id}
                      className='flex items-center justify-between gap-3 rounded-md border p-3'
                    >
                      <div className='text-sm'>
                        <div className='font-medium'>{offer.name}</div>
                        <Amount
                          atoms={offer.points_atoms}
                          currency={SERVICE_POINTS}
                        />
                        <BonusLine
                          atoms={offer.bonus_points_atoms}
                          validDays={offer.bonus_valid_days}
                        />
                      </div>
                      <Button
                        size='sm'
                        variant='outline'
                        disabled={purchase.isPending}
                        aria-label={`购买${offer.name}，${formatMinorPrice(
                          offer.payment_minor,
                          offer.payment_currency,
                          offer.payment_minor_digits
                        )}`}
                        onClick={() => purchase.mutate({ offer })}
                      >
                        {formatMinorPrice(
                          offer.payment_minor,
                          offer.payment_currency,
                          offer.payment_minor_digits
                        )}
                      </Button>
                    </div>
                  )
                )}
              </div>
            ) : (
              <p className='text-sm text-muted-foreground'>
                暂无可购买的积分商品。
              </p>
            )
          }
        </QueryContent>
      )}
      <QueryContent query={orders}>
        {() =>
          orderItems.length > 0 && (
            <ul className='mt-4 divide-y rounded-md border'>
              {orderItems.map((order) => (
                <li
                  key={order.id}
                  className='flex flex-wrap items-center justify-between gap-3 p-3 text-sm'
                >
                  <div>
                    <div className='font-medium'>
                      {order.package_name} · {stateLabel[order.state]}
                    </div>
                    <CopyableText value={order.id} />
                    {order.state === 'PENDING' && (
                      <div className='text-muted-foreground'>
                        报价有效至 {formatDateTime(order.expires_at)}
                      </div>
                    )}
                    {order.state === 'CREDITED' &&
                      order.bonus_points_atoms !== '0' &&
                      !order.bonus_credited && (
                        <div className='text-muted-foreground'>
                          赠送积分未能发放，请联系平台客服
                        </div>
                      )}
                    <OrderRefundLines order={order} />
                  </div>
                  <div className='text-right'>
                    <div>
                      {formatMinorPrice(
                        order.payment_minor,
                        order.payment_currency,
                        order.payment_minor_digits
                      )}
                    </div>
                    <Amount
                      atoms={order.points_atoms}
                      currency={SERVICE_POINTS}
                    />
                    <BonusLine
                      atoms={order.bonus_points_atoms}
                      validDays={order.bonus_valid_days}
                      expiresAt={order.bonus_expires_at}
                    />
                  </div>
                  {order.checkout_url && (
                    <Button size='sm' asChild>
                      <a href={order.checkout_url}>前往支付</a>
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )
        }
      </QueryContent>
      {orders.hasNextPage && (
        <Button
          variant='outline'
          className='mt-3'
          disabled={orders.isFetchingNextPage}
          onClick={() => void orders.fetchNextPage()}
        >
          {orders.isFetchingNextPage ? '加载中…' : '加载更多订单'}
        </Button>
      )}
    </SectionCard>
  )
}
