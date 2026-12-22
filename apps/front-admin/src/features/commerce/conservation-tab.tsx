import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { CheckCircle2, RefreshCw, ShieldAlert } from 'lucide-react'
import { formatDateTime } from '@/lib/datetime'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'

export function ConservationTab() {
  const [includeRedis, setIncludeRedis] = useState(true)

  const query = useQuery({
    queryKey: ['admin-billing-conservation', includeRedis],
    queryFn: () =>
      billingApi.getConservationReport({
        include_redis: includeRedis ? 'true' : 'false',
      }),
  })

  return (
    <SectionCard
      title='全库资金守恒核账（I1–I6）'
      description='在 PostgreSQL REPEATABLE READ 快照上核验钱包现金、赠金、订阅、账单/退款与 Redis 配额缓存的原子零偏差守恒。'
      actions={
        <div className='flex flex-wrap items-center gap-3'>
          <div className='flex items-center gap-2'>
            <Switch
              id='cons-redis'
              checked={includeRedis}
              onCheckedChange={setIncludeRedis}
            />
            <Label htmlFor='cons-redis' className='text-xs'>
              含 Redis I6 对账
            </Label>
          </div>
          <Button
            size='sm'
            variant='outline'
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw
              className={`size-4 ${query.isFetching ? 'animate-spin' : ''}`}
            />
            重新核账
          </Button>
        </div>
      }
    >
      <QueryContent query={query}>
        {(report) => (
          <div className='space-y-4'>
            <Alert variant={report.ok ? 'default' : 'destructive'}>
              {report.ok ? (
                <CheckCircle2 className='size-4 text-emerald-600' />
              ) : (
                <ShieldAlert className='size-4' />
              )}
              <AlertTitle>
                {report.ok
                  ? `核账通过：${report.invariants_checked} 项不变量全部零偏差`
                  : `核账发现 ${report.violation_count} 项守恒违例`}
              </AlertTitle>
              <AlertDescription className='text-xs'>
                核验时间：{formatDateTime(report.checked_at)} · 检查不变量：
                {report.invariants_checked} 项 · 违例数：
                {report.violation_count}
              </AlertDescription>
            </Alert>

            <div className='overflow-x-auto rounded-md border'>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>编号</TableHead>
                    <TableHead>守恒不变量</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead className='text-right'>
                      偏差值（atoms / 计数）
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.invariants.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell className='font-mono text-xs font-semibold'>
                        {item.id}
                      </TableCell>
                      <TableCell className='text-sm'>{item.name}</TableCell>
                      <TableCell>
                        <Badge variant={item.ok ? 'secondary' : 'destructive'}>
                          {item.ok ? '通过（0 偏差）' : '存在偏差'}
                        </Badge>
                      </TableCell>
                      <TableCell className='text-right font-mono text-xs'>
                        {item.value}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            {report.violations.length > 0 && (
              <div className='space-y-1 rounded-md border border-destructive/40 bg-destructive/5 p-3'>
                <div className='text-xs font-semibold text-destructive'>
                  违例明细
                </div>
                <ul className='list-disc space-y-0.5 ps-4 font-mono text-xs'>
                  {report.violations.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </QueryContent>
    </SectionCard>
  )
}
