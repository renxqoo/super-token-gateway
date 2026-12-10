import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, Outlet, useLocation, useNavigate } from '@tanstack/react-router'
import { authApi, billingApi } from '@/api'
import { Building2, Command, LogOut, Menu, Shield, Wallet } from 'lucide-react'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { billingUnitLabel } from '@/lib/money'
import { statusLabel } from '@/lib/status'
import { cn } from '@/lib/utils'
import { resolvePersonalWalletAtoms } from '@/lib/wallet-display'
import { useWorkspace } from '@/hooks/use-workspace'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { Amount } from '@/components/display/amount'
import { ThemeSwitch } from '@/components/theme-switch'
import { clientNavGroups } from './nav-items'

function SidebarBody({ onNavigate }: { onNavigate?: () => void }) {
  const { pathname } = useLocation()
  const workspace = useWorkspace()
  const isPersonal = workspace.org?.kind === 'PERSONAL'
  const canEditPreferences = ['OWNER', 'ADMIN'].includes(
    workspace.org?.role ?? ''
  )

  return (
    <div className='flex h-full flex-col gap-4 p-4'>
      <Link
        to='/'
        onClick={onNavigate}
        className='flex items-center gap-2.5 px-1 font-semibold tracking-tight'
      >
        <div className='flex size-8 items-center justify-center rounded-lg bg-primary text-sm font-bold text-primary-foreground'>
          ST
        </div>
        <div className='min-w-0'>
          <div className='truncate text-sm font-semibold'>
            Super Token Gateway
          </div>
          <div className='text-[11px] font-normal text-muted-foreground'>
            Developer Portal
          </div>
        </div>
      </Link>

      <div className='space-y-2 rounded-lg border bg-muted/30 p-2.5'>
        <div className='text-[11px] font-medium text-muted-foreground'>
          工作空间
        </div>
        {workspace.orgs.length > 0 ? (
          <Select
            value={workspace.orgId ?? undefined}
            onValueChange={(value) => {
              const target = workspace.orgs.find((org) => org.id === value)
              workspace.setOrg(
                value,
                target?.default_billing_account_id ?? null
              )
            }}
          >
            <SelectTrigger className='h-8 w-full text-xs'>
              <SelectValue placeholder='选择组织' />
            </SelectTrigger>
            <SelectContent>
              {workspace.orgs.map((org) => (
                <SelectItem key={org.id} value={org.id}>
                  {org.name} ({org.kind === 'ENTERPRISE' ? '企业' : '个人'})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <div className='text-xs text-muted-foreground'>加载工作空间…</div>
        )}
        {workspace.billingAccounts.length > 1 && (
          <Select
            value={workspace.billingAccountId ?? undefined}
            onValueChange={(value) => workspace.setBillingAccount(value)}
          >
            <SelectTrigger className='h-8 w-full text-xs'>
              <SelectValue placeholder='选择计费账户' />
            </SelectTrigger>
            <SelectContent>
              {workspace.billingAccounts.map((account) => (
                <SelectItem key={account.id} value={account.id}>
                  {account.name} ({billingUnitLabel(account.currency)})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {isPersonal && (
          <Link
            to='/organization'
            search={{ apply: '1' } as never}
            onClick={onNavigate}
            className='flex items-center justify-between rounded-md border border-dashed border-primary/30 bg-background/80 px-2.5 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/5'
          >
            <span className='inline-flex items-center gap-1.5'>
              <Building2 className='size-3.5' />
              申请开通企业版
            </span>
            <span aria-hidden='true'>→</span>
          </Link>
        )}
      </div>

      <nav className='flex-1 space-y-5 overflow-y-auto'>
        {clientNavGroups.map((group) => (
          <div key={group.title} className='space-y-1'>
            <div className='px-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase'>
              {group.title}
            </div>
            {group.items.map((item) => {
              const Icon = item.icon
              const active =
                item.url === '/'
                  ? pathname === '/'
                  : pathname === item.url || pathname.startsWith(`${item.url}/`)
              const label =
                item.url === '/organization' && isPersonal
                  ? '升级企业版'
                  : item.title
              const readOnlyHint =
                item.url === '/preferences' && !canEditPreferences
              return (
                <Link
                  key={item.url}
                  to={item.url}
                  onClick={onNavigate}
                  className={cn(
                    'flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm transition-colors',
                    active
                      ? 'bg-primary font-medium text-primary-foreground'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                  )}
                >
                  <Icon className='size-4 shrink-0' />
                  <span className='truncate'>{label}</span>
                  {readOnlyHint && (
                    <Badge
                      variant='outline'
                      className={cn(
                        'ms-auto h-4 px-1 text-[10px] font-normal',
                        active &&
                          'border-primary-foreground/40 text-primary-foreground'
                      )}
                    >
                      只读
                    </Badge>
                  )}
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
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const session = useAuthStore((state) => state.session)
  const clearSession = useAuthStore((state) => state.clear)
  const resetWorkspace = useWorkspaceStore((state) => state.reset)
  const workspace = useWorkspace()
  const isPersonal = workspace.org?.kind === 'PERSONAL'
  const isWidePage = pathname === '/playground'

  const walletQuery = useQuery({
    queryKey: ['client-wallet', workspace.billingAccountId],
    queryFn: () => billingApi.getWallet(workspace.billingAccountId!),
    enabled: Boolean(workspace.billingAccountId),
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
    const loginId = useAuthStore.getState().session?.loginId
    await authApi.logout().catch(() => undefined)
    if (useAuthStore.getState().session?.loginId !== loginId) return
    clearSession()
    resetWorkspace()
    void navigate({ to: '/sign-in' })
  }

  const wallet = walletQuery.data
  const displayAtoms = resolvePersonalWalletAtoms(wallet)

  return (
    <div className='flex min-h-svh w-full bg-background'>
      <aside className='hidden w-64 shrink-0 border-r bg-card/50 lg:block'>
        <div className='sticky top-0 h-svh'>
          <SidebarBody />
        </div>
      </aside>

      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent side='left' className='w-64 p-0'>
          <SheetTitle className='sr-only'>导航菜单</SheetTitle>
          <SidebarBody onNavigate={() => setMobileOpen(false)} />
        </SheetContent>
      </Sheet>

      <div className='flex min-w-0 flex-1 flex-col'>
        <header className='sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b bg-background/95 px-4 backdrop-blur lg:px-6'>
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
              className='hidden gap-2 text-muted-foreground sm:inline-flex'
              onClick={() => setCmdOpen(true)}
            >
              <Command className='size-3.5' />
              <span>快速跳转</span>
              <kbd className='rounded bg-muted px-1.5 py-0.5 text-[10px]'>
                ⌘K
              </kbd>
            </Button>
          </div>

          <div className='flex items-center gap-2'>
            {wallet && (
              <Link
                to='/billing'
                className='inline-flex items-center gap-1.5 rounded-full border bg-muted/40 px-3 py-1 text-xs font-medium hover:bg-muted'
              >
                <Wallet className='size-3.5 text-primary' />
                <span>
                  {wallet.enterprise_managed ? '我的额度' : '可用余额'}
                </span>
                <Amount
                  atoms={displayAtoms}
                  currency={wallet.currency}
                  className='font-mono'
                />
              </Link>
            )}
            {workspace.org && (
              <Badge variant='outline' className='hidden sm:inline-flex'>
                {statusLabel('orgRole', workspace.org.role)}
              </Badge>
            )}
            <ThemeSwitch />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant='ghost' size='sm' className='gap-2'>
                  <span className='flex size-6 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary'>
                    {(session?.user.display_name || 'U').slice(0, 1)}
                  </span>
                  <span className='hidden max-w-28 truncate sm:inline'>
                    {session?.user.display_name}
                  </span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align='end' className='w-56'>
                <DropdownMenuLabel>
                  <div className='truncate font-medium'>
                    {session?.user.display_name}
                  </div>
                  <div className='truncate text-xs font-normal text-muted-foreground'>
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
          className={cn(
            'w-full flex-1 p-4 lg:p-6',
            !isWidePage && 'mx-auto max-w-7xl'
          )}
        >
          <Outlet />
        </main>
      </div>

      <CommandDialog open={cmdOpen} onOpenChange={setCmdOpen}>
        <CommandInput placeholder='输入页面名称快速跳转…' />
        <CommandList>
          <CommandEmpty>未找到匹配的页面</CommandEmpty>
          {clientNavGroups.map((group) => (
            <CommandGroup key={group.title} heading={group.title}>
              {group.items.map((item) => (
                <CommandItem
                  key={item.url}
                  onSelect={() => {
                    setCmdOpen(false)
                    void navigate({ to: item.url })
                  }}
                >
                  {item.url === '/organization' && isPersonal
                    ? '升级企业版'
                    : item.title}
                </CommandItem>
              ))}
            </CommandGroup>
          ))}
        </CommandList>
      </CommandDialog>
    </div>
  )
}
