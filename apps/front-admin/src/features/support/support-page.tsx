import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Paperclip, RefreshCw, Send } from 'lucide-react'
import { toast } from 'sonner'
import {
  supportApi,
  type AdminSupportTicket,
  type SupportTicketStatus,
} from '@/api/support'
import { describeError } from '@/lib/api-error'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'

const statusLabel: Record<SupportTicketStatus, string> = {
  open: '待处理',
  pending_customer: '待客户回复',
  resolved: '已解决',
  closed: '已关闭',
}

const statusVariant: Record<
  SupportTicketStatus,
  'default' | 'secondary' | 'outline'
> = {
  open: 'default',
  pending_customer: 'secondary',
  resolved: 'outline',
  closed: 'outline',
}

export function AdminSupportPage() {
  const qc = useQueryClient()
  const [statusFilter, setStatusFilter] = useState('ALL')
  const [search, setSearch] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [replyBody, setReplyBody] = useState('')

  const listQuery = useQuery({
    queryKey: ['admin-support-tickets', statusFilter, search],
    queryFn: () =>
      supportApi.listTickets({
        ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}),
        ...(search.trim() ? { search: search.trim() } : {}),
        limit: 50,
      }),
  })

  const selectedTicket: AdminSupportTicket | undefined =
    listQuery.data?.items.find((t) => t.id === selectedId) ??
    listQuery.data?.items[0]

  const activeId = selectedTicket?.id ?? null

  const messagesQuery = useQuery({
    queryKey: ['admin-support-messages', activeId],
    queryFn: () => supportApi.listMessages(activeId!),
    enabled: Boolean(activeId),
  })

  const replyMutation = useMutation({
    mutationFn: () => supportApi.reply(activeId!, replyBody.trim()),
    onSuccess: () => {
      setReplyBody('')
      toast.success('回复已发送')
      void qc.invalidateQueries({ queryKey: ['admin-support-tickets'] })
      void qc.invalidateQueries({
        queryKey: ['admin-support-messages', activeId],
      })
    },
    onError: (e) => toast.error(describeError(e).message),
  })

  const statusMutation = useMutation({
    mutationFn: (nextStatus: SupportTicketStatus) =>
      supportApi.updateStatus(
        selectedTicket!.id,
        nextStatus,
        selectedTicket!.version
      ),
    onSuccess: () => {
      toast.success('工单状态已更新')
      void qc.invalidateQueries({ queryKey: ['admin-support-tickets'] })
    },
    onError: (e) => toast.error(describeError(e).message),
  })

  return (
    <PageLayout
      title='工单支持'
      description='统一处理开发者与企业客户提交的账务、技术与账号支持工单。'
      actions={
        <div className='flex flex-wrap items-center gap-2'>
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder='搜索工单号或主题...'
            className='w-52'
          />
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className='w-36'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='ALL'>全部状态</SelectItem>
              <SelectItem value='open'>待处理</SelectItem>
              <SelectItem value='pending_customer'>待客户回复</SelectItem>
              <SelectItem value='resolved'>已解决</SelectItem>
              <SelectItem value='closed'>已关闭</SelectItem>
            </SelectContent>
          </Select>
          <Button
            type='button'
            size='sm'
            variant='outline'
            onClick={() => void listQuery.refetch()}
          >
            <RefreshCw className='mr-1.5 size-3.5' />
            刷新
          </Button>
        </div>
      }
    >
      <QueryContent query={listQuery}>
        {({ items }) =>
          items.length === 0 ? (
            <Card>
              <CardContent className='py-12 text-center text-sm text-muted-foreground'>
                暂无工单记录
              </CardContent>
            </Card>
          ) : (
            <div className='grid gap-4 lg:grid-cols-[340px_1fr]'>
              <Card className='overflow-hidden'>
                <CardHeader className='pb-3'>
                  <CardTitle className='text-sm'>
                    工单队列 ({items.length})
                  </CardTitle>
                </CardHeader>
                <CardContent className='divide-y p-0'>
                  {items.map((ticket) => {
                    const isSelected = ticket.id === activeId
                    return (
                      <button
                        key={ticket.id}
                        type='button'
                        onClick={() => setSelectedId(ticket.id)}
                        className={`flex w-full flex-col gap-1 px-4 py-3 text-left transition-colors hover:bg-muted/50 ${
                          isSelected ? 'bg-muted/70' : ''
                        }`}
                      >
                        <div className='flex items-center justify-between gap-2'>
                          <span className='font-mono text-xs text-muted-foreground'>
                            {ticket.ticket_no}
                          </span>
                          <Badge variant={statusVariant[ticket.status]}>
                            {statusLabel[ticket.status]}
                          </Badge>
                        </div>
                        <div className='line-clamp-1 text-sm font-medium'>
                          {ticket.subject}
                        </div>
                        <div className='flex items-center justify-between text-xs text-muted-foreground'>
                          <span className='truncate'>
                            {ticket.user_email ?? ticket.user_id}
                          </span>
                          <span>{ticket.category}</span>
                        </div>
                      </button>
                    )
                  })}
                </CardContent>
              </Card>

              {selectedTicket && (
                <Card className='flex flex-col'>
                  <CardHeader className='flex flex-row flex-wrap items-start justify-between gap-4 border-b'>
                    <div>
                      <div className='flex items-center gap-2'>
                        <span className='font-mono text-xs text-muted-foreground'>
                          {selectedTicket.ticket_no}
                        </span>
                        <Badge variant='outline'>
                          {selectedTicket.category}
                        </Badge>
                        <Badge variant='outline'>
                          {selectedTicket.priority}
                        </Badge>
                      </div>
                      <CardTitle className='mt-1'>
                        {selectedTicket.subject}
                      </CardTitle>
                      <CardDescription className='mt-1'>
                        提交人：
                        {selectedTicket.user_display_name ??
                          selectedTicket.user_email ??
                          selectedTicket.user_id}
                        {selectedTicket.reference_id &&
                          ` · 关联 ${selectedTicket.reference_type}: ${selectedTicket.reference_id}`}
                      </CardDescription>
                    </div>
                    <Select
                      value={selectedTicket.status}
                      disabled={statusMutation.isPending}
                      onValueChange={(v) =>
                        statusMutation.mutate(v as SupportTicketStatus)
                      }
                    >
                      <SelectTrigger className='w-36'>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value='open'>待处理</SelectItem>
                        <SelectItem value='pending_customer'>
                          待客户回复
                        </SelectItem>
                        <SelectItem value='resolved'>已解决</SelectItem>
                        <SelectItem value='closed'>已关闭</SelectItem>
                      </SelectContent>
                    </Select>
                  </CardHeader>

                  <CardContent className='flex flex-1 flex-col gap-4 pt-4'>
                    <div className='max-h-[420px] space-y-3 overflow-y-auto pr-1'>
                      {(messagesQuery.data?.items ?? []).map((msg) => (
                        <div
                          key={msg.id}
                          className={`rounded-lg border p-3 text-sm ${
                            msg.author_role === 'staff'
                              ? 'ml-8 bg-primary/5'
                              : 'mr-8 bg-muted/40'
                          }`}
                        >
                          <div className='mb-1 flex items-center justify-between text-xs text-muted-foreground'>
                            <span className='font-medium'>
                              {msg.author_role === 'staff'
                                ? '平台客服'
                                : '客户'}
                            </span>
                            <span>
                              {new Date(msg.created_at).toLocaleString()}
                            </span>
                          </div>
                          <p className='whitespace-pre-wrap'>{msg.body}</p>
                          {msg.attachments.length > 0 && (
                            <div className='mt-2 flex flex-wrap gap-2'>
                              {msg.attachments.map((att) => (
                                <span
                                  key={att.id}
                                  className='inline-flex items-center gap-1 rounded border bg-background px-2 py-0.5 text-xs'
                                >
                                  <Paperclip className='size-3' />
                                  {att.filename} (
                                  {Math.ceil(att.byte_size / 1024)} KB)
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>

                    <div className='mt-auto space-y-2 border-t pt-4'>
                      <Textarea
                        rows={3}
                        value={replyBody}
                        onChange={(e) => setReplyBody(e.target.value)}
                        placeholder='输入客服回复内容，发送后工单状态将切换为「待客户回复」...'
                      />
                      <div className='flex justify-end'>
                        <Button
                          type='button'
                          disabled={
                            replyMutation.isPending || !replyBody.trim()
                          }
                          onClick={() => replyMutation.mutate()}
                        >
                          <Send className='mr-1.5 size-3.5' />
                          发送回复
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              )}
            </div>
          )
        }
      </QueryContent>
    </PageLayout>
  )
}
