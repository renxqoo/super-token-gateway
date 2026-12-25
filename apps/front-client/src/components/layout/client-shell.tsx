import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, Outlet, useLocation, useNavigate } from '@tanstack/react-router'
import { authApi, billingApi } from '@/api'
import { Logo } from '@gateway/console-ui/chrome/logo'
import { SkipToMain } from '@gateway/console-ui/chrome/skip-to-main'
import { ThemeSwitch } from '@gateway/console-ui/chrome/theme-switch'
import { Amount } from '@gateway/console-ui/display/amount'
import { resetCurrencyRegistry } from '@gateway/console-ui/lib/currency-registry'
import { currencyBadgeLabel } from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@gateway/console-ui/ui/command'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@gateway/console-ui/ui/dropdown-menu'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { Sheet, SheetContent, SheetTitle } from '@gateway/console-ui/ui/sheet'
import {
  AlertTriangle,
  Command,
  LogOut,
  Menu,
  Plus,
  Shield,
  Wallet,
} from 'lucide-react'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { statusLabel } from '@/lib/status'
import { useCurrencies } from '@/hooks/use-currencies'
import { useWorkspace } from '@/hooks/use-workspace'
import { FrozenDebtBanner } from '@/components/display/frozen-debt-banner'
import { EnterpriseApplicationDialog } from './enterprise-application-dialog'
import { clientNavGroups } from './nav-items'

function SidebarBody({
  onNavigate,
  onCreateOrg,
}: {
  onNavigate?: () => void
  onCreateOrg: () => void
}) {
  const { pathname } = useLocation()
  const workspace = useWorkspace()
  const personalOrgs = workspace.orgs.filter((org) => org.kind === 'PERSONAL')
  const teamOrgs = workspace.orgs.filter((org) => org.kind === 'TEAM')
  const visibleNavGroups = clientNavGroups
    .map((group) => ({
      ...group,
      items: group.items
        .filter((item) => !(item.adminOnly && workspace.isTeamMember))
        .map((item) =>
          item.url === '/organization'
            ? {
                ...item,
                title: workspace.isPersonal ? '个人空间' : '组织与团队',
              }
            : item
        ),
    }))
    .filter((group) => group.items.length > 0)

  return (
    <div className='flex h-full flex-col gap-4 bg-[var(--bg-sidebar)] p-4'>
      <Link
        to='/'
        onClick={onNavigate}
        className='flex items-center gap-2.5 px-1 font-semibold tracking-tight'
      >
        <Logo />
        <div className='min-w-0'>
          <div className='truncate text-[14px] font-bold tracking-tight text-[var(--text-primary)]'>
            Super Token Gateway
          </div>
          <div className='text-[11px] font-normal text-[var(--text-muted)]'>
            开发者门户
          </div>
        </div>
      </Link>

      <div className='space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 shadow-xs'>
        <div className='flex items-center justify-between gap-2'>
          <span className='text-[11px] font-medium text-[var(--text-muted)]'>
            当前计费账户
          </span>
          {workspace.org && (
            <Badge variant='brand' className='h-4 px-1.5 text-[10px]'>
              {workspace.isPersonal ? '个人空间' : '组织账户'}
            </Badge>
          )}
        </div>
        {workspace.orgs.length > 0 ? (
          <Select
            value={workspace.orgId ?? undefined}
            onValueChange={(value) => workspace.setOrg(value)}
          >
            <SelectTrigger aria-label='切换账户' className='h-8 w-full text-xs'>
              <SelectValue placeholder='选择账户' />
            </SelectTrigger>
            <SelectContent>
              {personalOrgs.length > 0 && (
                <SelectGroup>
                  <SelectLabel>个人账户</SelectLabel>
                  {personalOrgs.map((org) => (
                    <SelectItem key={org.id} value={org.id}>
                      {org.name} · {org.settlement_currency}
                    </SelectItem>
                  ))}
                </SelectGroup>
              )}
              {teamOrgs.length > 0 && (
                <SelectGroup>
                  <SelectLabel>组织账户</SelectLabel>
                  {teamOrgs.map((org) => (
                    <SelectItem key={org.id} value={org.id}>
                      {org.name} · {org.settlement_currency}
                      {org.member_role === 'MEMBER'
                        ? org.my_allocation
                          ? '（组织配额）'
                          : '（无配额）'
                        : ''}
                    </SelectItem>
                  ))}
                </SelectGroup>
              )}
            </SelectContent>
          </Select>
        ) : (
          <div className='text-xs text-[var(--text-muted)]'>加载工作空间…</div>
        )}
        {workspace.onboardingMode !== 'ADMIN_ONLY' &&
          workspace.isPersonal &&
          !workspace.hasOwnedTeamOrg && (
            <Button
              type='button'
              size='sm'
              variant='soft'
              className='h-7 w-full justify-start gap-1.5 text-xs'
              onClick={() => {
                onNavigate?.()
                onCreateOrg()
              }}
            >
              <Plus className='size-3.5' />
              {workspace.onboardingMode === 'AUTO'
                ? '开通组织账户'
                : '申请开通组织'}
            </Button>
          )}
      </div>

      <nav className='flex-1 space-y-5 overflow-y-auto'>
        {visibleNavGroups.map((group) => (
          <div key={group.title} className='space-y-1'>
            <div className='px-2.5 text-xs font-semibold tracking-wide text-[var(--text-muted)] uppercase'>
              {group.title}
            </div>
            {group.items.map((item) => {
              const Icon = item.icon
              const active =
                item.url === '/'
                  ? pathname === '/'
                  : pathname === item.url || pathname.startsWith(`${item.url}/`)
              return (
                <Link
                  key={item.url}
                  to={item.url}
                  data-active={active}
                  onClick={onNavigate}
                  className={cn(
                    'nav-item-rail flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors',
                    active
                      ? 'bg-[var(--bg-sidebar-active)] font-semibold text-[var(--text-sidebar-active)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)]'
                  )}
                >
                  <Icon className='size-[17px] shrink-0' />
                  <span className='truncate'>{item.title}</span>
                </Link>
              )
            })}
          </div>
        ))}
      </nav>
    </div>
  )
}

