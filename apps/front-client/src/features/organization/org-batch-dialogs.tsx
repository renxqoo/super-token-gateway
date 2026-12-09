import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { enterpriseApi, orgsApi } from '@/api'
import { toast } from 'sonner'
import { type BatchAllocationResult } from '@/api/enterprise'
import {
  type BatchInviteResult,
  type OrgMember,
  type OrgRole,
} from '@/api/orgs'
import { describeError } from '@/lib/api-error'
import { createIntentSubmitter } from '@/lib/intent-id'
import { billingUnitLabel, decimalToAtoms, isValidAmount } from '@/lib/money'
import { statusLabel } from '@/lib/status'
import { createUuid } from '@/lib/uuid'
import { emailSchema } from '@/lib/validation'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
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
import { Textarea } from '@/components/ui/textarea'

type InvitableRole = Exclude<OrgRole, 'OWNER'>

function summarizeAllocationResult(result: BatchAllocationResult) {
  const applied = result.succeeded.filter(
    (item) => item.status === 'APPLIED'
  ).length
  const pending = result.succeeded.length - applied
  return `成功 ${applied} 位，失败 ${result.failed.length} 位${pending ? `，待确认 ${pending} 位` : ''}`
}

function batchOperationsKey(id: string) {
  return `stg:console-batch-allocation:${id}`
}

function roundIsoToMinute(value: string) {
  if (!value.trim()) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  date.setUTCSeconds(0, 0)
  return date.toISOString().replace('.000Z', 'Z')
}

