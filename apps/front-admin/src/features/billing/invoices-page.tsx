import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, ExternalLink, RefreshCw, XCircle } from 'lucide-react'
import { toast } from 'sonner'
import {
  invoicesApi,
  type AdminInvoiceItem,
  type AdminInvoiceStatus,
} from '@/api/invoices'
import { describeError } from '@/lib/api-error'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'

const statusBadge: Record<
  AdminInvoiceStatus,
  { label: string; variant: 'default' | 'secondary' | 'destructive' }
> = {
  PENDING: { label: '待开票', variant: 'secondary' },
  ISSUED: { label: '已开具', variant: 'default' },
  REJECTED: { label: '已拒绝', variant: 'destructive' },
}

function formatMinor(minor: string, currency: string): string {
  const n = Number(minor)
  if (!Number.isFinite(n)) return `${minor} ${currency}`
  return `${(n / 100).toFixed(2)} ${currency}`
}

export function AdminInvoicesPage() {
  const qc = useQueryClient()
  const [statusFilter, setStatusFilter] = useState<string>('ALL')
  const [active, setActive] = useState<{
    item: AdminInvoiceItem
    mode: 'ISSUED' | 'REJECTED'
  } | null>(null)
  const [invoiceNumber, setInvoiceNumber] = useState('')
  const [pdfUrl, setPdfUrl] = useState('')
  const [rejectionReason, setRejectionReason] = useState('')

  const query = useQuery({
    queryKey: ['admin-invoices', statusFilter],
    queryFn: () =>
      invoicesApi.list({
        ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}),
        limit: 100,
      }),
  })

  const decideMutation = useMutation({
    mutationFn: () => {
      if (!active) throw new Error('No invoice selected')
      return invoicesApi.decide(
        active.item.id,
        active.mode === 'ISSUED'
          ? {
              status: 'ISSUED',
              invoice_number: invoiceNumber.trim(),
              pdf_url: pdfUrl.trim() || null,
            }
          : {
              status: 'REJECTED',
              rejection_reason: rejectionReason.trim(),
            }
      )
    },
    onSuccess: () => {
      toast.success(active?.mode === 'ISSUED' ? '发票已开具' : '发票申请已拒绝')
      setActive(null)
      setInvoiceNumber('')
      setPdfUrl('')
      setRejectionReason('')
      void qc.invalidateQueries({ queryKey: ['admin-invoices'] })
    },
    onError: (e) => toast.error(describeError(e).message),
  })

  return (
    <PageLayout
      title='发票管理'
      description='审核个人与企业客户提交的发票申请，录入发票号与 PDF 下载链接或填写拒绝原因。'
      actions={
        <div className='flex items-center gap-2'>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className='w-36'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='ALL'>全部状态</SelectItem>
              <SelectItem value='PENDING'>待开票</SelectItem>
              <SelectItem value='ISSUED'>已开具</SelectItem>
              <SelectItem value='REJECTED'>已拒绝</SelectItem>
            </SelectContent>
          </Select>
          <Button
            type='button'
            size='sm'
            variant='outline'
            onClick={() => void query.refetch()}
          >
            <RefreshCw className='mr-1.5 size-3.5' />
            刷新
          </Button>
        </div>
      }
    >
      <SectionCard title='发票申请列表'>
        <QueryContent query={query}>
          {({ items }) =>
            items.length === 0 ? (
              <div className='py-12 text-center text-sm text-muted-foreground'>
                暂无符合条件的发票申请
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>抬头 / 税号</TableHead>
                    <TableHead>金额</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>发票号 / 备注</TableHead>
                    <TableHead>申请时间</TableHead>
                    <TableHead className='text-right'>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((item) => {
                    const st = statusBadge[item.status]
                    return (
                      <TableRow key={item.id}>
                        <TableCell>
                          <div className='font-medium'>{item.legal_name}</div>
                          <div className='text-xs text-muted-foreground'>
                            {item.tax_id || '无税号'} ·{' '}
                            {item.billing_email || '未填邮箱'}
                          </div>
                        </TableCell>
                        <TableCell className='font-mono text-xs'>
                          {formatMinor(item.amount_minor, item.currency)}
                        </TableCell>
                        <TableCell>
                          <Badge variant={st.variant}>{st.label}</Badge>
                        </TableCell>
                        <TableCell className='text-xs'>
                          {item.status === 'ISSUED' && (
                            <div className='flex items-center gap-2'>
                              <span className='font-mono'>
                                {item.invoice_number}
                              </span>
                              {item.pdf_url && (
                                <a
                                  href={item.pdf_url}
                                  target='_blank'
                                  rel='noreferrer'
                                  className='inline-flex items-center text-primary hover:underline'
                                >
                                  PDF
                                  <ExternalLink className='ml-0.5 size-3' />
                                </a>
                              )}
                            </div>
                          )}
                          {item.status === 'REJECTED' && (
                            <span className='text-destructive'>
                              {item.rejection_reason}
                            </span>
                          )}
                          {item.status === 'PENDING' && (
                            <span className='text-muted-foreground'>—</span>
                          )}
                        </TableCell>
                        <TableCell className='text-xs text-muted-foreground'>
                          {new Date(item.created_at).toLocaleString()}
                        </TableCell>
                        <TableCell className='text-right'>
                          {item.status === 'PENDING' ? (
                            <div className='flex justify-end gap-1.5'>
                              <Button
                                type='button'
                                size='sm'
                                variant='default'
                                onClick={() => {
                                  setActive({ item, mode: 'ISSUED' })
                                  setInvoiceNumber(
                                    `INV-${new Date().getFullYear()}-${item.id.slice(0, 6).toUpperCase()}`
                                  )
                                  setPdfUrl('')
                                }}
                              >
                                <CheckCircle2 className='mr-1 size-3.5' />
                                开具
                              </Button>
                              <Button
                                type='button'
                                size='sm'
                                variant='outline'
                                onClick={() => {
                                  setActive({ item, mode: 'REJECTED' })
                                  setRejectionReason('')
                                }}
                              >
                                <XCircle className='mr-1 size-3.5' />
                                拒绝
                              </Button>
                            </div>
                          ) : (
                            <span className='text-xs text-muted-foreground'>
                              已处理
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            )
          }
        </QueryContent>
      </SectionCard>

      <Dialog
        open={Boolean(active)}
        onOpenChange={(o) => !o && setActive(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {active?.mode === 'ISSUED' ? '开具发票' : '拒绝发票申请'}
            </DialogTitle>
            <DialogDescription>
              {active?.item.legal_name} ·{' '}
              {active
                ? formatMinor(active.item.amount_minor, active.item.currency)
                : ''}
            </DialogDescription>
          </DialogHeader>
          {active?.mode === 'ISSUED' ? (
            <div className='space-y-4'>
              <div className='space-y-1.5'>
                <Label htmlFor='inv-num'>发票编号</Label>
                <Input
                  id='inv-num'
                  value={invoiceNumber}
                  onChange={(e) => setInvoiceNumber(e.target.value)}
                  placeholder='INV-2026-0001'
                />
              </div>
              <div className='space-y-1.5'>
                <Label htmlFor='inv-pdf'>PDF 链接 (可选)</Label>
                <Input
                  id='inv-pdf'
                  value={pdfUrl}
                  onChange={(e) => setPdfUrl(e.target.value)}
                  placeholder='https://...'
                />
              </div>
            </div>
          ) : (
            <div className='space-y-1.5'>
              <Label htmlFor='inv-reject'>拒绝原因</Label>
              <Textarea
                id='inv-reject'
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                placeholder='请说明需要客户补充或修正的开票信息'
              />
            </div>
          )}
          <DialogFooter>
            <Button
              type='button'
              variant='outline'
              onClick={() => setActive(null)}
            >
              取消
            </Button>
            <Button
              type='button'
              disabled={
                decideMutation.isPending ||
                (active?.mode === 'ISSUED'
                  ? !invoiceNumber.trim()
                  : !rejectionReason.trim())
              }
              onClick={() => decideMutation.mutate()}
            >
              确认提交
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageLayout>
  )
}
