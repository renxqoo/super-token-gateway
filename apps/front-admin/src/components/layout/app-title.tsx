import { Link } from '@tanstack/react-router'
import { Logo } from '@gateway/console-ui/chrome/logo'
import { cn } from '@gateway/console-ui/lib/utils'
import { useSidebar } from '@gateway/console-ui/ui/sidebar'
import { PanelLeftClose } from 'lucide-react'

export function AppTitle() {
  const { state, setOpenMobile, toggleSidebar } = useSidebar()
  const collapsed = state === 'collapsed'

  return (
    <div
      className={cn(
        'flex h-[56px] items-center gap-2 border-b border-[var(--border-subtle)]',
        collapsed ? 'justify-center px-0' : 'justify-between px-3.5'
      )}
    >
      <Link
        to='/'
        onClick={() => setOpenMobile(false)}
        className='flex min-w-0 items-center gap-2.5'
      >
        <Logo />
        {!collapsed && (
          <div className='min-w-0 leading-tight'>
            <div className='truncate text-sm font-bold tracking-tight text-[var(--text-primary)]'>
              Super Token Gateway
            </div>
            <div className='truncate text-xs font-medium text-[var(--text-muted)]'>
              平台控制面 v6
            </div>
          </div>
        )}
      </Link>
      {!collapsed && (
        <button
          type='button'
          onClick={toggleSidebar}
          aria-label='收起侧边栏'
          title='收起侧边栏 (⌘B)'
          className='hover-surface-muted hidden size-7 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] md:flex'
        >
          <PanelLeftClose className='size-4' />
        </button>
      )}
    </div>
  )
}
