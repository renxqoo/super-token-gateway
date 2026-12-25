import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { orgsApi } from '@/api'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Label } from '@gateway/console-ui/ui/label'
import { Switch } from '@gateway/console-ui/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { Textarea } from '@gateway/console-ui/ui/textarea'
import { KeyRound, Plus, Shield, ShieldAlert } from 'lucide-react'
import { toast } from 'sonner'
import { type Organization } from '@/api/orgs'
import { describeError } from '@/lib/api-error'

function normalizeIp(raw: string): string {
  const trimmed = raw.trim().toLowerCase()
  return trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed
}

function ipv4ToBigInt(ip: string): bigint | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let out = 0n
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const num = Number(part)
    if (num < 0 || num > 255) return null
    out = (out << 8n) | BigInt(num)
  }
  return out
}

function ipv6ToBigInt(ip: string): bigint | null {
  if (!ip.includes(':')) return null
  const halves = ip.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves[1] ? halves[1].split(':') : []
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return null
  const groups = [...left, ...Array<string>(missing).fill('0'), ...right]
  if (groups.length !== 8) return null
  let out = 0n
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null
    out = (out << 16n) | BigInt(parseInt(g, 16))
  }
  return out
}

function ipMatchesCidrList(
  ip: string | null | undefined,
  cidrs: readonly string[]
): boolean {
  if (!ip) return false
  const normIp = normalizeIp(ip)
  const v4 = ipv4ToBigInt(normIp)
  const v6 = v4 === null ? ipv6ToBigInt(normIp) : null
  if (v4 === null && v6 === null) return false
  for (const raw of cidrs) {
    const [rawAddr, rawPrefix] = raw.trim().split('/')
    const addr = normalizeIp(rawAddr ?? '')
    if (v4 !== null) {
      const base = ipv4ToBigInt(addr)
      if (base === null) continue
      const prefix = rawPrefix === undefined ? 32 : Number(rawPrefix)
      if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) continue
      const shift = BigInt(32 - prefix)
      if (prefix === 0 || v4 >> shift === base >> shift) return true
    } else if (v6 !== null) {
      const base = ipv6ToBigInt(addr)
      if (base === null) continue
      const prefix = rawPrefix === undefined ? 128 : Number(rawPrefix)
      if (!Number.isInteger(prefix) || prefix < 0 || prefix > 128) continue
      const shift = BigInt(128 - prefix)
      if (prefix === 0 || v6 >> shift === base >> shift) return true
    }
  }
  return false
}