export function BatchInviteDialog({
  orgId,
  callerRole,
  onClose,
}: {
  orgId: string
  callerRole: OrgRole
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const roleOptions: { value: InvitableRole; label: string }[] =
    callerRole === 'OWNER'
      ? [
          { value: 'DEVELOPER', label: '开发者（DEVELOPER）' },
          { value: 'FINANCE', label: '财务（FINANCE）' },
          { value: 'ADMIN', label: '管理员（ADMIN）' },
          { value: 'VIEWER', label: '只读成员（VIEWER）' },
        ]
      : [
          { value: 'DEVELOPER', label: '开发者（DEVELOPER）' },
          { value: 'VIEWER', label: '只读成员（VIEWER）' },
        ]

  const [role, setRole] = useState<InvitableRole>('DEVELOPER')
  const [rawEmails, setRawEmails] = useState('')
  const [result, setResult] = useState<BatchInviteResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  const parsedEmails = useMemo(() => {
    const tokens = rawEmails
      .split(/[\n,;]+/)
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean)
    const unique: string[] = []
    const invalid: string[] = []
    const seen = new Set<string>()
    for (const token of tokens) {
      if (seen.has(token)) continue
      seen.add(token)
      if (emailSchema.safeParse(token).success) {
        unique.push(token)
      } else {
        invalid.push(token)
      }
    }
    return { unique, invalid }
  }, [rawEmails])

  const mutation = useMutation({
    mutationFn: () =>
      orgsApi.batchCreateInvitations(orgId, {
        items: parsedEmails.unique.map((email) => ({ email, role })),
      }),
    onSuccess: ({ data }) => {
      setResult(data)
      setError(null)
      void queryClient.invalidateQueries({ queryKey: ['client-org-invites'] })
      toast.success(
        `批量邀请完成：成功 ${data.succeeded.length} 条，失败 ${data.failed.length} 条`
      )
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className='max-w-lg'>
        <DialogHeader>
          <DialogTitle>批量邀请企业成员</DialogTitle>
          <DialogDescription>
            每行输入一个邮箱（也支持逗号分隔），单次最多 200
            人，统一赋予选定角色。
          </DialogDescription>
        </DialogHeader>

        <div className='space-y-4'>
          <div className='grid gap-1.5'>
            <Label htmlFor='batch-invite-role'>统一分配角色</Label>
            <Select
              value={role}
              onValueChange={(value) => setRole(value as InvitableRole)}
            >
              <SelectTrigger id='batch-invite-role'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {roleOptions.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className='grid gap-1.5'>
            <Label htmlFor='batch-invite-emails'>
              成员邮箱列表（有效 {parsedEmails.unique.length} 个）
            </Label>
            <Textarea
              id='batch-invite-emails'
              rows={6}
              value={rawEmails}
              onChange={(event) => setRawEmails(event.target.value)}
              placeholder={'alice@company.com\nbob@company.com'}
            />
            {parsedEmails.invalid.length > 0 && (
              <p className='text-xs text-destructive'>
                格式无效的邮箱（已忽略）：
                {parsedEmails.invalid.slice(0, 5).join(', ')}
                {parsedEmails.invalid.length > 5
                  ? ` 等 ${parsedEmails.invalid.length} 个`
                  : ''}
              </p>
            )}
            {parsedEmails.unique.length > 200 && (
              <p className='text-xs text-destructive'>
                单次批量邀请最多支持 200 个邮箱，请分批提交。
              </p>
            )}
          </div>

          {error && (
            <Alert variant='destructive'>
              <AlertTitle>提交失败</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {result && (
            <Alert>
              <AlertTitle>
                提交结果：成功 {result.succeeded.length} 条，失败{' '}
                {result.failed.length} 条
              </AlertTitle>
              {result.failed.length > 0 && (
                <AlertDescription className='mt-2 max-h-32 space-y-1 overflow-y-auto text-xs'>
                  {result.failed.map((item) => (
                    <div key={item.email}>
                      {item.email}：{item.message}
                    </div>
                  ))}
                </AlertDescription>
              )}
            </Alert>
          )}
        </div>

        <DialogFooter>
          <Button variant='outline' onClick={onClose}>
            关闭
          </Button>
          <Button
            disabled={
              mutation.isPending ||
              parsedEmails.unique.length === 0 ||
              parsedEmails.unique.length > 200
            }
            onClick={() => mutation.mutate()}
          >
            {mutation.isPending
              ? '提交中…'
              : `发送 ${parsedEmails.unique.length} 份邀请`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function BatchAllocationDialog({
  orgId,
  accountId,
  currency,
  callerRole,
  currentUserId,
  onClose,
}: {
  orgId: string
  accountId: string
  currency?: string
  callerRole: OrgRole
  currentUserId?: string
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const batches = useRef(
    new Map<string, { id: string; operationIds: Record<string, string> }>()
  )
  const [intents] = useState(() => createIntentSubmitter(sessionStorage))
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  const [roleFilter, setRoleFilter] = useState('ALL')
  const [memberPage, setMemberPage] = useState(1)
  const [selected, setSelected] = useState<Map<string, OrgMember>>(
    () => new Map()
  )
  const [amountDecimal, setAmountDecimal] = useState('100')
  const [expiresAt, setExpiresAt] = useState('')
  const [reason, setReason] = useState('')
  const [result, setResult] = useState<BatchAllocationResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebounced(search.trim())
      setMemberPage(1)
    }, 200)
    return () => window.clearTimeout(timer)
  }, [search])

  const membersQuery = useQuery({
    queryKey: [
      'client-batch-alloc-members',
      orgId,
      debounced,
      roleFilter,
      memberPage,
    ],
    queryFn: () =>
      orgsApi.listMembers(orgId, {
        limit: 200,
        offset: (memberPage - 1) * 200,
        ...(debounced ? { search: debounced } : {}),
        ...(roleFilter !== 'ALL' ? { role: roleFilter } : {}),
      }),
    enabled: Boolean(orgId),
  })
  const totalMembers = membersQuery.data?.total ?? 0
  const hasNextMembers =
    totalMembers > 0
      ? memberPage * 200 < totalMembers
      : (membersQuery.data?.items.length ?? 0) >= 200

  const visibleMembers = useMemo(
    () =>
      (membersQuery.data?.items ?? []).filter(
        (member) =>
          !(callerRole === 'FINANCE' && member.user_id === currentUserId)
      ),
    [membersQuery.data?.items, callerRole, currentUserId]
  )

  const toggleMember = (member: OrgMember) => {
    setSelected((prev) => {
      const next = new Map(prev)
      if (next.has(member.member_id)) {
        next.delete(member.member_id)
      } else {
        next.set(member.member_id, member)
      }
      return next
    })
  }

  const selectAllVisible = () => {
    setSelected((prev) => {
      const next = new Map(prev)
      for (const member of visibleMembers) {
        if (next.size >= 200) break
        next.set(member.member_id, member)
      }
      return next
    })
  }

  const validAmount = isValidAmount(amountDecimal.trim())
  const validReason = reason.trim().length > 0
  const canSubmit =
    selected.size > 0 && selected.size <= 200 && validAmount && validReason

  const mutation = useMutation({
    mutationFn: async () => {
      const atoms = decimalToAtoms(amountDecimal.trim())
      const expiry = roundIsoToMinute(expiresAt)
      const trimmedReason = reason.trim()
      const memberIds = [...selected.keys()]
      const intent = [
        currentUserId,
        'batch-grant',
        accountId,
        [...memberIds].sort(),
        atoms,
        expiry,
        trimmedReason,
      ]
      const intentKey = JSON.stringify(intent)
      let batch = batches.current.get(intentKey)
      if (!batch) {
        const id = intents.reserve(intent)
        const key = batchOperationsKey(id)
        const saved = sessionStorage.getItem(key)
        const operationIds = saved
          ? (JSON.parse(saved) as Record<string, string>)
          : Object.fromEntries(
              memberIds.map((memberId) => [memberId, createUuid()])
            )
        if (!saved) sessionStorage.setItem(key, JSON.stringify(operationIds))
        batch = { id, operationIds }
        batches.current.set(intentKey, batch)
      }
      const { id, operationIds } = batch
      const { data } = await enterpriseApi.batchGrantAllocations(accountId, {
        items: memberIds.map((member_id) => ({
          operation_id: operationIds[member_id]!,
          member_id,
          amount_atoms: atoms,
          expires_at: expiry,
          reason: trimmedReason,
        })),
      })
      return { data, id, size: memberIds.length }
    },
    onSuccess: ({ data, id, size }) => {
      if (
        data.failed.length === 0 &&
        data.succeeded.length === size &&
        data.succeeded.every((item) => item.status === 'APPLIED')
      ) {
        intents.confirm(id)
        sessionStorage.removeItem(batchOperationsKey(id))
      }
      setResult(data)
      setError(null)
      void queryClient.invalidateQueries({ queryKey: ['client-allocations'] })
      void queryClient.invalidateQueries({ queryKey: ['client-wallet'] })
      toast.info(`批量分配：${summarizeAllocationResult(data)}`)
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className='max-w-2xl'>
        <DialogHeader>
          <DialogTitle>批量向成员分配企业额度</DialogTitle>
          <DialogDescription>
            筛选并勾选目标成员（单次最多 200
            人），向每位选中成员划拨相同金额的额度。
          </DialogDescription>
        </DialogHeader>

        <div className='space-y-4'>
          <div className='flex flex-wrap items-center gap-2'>
            <Input
              placeholder='搜索成员名称或邮箱…'
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className='min-w-48 flex-1'
            />
            <Select
              value={roleFilter}
              onValueChange={(next) => {
                setRoleFilter(next)
                setMemberPage(1)
              }}
            >
              <SelectTrigger className='w-36'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='ALL'>全部角色</SelectItem>
                <SelectItem value='OWNER'>所有者</SelectItem>
                <SelectItem value='ADMIN'>管理员</SelectItem>
                <SelectItem value='FINANCE'>财务</SelectItem>
                <SelectItem value='DEVELOPER'>开发者</SelectItem>
                <SelectItem value='VIEWER'>只读成员</SelectItem>
              </SelectContent>
            </Select>
            <Button
              type='button'
              size='sm'
              variant='outline'
              onClick={selectAllVisible}
              disabled={visibleMembers.length === 0}
            >
              勾选当前列表
            </Button>
            {selected.size > 0 && (
              <Button
                type='button'
                size='sm'
                variant='ghost'
                onClick={() => setSelected(new Map())}
              >
                清空已选（{selected.size}）
              </Button>
            )}
          </div>

          <div className='max-h-48 divide-y overflow-y-auto rounded-md border'>
            {membersQuery.isLoading ? (
              <div className='p-3 text-sm text-muted-foreground'>加载成员…</div>
            ) : visibleMembers.length === 0 ? (
              <div className='p-3 text-sm text-muted-foreground'>
                未找到可选成员
              </div>
            ) : (
              visibleMembers.map((member) => {
                const checked = selected.has(member.member_id)
                return (
                  <label
                    key={member.member_id}
                    className='flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-sm hover:bg-muted/50'
                  >
                    <div className='flex min-w-0 items-center gap-2'>
                      <Checkbox
                        checked={checked}
                        onCheckedChange={() => toggleMember(member)}
                      />
                      <span className='truncate font-medium'>
                        {member.display_name}
                      </span>
                      <span className='truncate text-xs text-muted-foreground'>
                        {member.email}
                      </span>
                    </div>
                    <Badge variant='outline'>
                      {statusLabel('orgRole', member.role)}
                    </Badge>
                  </label>
                )
              })
            )}
          </div>
          {(memberPage > 1 || hasNextMembers || totalMembers > 0) && (
            <div className='flex items-center justify-between text-xs text-muted-foreground'>
              <span>
                当前页 {visibleMembers.length} 人
                {totalMembers > 0 ? ` / 共 ${totalMembers} 人` : ''} · 已选{' '}
                {selected.size} / 200
              </span>
              <div className='flex items-center gap-1'>
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  disabled={memberPage <= 1}
                  onClick={() => setMemberPage((p) => Math.max(1, p - 1))}
                >
                  上一页
                </Button>
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  disabled={!hasNextMembers}
                  onClick={() => setMemberPage((p) => p + 1)}
                >
                  下一页
                </Button>
              </div>
            </div>
          )}

          <div className='grid gap-3 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='batch-alloc-amount'>
                每人分配金额
                {currency ? `（${billingUnitLabel(currency)}）` : ''}
              </Label>
              <Input
                id='batch-alloc-amount'
                value={amountDecimal}
                onChange={(event) => setAmountDecimal(event.target.value)}
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='batch-alloc-expires'>
                过期时间（选填，精确到分钟）
              </Label>
              <Input
                id='batch-alloc-expires'
                type='datetime-local'
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
              />
            </div>
          </div>

          <div className='grid gap-1.5'>
            <Label htmlFor='batch-alloc-reason'>分配原因</Label>
            <Input
              id='batch-alloc-reason'
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder='例如：2026 Q4 部门季度研发额度'
            />
          </div>

          {error && (
            <Alert variant='destructive'>
              <AlertTitle>批量分配失败</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {result && (
            <Alert>
              <AlertTitle>
                提交结果：{summarizeAllocationResult(result)}
              </AlertTitle>
              {result.failed.length > 0 && (
                <AlertDescription className='mt-2 max-h-28 space-y-1 overflow-y-auto text-xs'>
                  {result.failed.map((item) => (
                    <div key={item.operation_id}>
                      {selected.get(item.member_id)?.display_name ??
                        item.member_id.slice(0, 8)}
                      ：{item.message}
                    </div>
                  ))}
                </AlertDescription>
              )}
            </Alert>
          )}
        </div>

        <DialogFooter>
          <Button variant='outline' onClick={onClose}>
            关闭
          </Button>
          <Button
            disabled={!canSubmit || mutation.isPending}
            onClick={() => mutation.mutate()}
          >
            {mutation.isPending
              ? '分配中…'
              : `确认向 ${selected.size} 位成员分配`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