export function ClientShell() {
  const [mobileOpen, setMobileOpen] = useState(false)
  const [cmdOpen, setCmdOpen] = useState(false)
  const [creatingOrg, setCreatingOrg] = useState(false)
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const session = useAuthStore((state) => state.session)
  const clearSession = useAuthStore((state) => state.clear)
  const resetWorkspace = useWorkspaceStore((state) => state.reset)
  const workspace = useWorkspace()
  const { byCode } = useCurrencies()
  const isWidePage = pathname === '/playground'

  const walletQuery = useQuery({
    queryKey: ['client-wallet', workspace.orgId],
    queryFn: () => billingApi.getWallet(workspace.orgId!),
    enabled: Boolean(workspace.orgId) && !workspace.isTeamMember,
  })

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setCmdOpen((prev) => !prev)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  async function handleSignOut() {
    const activeSessionId = useAuthStore.getState().session?.session.id
    await authApi.logout().catch(() => undefined)
    if (useAuthStore.getState().session?.session.id !== activeSessionId) return
    queryClient.clear()
    clearSession()
    resetWorkspace()
    resetCurrencyRegistry()
    void navigate({ to: '/sign-in' })
  }

  const wallet = workspace.isTeamMember ? undefined : walletQuery.data
  const memberAlloc = workspace.isTeamMember
    ? (workspace.org?.my_allocation ?? null)
    : null
  const commandGroups = clientNavGroups
    .map((group) => ({
      ...group,
      items: group.items
        .filter((item) => !(item.adminOnly && workspace.isTeamMember))
        .map((item) =>
          item.url === '/organization'
            ? {
                ...item,
                title: workspace.isPersonal ? '个人空间' : '组织与团队',
              }
            : item
        ),
    }))
    .filter((group) => group.items.length > 0)

  return (
    <div className='flex min-h-svh w-full bg-[var(--bg-canvas)] text-[var(--text-primary)]'>
      <SkipToMain />
      <aside className='hidden w-[var(--sidebar-width-token)] shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] lg:block'>
        <div className='sticky top-0 h-svh'>
          <SidebarBody onCreateOrg={() => setCreatingOrg(true)} />
        </div>
      </aside>

      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent side='left' className='w-64 p-0'>
          <SheetTitle className='sr-only'>导航菜单</SheetTitle>
          <SidebarBody
            onNavigate={() => setMobileOpen(false)}
            onCreateOrg={() => setCreatingOrg(true)}
          />
        </SheetContent>
      </Sheet>

      <div className='flex min-w-0 flex-1 flex-col'>
        <header className='sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/90 px-4 backdrop-blur-md lg:px-6'>
          <div className='flex items-center gap-2'>
            <Button
              variant='ghost'
              size='icon'
              className='lg:hidden'
              aria-label='打开导航'
              onClick={() => setMobileOpen(true)}
            >
              <Menu className='size-5' />
            </Button>
            <Button
              variant='outline'
              size='sm'
              className='hidden gap-2 text-[var(--text-muted)] sm:inline-flex'
              onClick={() => setCmdOpen(true)}
            >
              <Command className='size-3.5' />
              <span>快速跳转</span>
              <kbd className='rounded bg-[var(--bg-surface-muted)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]'>
                ⌘K
              </kbd>
            </Button>
          </div>

          <div className='flex items-center gap-2'>
            {workspace.isTeamMember ? (
              <Link
                to='/organization'
                className='inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3 py-1 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-muted)]'
              >
                <Wallet className='size-3.5 text-[var(--brand-primary)]' />
                {memberAlloc ? (
                  BigInt(memberAlloc.overspent_atoms ?? '0') > 0n ||
                  BigInt(memberAlloc.spent_atoms) >
                    BigInt(memberAlloc.allocated_atoms) ? (
                    <>
                      <span className='text-[var(--status-danger)]'>
                        配额已超支
                      </span>
                      <Amount
                        atoms={
                          memberAlloc.overspent_atoms ??
                          (
                            BigInt(memberAlloc.spent_atoms) -
                            BigInt(memberAlloc.allocated_atoms)
                          ).toString()
                        }
                        currency={memberAlloc.currency}
                        className='font-mono-tabular font-semibold text-[var(--status-danger)]'
                      />
                    </>
                  ) : (
                    <>
                      <span className='text-[var(--text-secondary)]'>
                        组织配额剩余
                      </span>
                      <Amount
                        atoms={memberAlloc.remaining_atoms}
                        currency={memberAlloc.currency}
                        className='font-mono-tabular font-semibold'
                      />
                    </>
                  )
                ) : (
                  <span>暂无组织配额</span>
                )}
              </Link>
            ) : (
              wallet && (
                <Link
                  to='/billing'
                  search={{ tab: wallet.frozen_debt ? 'topup' : undefined }}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                    wallet.frozen_debt
                      ? 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)] hover:opacity-90'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)]'
                  )}
                >
                  {wallet.frozen_debt ? (
                    <AlertTriangle className='size-3.5 shrink-0' />
                  ) : (
                    <Wallet className='size-3.5 text-[var(--brand-primary)]' />
                  )}
                  <span
                    className={
                      wallet.frozen_debt
                        ? undefined
                        : 'text-[var(--text-secondary)]'
                    }
                  >
                    {wallet.frozen_debt ? '欠款冻结' : '可用余额'}
                  </span>
                  <Amount
                    atoms={
                      wallet.frozen_debt
                        ? wallet.cash_atoms
                        : wallet.available_atoms
                    }
                    currency={wallet.currency}
                    className='font-mono-tabular font-semibold'
                  />
                </Link>
              )
            )}
            {workspace.org && !wallet && !memberAlloc && (
              <Badge
                variant='outline'
                className='hidden font-mono sm:inline-flex'
              >
                {currencyBadgeLabel(workspace.org.settlement_currency, byCode)}
              </Badge>
            )}
            {workspace.org && !workspace.isPersonal && (
              <Badge variant='secondary' className='hidden md:inline-flex'>
                {statusLabel('orgRole', workspace.role)}
              </Badge>
            )}
            <ThemeSwitch />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant='ghost' size='sm' className='gap-2'>
                  <span className='flex size-6 items-center justify-center rounded-full bg-[var(--brand-soft)] text-xs font-semibold text-[var(--brand-on-soft)]'>
                    {(session?.user.name || 'U').slice(0, 1).toUpperCase()}
                  </span>
                  <span className='hidden max-w-28 truncate sm:inline'>
                    {session?.user.name}
                  </span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align='end' className='w-56'>
                <DropdownMenuLabel>
                  <div className='truncate font-medium text-[var(--text-primary)]'>
                    {session?.user.name}
                  </div>
                  <div className='truncate text-xs font-normal text-[var(--text-muted)]'>
                    {session?.user.email}
                  </div>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <Link to='/account'>
                    <Shield className='mr-2 size-4' />
                    账号与安全
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => void handleSignOut()}>
                  <LogOut className='mr-2 size-4' />
                  退出登录
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        <main
          id='content'
          className={cn(
            'w-full flex-1 p-4 lg:p-6',
            !isWidePage && 'mx-auto max-w-7xl'
          )}
        >
          <FrozenDebtBanner
            wallet={wallet}
            onTopUp={() =>
              void navigate({ to: '/billing', search: { tab: 'topup' } })
            }
          />
          <Outlet />
        </main>
      </div>

      <CommandDialog open={cmdOpen} onOpenChange={setCmdOpen}>
        <CommandInput placeholder='输入页面名称快速跳转…' />
        <CommandList>
          <CommandEmpty>未找到匹配的页面</CommandEmpty>
          {commandGroups.map((group) => (
            <CommandGroup key={group.title} heading={group.title}>
              {group.items.map((item) => (
                <CommandItem
                  key={item.url}
                  onSelect={() => {
                    setCmdOpen(false)
                    void navigate({ to: item.url })
                  }}
                >
                  {item.title}
                </CommandItem>
              ))}
            </CommandGroup>
          ))}
        </CommandList>
      </CommandDialog>

      {creatingOrg && (
        <EnterpriseApplicationDialog
          mode={workspace.onboardingMode}
          onCreated={(org) => {
            workspace.setOrg(org.id)
          }}
          onClose={() => setCreatingOrg(false)}
        />
      )}
    </div>
  )
}