function parseCidrLines(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function formatEffectiveLimit(val: number | null | undefined): string {
  if (val === 0) return '不限（VIP 豁免）'
  if (val === null || val === undefined) return '不限'
  return val.toLocaleString()
}

export function OrgSecurityPanel({
  orgId,
  organization,
  requestIp,
  canEdit,
}: {
  orgId: string
  organization: Organization
  requestIp: string | null | undefined
  canEdit: boolean
}) {
  const queryClient = useQueryClient()
  const isPersonal = organization.kind === 'PERSONAL'
  const scopeLabel = isPersonal ? '账户' : '组织'
  const [cidrsText, setCidrsText] = useState(
    (organization.allowed_ip_cidrs ?? []).join('\n')
  )
  const [enforceConsole, setEnforceConsole] = useState(
    Boolean(organization.enforce_ip_allowlist_on_console)
  )
  const [allowMemberKeyCreation, setAllowMemberKeyCreation] = useState(
    organization.allow_member_key_creation !== false
  )
  const [error, setError] = useState<string | null>(null)

  const rateLimitsQuery = useQuery({
    queryKey: ['client-org-rate-limits', orgId],
    queryFn: () => orgsApi.listRateLimitOverrides(orgId),
  })

  const parsedCidrs = useMemo(() => parseCidrLines(cidrsText), [cidrsText])
  const emptyListLockout = enforceConsole && parsedCidrs.length === 0
  const selfLockoutRisk =
    enforceConsole &&
    parsedCidrs.length > 0 &&
    Boolean(requestIp) &&
    !ipMatchesCidrList(requestIp, parsedCidrs)
  const submitBlocked = emptyListLockout || selfLockoutRisk

  const saveMutation = useMutation({
    mutationFn: () =>
      orgsApi.updateOrg(orgId, {
        allowed_ip_cidrs: parsedCidrs,
        enforce_ip_allowlist_on_console: enforceConsole,
      }),
    onSuccess: () => {
      toast.success(`${scopeLabel} IP 白名单配置已保存并立即生效`)
      setError(null)
      void queryClient.invalidateQueries({ queryKey: ['client-org', orgId] })
      void queryClient.invalidateQueries({ queryKey: ['client-orgs'] })
    },
    onError: (err) => setError(describeError(err).message),
  })

  const memberKeyPolicyMutation = useMutation({
    mutationFn: (nextAllowed: boolean) =>
      orgsApi.updateOrg(orgId, { allow_member_key_creation: nextAllowed }),
    onMutate: (nextAllowed) => {
      setAllowMemberKeyCreation(nextAllowed)
    },
    onSuccess: (_res, nextAllowed) => {
      toast.success(
        nextAllowed
          ? '已允许普通成员自主创建 API Key'
          : '已禁止普通成员自主创建 API Key'
      )
      void queryClient.invalidateQueries({ queryKey: ['client-org', orgId] })
      void queryClient.invalidateQueries({ queryKey: ['client-orgs'] })
    },
    onError: (err, nextAllowed) => {
      setAllowMemberKeyCreation(!nextAllowed)
      toast.error(describeError(err).message)
    },
  })

  function addCurrentIp() {
    if (!requestIp) return
    const suffix = requestIp.includes(':') ? '/128' : '/32'
    const entry = `${normalizeIp(requestIp)}${suffix}`
    if (parsedCidrs.includes(entry)) return
    setCidrsText((prev) => (prev.trim() ? `${prev.trim()}\n${entry}` : entry))
  }

  return (
    <div className='space-y-6'>
      {!isPersonal && canEdit && (
        <SectionCard
          title='成员密钥策略'
          description='控制团队中的普通成员（MEMBER）是否可以自行签发 API Key。'
        >
          <div className='flex items-center justify-between gap-4 rounded-md border px-3 py-2.5'>
            <div className='space-y-0.5'>
              <Label
                htmlFor='client-org-allow-member-key-creation'
                className='inline-flex items-center gap-1.5'
              >
                <KeyRound className='size-3.5 text-primary' />
                允许普通成员自主创建 API Key
              </Label>
              <p className='text-xs text-muted-foreground'>
                关闭后，普通成员在 API Keys
                页面将无法自行创建新密钥，需由组织所有者或管理员代建并绑定。
              </p>
            </div>
            <Switch
              id='client-org-allow-member-key-creation'
              disabled={memberKeyPolicyMutation.isPending}
              checked={allowMemberKeyCreation}
              onCheckedChange={(checked) =>
                memberKeyPolicyMutation.mutate(checked)
              }
            />
          </div>
        </SectionCard>
      )}

      <SectionCard
        title='安全与 IP 白名单'
        description={
          isPersonal
            ? '配置账户级 CIDR IP 白名单，限制仅受信任出口 IP 调用推理 API 或访问当前个人空间的开发者控制台。'
            : '配置组织级 CIDR IP 白名单，限制仅受信任出口 IP 调用推理 API 或访问当前组织的开发者控制台。'
        }
      >
        <div className='space-y-4'>
          <div className='flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/30 px-3 py-2.5 text-xs'>
            <div className='flex items-center gap-2'>
              <Shield className='size-4 text-primary' />
              <span>当前来访 IP：</span>
              <Badge variant='secondary' className='font-mono'>
                {requestIp ?? '未知（本地直连）'}
              </Badge>
            </div>
            {canEdit && requestIp && (
              <Button
                type='button'
                size='sm'
                variant='outline'
                onClick={addCurrentIp}
              >
                <Plus className='size-3.5' /> 一键加入白名单
              </Button>
            )}
          </div>

          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {emptyListLockout && (
            <Alert variant='destructive' data-testid='ip-empty-warning'>
              <ShieldAlert className='size-4' />
              <AlertTitle>无法开启控制台白名单</AlertTitle>
              <AlertDescription className='text-xs'>
                请先在下方至少添加一条合法
                IP/CIDR（如点击「一键加入白名单」），再开启控制台拦截开关。
              </AlertDescription>
            </Alert>
          )}

          {selfLockoutRisk && (
            <Alert variant='destructive' data-testid='ip-self-lockout-warning'>
              <ShieldAlert className='size-4' />
              <AlertTitle>防自锁校验拦截</AlertTitle>
              <AlertDescription className='text-xs'>
                当前来访 IP（{requestIp}
                ）不在你填写的白名单范围内，强行保存会导致你自己立即无法访问
                {isPersonal ? '当前个人空间' : '该组织'}
                控制台。请先点击「一键加入白名单」或修正网段。
              </AlertDescription>
            </Alert>
          )}

          <div className='grid gap-1.5'>
            <Label htmlFor='client-org-cidrs'>
              {scopeLabel} IP 白名单（CIDR，每行或逗号分隔，留空表示不限制）
            </Label>
            <Textarea
              id='client-org-cidrs'
              rows={4}
              className='font-mono text-xs'
              disabled={!canEdit}
              value={cidrsText}
              onChange={(event) => setCidrsText(event.target.value)}
              placeholder={'203.0.113.0/24\n2001:db8:1::/48'}
            />
          </div>

          <div className='flex items-center justify-between rounded-md border px-3 py-2.5'>
            <div>
              <Label htmlFor='client-org-enforce-console'>
                同时保护开发者控制台
              </Label>
              <p className='text-xs text-muted-foreground'>
                {isPersonal
                  ? '仅保护当前个人空间控制台访问（不影响您加入的其他组织）'
                  : '仅保护当前组织控制台访问（不影响个人空间及其他组织）'}
              </p>
            </div>
            <Switch
              id='client-org-enforce-console'
              disabled={!canEdit}
              checked={enforceConsole}
              onCheckedChange={setEnforceConsole}
            />
          </div>

          {canEdit && (
            <div className='flex justify-end'>
              <Button
                type='button'
                disabled={submitBlocked || saveMutation.isPending}
                onClick={() => {
                  setError(null)
                  saveMutation.mutate()
                }}
              >
                {saveMutation.isPending ? '保存中…' : '保存 IP 白名单'}
              </Button>
            </div>
          )}
        </div>
      </SectionCard>

      <SectionCard
        title={`当前${scopeLabel}生效限流配额（只读）`}
        description={`由平台统一管理的${scopeLabel}总速率上限与模型级限流配额；如需提额请联系平台管理员。`}
      >
        <QueryContent query={rateLimitsQuery}>
          {({ org_limits, model_limits }) => (
            <div className='space-y-4'>
              <div className='grid gap-3 sm:grid-cols-3'>
                <div className='rounded-md border p-3'>
                  <div className='text-xs text-muted-foreground'>
                    {scopeLabel}生效 RPM
                  </div>
                  <div className='mt-1 font-mono text-sm font-semibold'>
                    {formatEffectiveLimit(org_limits.effective_rpm_limit)}
                  </div>
                </div>
                <div className='rounded-md border p-3'>
                  <div className='text-xs text-muted-foreground'>
                    {scopeLabel}生效 TPM
                  </div>
                  <div className='mt-1 font-mono text-sm font-semibold'>
                    {formatEffectiveLimit(org_limits.effective_tpm_limit)}
                  </div>
                </div>
                <div className='rounded-md border p-3'>
                  <div className='text-xs text-muted-foreground'>
                    {scopeLabel}最大并发
                  </div>
                  <div className='mt-1 font-mono text-sm font-semibold'>
                    {org_limits.max_concurrency.toLocaleString()}
                  </div>
                </div>
              </div>

              {model_limits.length === 0 ? (
                <div className='rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground'>
                  当前无特殊模型级限流限制，所有模型均共享{scopeLabel}
                  总限流配额。
                </div>
              ) : (
                <div className='overflow-x-auto rounded-md border'>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>模型</TableHead>
                        <TableHead>生效 RPM</TableHead>
                        <TableHead>生效 TPM</TableHead>
                        <TableHead>生效并发</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {model_limits.map((item) => (
                        <TableRow key={item.model_id}>
                          <TableCell className='font-mono text-xs'>
                            {item.model_public_id}
                          </TableCell>
                          <TableCell className='font-mono text-xs'>
                            {formatEffectiveLimit(item.effective_org_rpm_limit)}
                          </TableCell>
                          <TableCell className='font-mono text-xs'>
                            {formatEffectiveLimit(item.effective_org_tpm_limit)}
                          </TableCell>
                          <TableCell className='font-mono text-xs'>
                            {formatEffectiveLimit(
                              item.effective_org_max_concurrency
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>
          )}
        </QueryContent>
      </SectionCard>
    </div>
  )
}
